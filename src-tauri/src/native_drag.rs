use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

use crate::desktop_layer::HitTestState;
use crate::fs_ops;

#[derive(Debug, Clone, Serialize)]
pub struct NativeDragResult {
    pub outcome: String,
    pub effect: String,
    pub removed_paths: Vec<String>,
    pub desktop_paths: Vec<String>,
}

impl NativeDragResult {
    fn cancelled() -> Self {
        Self {
            outcome: "cancelled".to_string(),
            effect: "none".to_string(),
            removed_paths: Vec::new(),
            desktop_paths: Vec::new(),
        }
    }
}

#[cfg(windows)]
mod win32_drag {
    use super::*;
    use crate::desktop_layer::HitRect;
    use std::mem::size_of;
    use std::sync::atomic::Ordering;
    use std::sync::{Arc, Mutex};
    use tauri::Manager;
    use windows::core::{implement, PCWSTR, HRESULT};
    use windows::Win32::Foundation::{
        BOOL, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, GlobalFree,
        HGLOBAL, POINT, S_OK,
    };
    use windows::Win32::System::Com::{
        CoTaskMemFree, DVASPECT_CONTENT, FORMATETC, IDataObject, STGMEDIUM, STGMEDIUM_0,
        TYMED_HGLOBAL,
    };
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GHND};
    use windows::Win32::System::Ole::{
        DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize, CF_HDROP,
        DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE, DROPEFFECT_NONE,
    };
    use windows::Win32::System::SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        ILFindLastID, SHCreateDataObject, SHParseDisplayName, DROPFILES,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetCursorPos, WindowFromPoint};

    #[implement(IDropSource)]
    struct FileDropSource {
        app: AppHandle,
        rects: Arc<Mutex<Vec<HitRect>>>,
    }

    impl FileDropSource {
        /// Returns true when the cursor is over a DeskBox fence with the bare Windows Desktop
        /// directly underneath (not an external app window like Explorer/WeChat sitting on top).
        /// Cancelling the OLE drop in this case prevents files from leaking onto the Desktop
        /// hidden behind a translucent fence card.
        fn is_dropping_on_desktop_behind_fence(&self) -> bool {
            unsafe {
                let mut pt = POINT::default();
                if GetCursorPos(&mut pt).is_err() {
                    return false;
                }
                let hwnd_under = WindowFromPoint(pt);
                if hwnd_under.0.is_null() {
                    return false;
                }
                let mut cls_buf = [0u16; 64];
                let len = GetClassNameW(hwnd_under, &mut cls_buf) as usize;
                let cls_name = String::from_utf16_lossy(&cls_buf[..len]);
                let is_desktop = matches!(
                    cls_name.as_str(),
                    "SysListView32" | "SHELLDLL_DefView" | "WorkerW" | "Progman"
                );
                if !is_desktop {
                    return false;
                }
                let Some(win) = self.app.get_webview_window("main") else {
                    return false;
                };
                let scale = win.scale_factor().unwrap_or(1.0);
                let pos = win.outer_position().unwrap_or_default();
                let lx = (pt.x - pos.x) as f64 / scale;
                let ly = (pt.y - pos.y) as f64 / scale;
                let guard = self.rects.lock().unwrap_or_else(|e| e.into_inner());
                guard
                    .iter()
                    .any(|r| lx >= r.x && lx <= r.x + r.width && ly >= r.y && ly <= r.y + r.height)
            }
        }
    }

    impl IDropSource_Impl for FileDropSource_Impl {
        fn QueryContinueDrag(
            &self,
            fescapepressed: BOOL,
            grfkeystate: MODIFIERKEYS_FLAGS,
        ) -> HRESULT {
            if fescapepressed.as_bool() {
                return DRAGDROP_S_CANCEL;
            }
            if (grfkeystate.0 & MK_LBUTTON.0) == 0 {
                if self.is_dropping_on_desktop_behind_fence() {
                    return DRAGDROP_S_CANCEL;
                }
                return DRAGDROP_S_DROP;
            }
            S_OK
        }

        fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> HRESULT {
            DRAGDROP_S_USEDEFAULTCURSORS
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe fn build_hdrop_hglobal(paths: &[String]) -> Option<HGLOBAL> {
        let mut wide_paths: Vec<u16> = Vec::new();
        for p in paths {
            wide_paths.extend(p.encode_utf16());
            wide_paths.push(0);
        }
        wide_paths.push(0);

        let drop_size = size_of::<DROPFILES>();
        let total_bytes = drop_size + wide_paths.len() * size_of::<u16>();

        let hmem = GlobalAlloc(GHND, total_bytes).ok()?;
        let ptr = GlobalLock(hmem) as *mut u8;
        if ptr.is_null() {
            let _ = GlobalFree(hmem);
            return None;
        }

        let df = DROPFILES {
            pFiles: drop_size as u32,
            pt: POINT { x: 0, y: 0 },
            fNC: BOOL(0),
            fWide: BOOL(1),
        };
        std::ptr::copy_nonoverlapping(&df as *const DROPFILES as *const u8, ptr, drop_size);
        std::ptr::copy_nonoverlapping(
            wide_paths.as_ptr() as *const u8,
            ptr.add(drop_size),
            wide_paths.len() * size_of::<u16>(),
        );
        let _ = GlobalUnlock(hmem);
        Some(hmem)
    }

    unsafe fn build_shell_data_object(paths: &[String]) -> Option<IDataObject> {
        // Fast path: if all files share the same parent folder, create a full Shell IDataObject
        // with parent + child PIDLs so Explorer/Desktop/apps receive CF_HDROP + CFSTR_SHELLIDLIST.
        let first_parent = Path::new(&paths[0]).parent();
        let all_same_parent = first_parent.is_some()
            && paths.iter().all(|p| {
                Path::new(p)
                    .parent()
                    .map(|par| {
                        par.to_string_lossy()
                            .eq_ignore_ascii_case(&first_parent.unwrap().to_string_lossy())
                    })
                    .unwrap_or(false)
            });

        if all_same_parent {
            if let Some(parent_path) = first_parent {
                let parent_wide = to_wide(&parent_path.to_string_lossy());
                let mut parent_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                if SHParseDisplayName(
                    PCWSTR(parent_wide.as_ptr()),
                    None,
                    &mut parent_pidl,
                    0,
                    None,
                )
                .is_ok()
                    && !parent_pidl.is_null()
                {
                    let mut full_pidls: Vec<*mut ITEMIDLIST> = Vec::with_capacity(paths.len());
                    let mut child_pidls: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());

                    for p in paths {
                        let w = to_wide(p);
                        let mut full_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                        if SHParseDisplayName(PCWSTR(w.as_ptr()), None, &mut full_pidl, 0, None)
                            .is_ok()
                            && !full_pidl.is_null()
                        {
                            let child = ILFindLastID(full_pidl) as *const ITEMIDLIST;
                            full_pidls.push(full_pidl);
                            child_pidls.push(child);
                        }
                    }

                    let obj_res = if !child_pidls.is_empty() {
                        SHCreateDataObject(Some(parent_pidl), Some(&child_pidls), None).ok()
                    } else {
                        None
                    };

                    for p in full_pidls {
                        CoTaskMemFree(Some(p as *const _));
                    }
                    CoTaskMemFree(Some(parent_pidl as *const _));

                    if let Some(obj) = obj_res {
                        return Some(obj);
                    }
                }
            }
        }

        // Fallback (e.g. files split across vault/ and vault/slot-*): populate CF_HDROP via SetData
        let data_obj: IDataObject = SHCreateDataObject(None, None, None).ok()?;
        let hmem = build_hdrop_hglobal(paths)?;

        let fmt = FORMATETC {
            cfFormat: CF_HDROP.0,
            ptd: std::ptr::null_mut(),
            dwAspect: DVASPECT_CONTENT.0,
            lindex: -1,
            tymed: TYMED_HGLOBAL.0 as u32,
        };
        let stg = STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: hmem },
            pUnkForRelease: std::mem::ManuallyDrop::new(None),
        };

        if data_obj.SetData(&fmt, &stg, true).is_err() {
            let _ = GlobalFree(hmem);
            return None;
        }

        Some(data_obj)
    }

    pub fn start_native_file_drag(
        app: &AppHandle,
        paths: Vec<String>,
    ) -> Result<NativeDragResult, String> {
        let valid_paths: Vec<String> = paths
            .into_iter()
            .filter(|p| Path::new(p).exists())
            .collect();
        if valid_paths.is_empty() {
            return Ok(NativeDragResult::cancelled());
        }

        let hit_state = app.state::<HitTestState>();
        let drag_flag = Arc::clone(&hit_state.native_drag_active);
        let hit_rects = Arc::clone(&hit_state.rects);
        drag_flag.store(true, Ordering::Release);

        // Immediately make the overlay click-through so external windows (Explorer, WeChat, Desktop)
        // receive the OLE drag-over and drop events without the overlay intercepting them.
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_ignore_cursor_events(true);
        }

        let (tx, rx) = std::sync::mpsc::channel::<(HRESULT, DROPEFFECT)>();
        let paths_for_ui = valid_paths.clone();
        let drag_flag_ui = Arc::clone(&drag_flag);
        let app_for_ui = app.clone();

        let dispatch_res = app.run_on_main_thread(move || {
            let result = unsafe {
                let _ = OleInitialize(None);
                let out = match build_shell_data_object(&paths_for_ui) {
                    Some(data_obj) => {
                        let drop_source: IDropSource = FileDropSource {
                            app: app_for_ui,
                            rects: hit_rects,
                        }
                        .into();
                        let allowed = DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK;
                        let mut effect = DROPEFFECT_NONE;
                        let hr = DoDragDrop(&data_obj, &drop_source, allowed, &mut effect);
                        (hr, effect)
                    }
                    None => (DRAGDROP_S_CANCEL, DROPEFFECT_NONE),
                };
                OleUninitialize();
                out
            };
            drag_flag_ui.store(false, Ordering::Release);
            let _ = tx.send(result);
        });

        if let Err(err) = dispatch_res {
            drag_flag.store(false, Ordering::Release);
            return Err(format!("启动系统拖拽失败: {}", err));
        }

        let (hr, effect) = rx
            .recv()
            .map_err(|_| "系统拖拽通道意外中断".to_string())?;
        drag_flag.store(false, Ordering::Release);

        let outcome = if hr == DRAGDROP_S_DROP {
            "dropped"
        } else if hr == DRAGDROP_S_CANCEL {
            "cancelled"
        } else {
            "error"
        };

        let effect_str = if (effect.0 & DROPEFFECT_MOVE.0) != 0 {
            "move"
        } else if (effect.0 & DROPEFFECT_COPY.0) != 0 {
            "copy"
        } else if (effect.0 & DROPEFFECT_LINK.0) != 0 {
            "link"
        } else {
            "none"
        };

        let vault_dir = fs_ops::vault_root(app);
        let vault_lower = vault_dir.to_string_lossy().to_lowercase();
        let user_desktop = dirs::desktop_dir();
        let mut removed_paths = Vec::new();
        let mut desktop_paths = Vec::new();
        for p in &valid_paths {
            let path = PathBuf::from(p);
            if !path.exists() {
                removed_paths.push(p.clone());
                if let (Some(desk), Some(fname)) = (&user_desktop, path.file_name()) {
                    let candidate = desk.join(fname);
                    if candidate.exists() {
                        desktop_paths.push(candidate.to_string_lossy().to_string());
                    }
                }
                // Clean up empty vault slot-* directory if the file was moved out
                if let Some(parent) = path.parent() {
                    let parent_lower = parent.to_string_lossy().to_lowercase();
                    let is_slot_dir = parent
                        .file_name()
                        .map(|n| n.to_string_lossy().starts_with("slot-"))
                        .unwrap_or(false);
                    if is_slot_dir && parent_lower.starts_with(&vault_lower) && parent != vault_dir
                    {
                        let _ = std::fs::remove_dir(parent);
                    }
                }
            }
        }

        Ok(NativeDragResult {
            outcome: outcome.to_string(),
            effect: effect_str.to_string(),
            removed_paths,
            desktop_paths,
        })
    }
}

pub fn start_native_file_drag(
    app: &AppHandle,
    paths: Vec<String>,
) -> Result<NativeDragResult, String> {
    #[cfg(windows)]
    {
        win32_drag::start_native_file_drag(app, paths)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, paths);
        Ok(NativeDragResult::cancelled())
    }
}
