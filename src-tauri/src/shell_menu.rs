#[cfg(windows)]
mod win32_menu {
    use std::cell::RefCell;
    use std::mem::size_of;
    use windows::core::{Interface, PCSTR, PCWSTR};
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::Ole::{OleFlushClipboard, OleInitialize, OleUninitialize};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, SHBindToParent,
        SHParseDisplayName, CMF_EXPLORE, CMF_NORMAL, CMIC_MASK_PTINVOKE, CMINVOKECOMMANDINFO,
        CMINVOKECOMMANDINFOEX, SEE_MASK_UNICODE,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
        GetCursorPos, InsertMenuW, PostMessageW, RegisterClassW, SetForegroundWindow,
        TrackPopupMenuEx, MF_BYPOSITION, MF_SEPARATOR, MF_STRING, SW_SHOWNORMAL, TPM_RETURNCMD,
        TPM_RIGHTBUTTON, WINDOW_EX_STYLE, WINDOW_STYLE, WM_DRAWITEM, WM_INITMENUPOPUP,
        WM_MEASUREITEM, WM_MENUCHAR, WM_NULL, WNDCLASSW,
    };

    const EJECT_CMD_ID: usize = 0x7FFE;

    thread_local! {
        static ACTIVE_CM2: RefCell<Option<IContextMenu2>> = const { RefCell::new(None) };
        static ACTIVE_CM3: RefCell<Option<IContextMenu3>> = const { RefCell::new(None) };
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe extern "system" fn menu_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        let mut handled = false;
        let mut result = LRESULT(0);

        if msg == WM_INITMENUPOPUP
            || msg == WM_DRAWITEM
            || msg == WM_MEASUREITEM
            || msg == WM_MENUCHAR
        {
            ACTIVE_CM3.with(|cell| {
                if let Some(cm3) = cell.borrow().as_ref() {
                    if cm3
                        .HandleMenuMsg2(msg, wparam, lparam, Some(&mut result))
                        .is_ok()
                    {
                        handled = true;
                    }
                }
            });

            if !handled && msg != WM_MENUCHAR {
                ACTIVE_CM2.with(|cell| {
                    if let Some(cm2) = cell.borrow().as_ref() {
                        if cm2.HandleMenuMsg(msg, wparam, lparam).is_ok() {
                            handled = true;
                        }
                    }
                });
            }
        }

        if handled {
            result
        } else {
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
    }

    pub fn show_native_context_menu(
        file_path: &str,
        allow_eject: bool,
        owner_hwnd_raw: isize,
    ) -> Result<String, String> {
        let path_owned = file_path.to_string();

        // Run on a dedicated STA thread so TrackPopupMenuEx never blocks Tauri's main event loop
        let handle = std::thread::spawn(move || -> Result<String, String> {
            unsafe {
                let _ = OleInitialize(None);

                let result = (|| -> Result<String, String> {
                    let class_name = to_wide("DesktopFencesNativeMenuHost");
                    let wc = WNDCLASSW {
                        lpfnWndProc: Some(menu_wnd_proc),
                        lpszClassName: PCWSTR(class_name.as_ptr()),
                        ..Default::default()
                    };
                    let _ = RegisterClassW(&wc);

                    let helper_hwnd = CreateWindowExW(
                        WINDOW_EX_STYLE(0),
                        PCWSTR(class_name.as_ptr()),
                        PCWSTR::null(),
                        WINDOW_STYLE(0),
                        0,
                        0,
                        0,
                        0,
                        None,
                        None,
                        None,
                        None,
                    )
                    .map_err(|e| format!("创建菜单宿主窗口失败: {}", e))?;

                    let wide_path = to_wide(&path_owned);
                    let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                    SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut pidl, 0, None)
                        .map_err(|e| {
                            let _ = DestroyWindow(helper_hwnd);
                            format!("解析文件路径失败: {}", e)
                        })?;

                    let mut child_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                    let parent_folder: IShellFolder =
                        match SHBindToParent(pidl, Some(&mut child_pidl)) {
                            Ok(f) => f,
                            Err(e) => {
                                CoTaskMemFree(Some(pidl as *const _));
                                let _ = DestroyWindow(helper_hwnd);
                                return Err(format!("绑定父目录失败: {}", e));
                            }
                        };

                    let child_slice = [child_pidl as *const ITEMIDLIST];
                    let cm: IContextMenu = match parent_folder.GetUIObjectOf(
                        helper_hwnd,
                        &child_slice,
                        None,
                    ) {
                        Ok(m) => m,
                        Err(e) => {
                            CoTaskMemFree(Some(pidl as *const _));
                            let _ = DestroyWindow(helper_hwnd);
                            return Err(format!("获取系统右键菜单失败: {}", e));
                        }
                    };

                    let hmenu = CreatePopupMenu().map_err(|e| {
                        CoTaskMemFree(Some(pidl as *const _));
                        let _ = DestroyWindow(helper_hwnd);
                        format!("创建菜单失败: {}", e)
                    })?;

                    if let Err(e) =
                        cm.QueryContextMenu(hmenu, 0, 1, 0x7FFD, CMF_NORMAL | CMF_EXPLORE)
                    {
                        let _ = DestroyMenu(hmenu);
                        CoTaskMemFree(Some(pidl as *const _));
                        let _ = DestroyWindow(helper_hwnd);
                        return Err(format!("填充系统右键菜单失败: {}", e));
                    }

                    // Append a convenient "移出分区（还原到桌面）" entry at the bottom of the native menu
                    if allow_eject {
                        let _ = InsertMenuW(hmenu, u32::MAX, MF_BYPOSITION | MF_SEPARATOR, 0, PCWSTR::null());
                        let eject_label = to_wide("移出分区（还原到桌面）");
                        let _ = InsertMenuW(
                            hmenu,
                            u32::MAX,
                            MF_BYPOSITION | MF_STRING,
                            EJECT_CMD_ID,
                            PCWSTR(eject_label.as_ptr()),
                        );
                    }

                    // Wire up IContextMenu2/3 for owner-drawn icons & submenus (7-Zip, Send To, etc.)
                    ACTIVE_CM2.with(|c| *c.borrow_mut() = cm.cast::<IContextMenu2>().ok());
                    ACTIVE_CM3.with(|c| *c.borrow_mut() = cm.cast::<IContextMenu3>().ok());

                    let mut pt = POINT::default();
                    let _ = GetCursorPos(&mut pt);
                    let _ = SetForegroundWindow(helper_hwnd);

                    let cmd = TrackPopupMenuEx(
                        hmenu,
                        (TPM_RETURNCMD | TPM_RIGHTBUTTON).0,
                        pt.x,
                        pt.y,
                        helper_hwnd,
                        None,
                    );
                    let _ = PostMessageW(helper_hwnd, WM_NULL, WPARAM(0), LPARAM(0));

                    ACTIVE_CM2.with(|c| *c.borrow_mut() = None);
                    ACTIVE_CM3.with(|c| *c.borrow_mut() = None);

                    let action = if cmd.0 as usize == EJECT_CMD_ID {
                        "ejected".to_string()
                    } else if cmd.0 > 0 {
                        let id_offset = (cmd.0 - 1) as usize;
                        let invoke_hwnd = if owner_hwnd_raw != 0 {
                            HWND(owner_hwnd_raw as *mut _)
                        } else {
                            helper_hwnd
                        };
                        let cmi = CMINVOKECOMMANDINFOEX {
                            cbSize: size_of::<CMINVOKECOMMANDINFOEX>() as u32,
                            fMask: SEE_MASK_UNICODE | CMIC_MASK_PTINVOKE,
                            hwnd: invoke_hwnd,
                            lpVerb: PCSTR(id_offset as *const u8),
                            lpVerbW: PCWSTR(id_offset as *const u16),
                            nShow: SW_SHOWNORMAL.0,
                            ptInvoke: pt,
                            ..Default::default()
                        };
                        let _ = cm.InvokeCommand(&cmi as *const _ as *const CMINVOKECOMMANDINFO);
                        "invoked".to_string()
                    } else {
                        "cancelled".to_string()
                    };

                    let _ = DestroyMenu(hmenu);
                    CoTaskMemFree(Some(pidl as *const _));
                    let _ = DestroyWindow(helper_hwnd);
                    Ok(action)
                })();

                // Flush OLE clipboard data (e.g. Copy / Cut from context menu) so it persists after STA thread exits
                let _ = OleFlushClipboard();
                OleUninitialize();
                result
            }
        });

        handle
            .join()
            .map_err(|_| "原生右键菜单线程异常".to_string())?
    }
}

pub fn show_native_context_menu(
    file_path: &str,
    allow_eject: bool,
    owner_hwnd_raw: isize,
) -> Result<String, String> {
    #[cfg(windows)]
    {
        win32_menu::show_native_context_menu(file_path, allow_eject, owner_hwnd_raw)
    }
    #[cfg(not(windows))]
    {
        let _ = (file_path, allow_eject, owner_hwnd_raw);
        Ok("cancelled".to_string())
    }
}
