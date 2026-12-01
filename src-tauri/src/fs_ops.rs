use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize)]
pub struct DesktopItem {
    pub name: String,
    pub path: String,
    pub ext: String,
    pub is_dir: bool,
    pub is_shortcut: bool,
    pub source: String,
    pub icon_base64: Option<String>,
}

pub struct FsWatcherState {
    pub watcher: Mutex<Option<RecommendedWatcher>>,
    pub watched_dirs: Mutex<HashSet<PathBuf>>,
}

impl Default for FsWatcherState {
    fn default() -> Self {
        Self {
            watcher: Mutex::new(None),
            watched_dirs: Mutex::new(HashSet::new()),
        }
    }
}

pub fn get_desktop_paths() -> Vec<(PathBuf, &'static str)> {
    let mut paths = Vec::new();
    if let Some(user_desktop) = dirs::desktop_dir() {
        if user_desktop.exists() {
            paths.push((user_desktop, "user_desktop"));
        }
    }
    let public_desktop = PathBuf::from(r"C:\Users\Public\Desktop");
    if public_desktop.exists() {
        paths.push((public_desktop, "public_desktop"));
    }
    paths
}

pub fn list_desktop_items(show_shortcut_arrow: bool) -> Vec<DesktopItem> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();

    for (dir, source) in get_desktop_paths() {
        for item in list_directory_items(&dir, source, show_shortcut_arrow) {
            if seen.insert(item.path.to_lowercase()) {
                result.push(item);
            }
        }
    }
    result
}

pub fn build_item_from_path(
    path: &Path,
    source: &str,
    show_shortcut_arrow: bool,
) -> Option<DesktopItem> {
    if !path.exists() {
        return None;
    }
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string());

    if name.eq_ignore_ascii_case("desktop.ini") {
        return None;
    }

    let is_dir = path.is_dir();
    let ext = if is_dir {
        String::new()
    } else {
        path.extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    };
    let is_shortcut = ext == "lnk" || ext == "url";
    let display_name = if is_shortcut {
        path.file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| name.clone())
    } else {
        name
    };
    let path_str = path.to_string_lossy().to_string();
    let icon_base64 = extract_icon_as_png_data_url(&path_str, show_shortcut_arrow);

    Some(DesktopItem {
        name: display_name,
        path: path_str,
        ext,
        is_dir,
        is_shortcut,
        source: source.to_string(),
        icon_base64,
    })
}

pub fn list_items_by_paths(paths: &[String], show_shortcut_arrow: bool) -> Vec<DesktopItem> {
    paths
        .iter()
        .filter_map(|p| build_item_from_path(Path::new(p), "external", show_shortcut_arrow))
        .collect()
}

pub fn list_directory_items(
    dir: &Path,
    source: &str,
    show_shortcut_arrow: bool,
) -> Vec<DesktopItem> {
    let mut items = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return items;
    };

    for entry in entries.flatten() {
        if let Some(item) = build_item_from_path(&entry.path(), source, show_shortcut_arrow) {
            items.push(item);
        }
    }

    items.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    items
}

pub fn open_shell_item(path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        let target: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();

        let res = unsafe {
            ShellExecuteW(
                None,
                PCWSTR(op.as_ptr()),
                PCWSTR(target.as_ptr()),
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) <= 32 {
            return Err(format!("打开失败，ShellExecute 返回码: {}", res.0 as isize));
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = path;
        Err("当前平台暂不支持打开文件".to_string())
    }
}

#[cfg(windows)]
fn resolve_lnk_hicon_no_arrow(lnk_path: &str) -> Option<windows::Win32::UI::WindowsAndMessaging::HICON> {
    use std::mem::size_of;
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_NORMAL, WIN32_FIND_DATAW};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, STGM,
    };
    use windows::Win32::UI::Shell::{
        ExtractIconExW, IShellLinkW, SHGetFileInfoW, ShellLink, SHFILEINFOW, SHGFI_ICON,
        SHGFI_LARGEICON,
    };
    use windows::Win32::UI::WindowsAndMessaging::HICON;

    let wide_lnk: Vec<u16> = lnk_path.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let result = (|| -> Option<HICON> {
            let link: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
            let persist: IPersistFile = link.cast().ok()?;
            persist.Load(PCWSTR(wide_lnk.as_ptr()), STGM(0)).ok()?;

            // 1. Check explicit IconLocation in the .lnk file
            let mut icon_buf = [0u16; 260];
            let mut icon_idx = 0i32;
            if link.GetIconLocation(&mut icon_buf, &mut icon_idx).is_ok() {
                let len = icon_buf.iter().position(|&c| c == 0).unwrap_or(0);
                if len > 0 {
                    let mut large = HICON::default();
                    let count = ExtractIconExW(
                        PCWSTR(icon_buf.as_ptr()),
                        icon_idx,
                        Some(&mut large),
                        None,
                        1,
                    );
                    if count > 0 && !large.is_invalid() {
                        return Some(large);
                    }
                }
            }

            // 2. Fallback to target executable / file path (no shortcut overlay)
            let mut target_buf = [0u16; 260];
            let mut find_data = WIN32_FIND_DATAW::default();
            if link.GetPath(&mut target_buf, &mut find_data, 0).is_ok() {
                let len = target_buf.iter().position(|&c| c == 0).unwrap_or(0);
                if len > 0 {
                    let mut shfi = SHFILEINFOW::default();
                    let ok = SHGetFileInfoW(
                        PCWSTR(target_buf.as_ptr()),
                        FILE_ATTRIBUTE_NORMAL,
                        Some(&mut shfi),
                        size_of::<SHFILEINFOW>() as u32,
                        SHGFI_ICON | SHGFI_LARGEICON,
                    );
                    if ok != 0 && !shfi.hIcon.is_invalid() {
                        return Some(shfi.hIcon);
                    }
                }
            }
            None
        })();
        CoUninitialize();
        result
    }
}

#[cfg(windows)]
fn extract_icon_as_png_data_url(path: &str, show_shortcut_arrow: bool) -> Option<String> {
    use std::mem::size_of;
    use windows::core::PCWSTR;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
    use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
    use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, ICONINFO};

    unsafe {
        let mut hicon = if !show_shortcut_arrow && path.to_lowercase().ends_with(".lnk") {
            resolve_lnk_hicon_no_arrow(path).unwrap_or_default()
        } else {
            Default::default()
        };

        if hicon.is_invalid() {
            let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
            let mut shfi = SHFILEINFOW::default();
            let ok = SHGetFileInfoW(
                PCWSTR(wide.as_ptr()),
                FILE_ATTRIBUTE_NORMAL,
                Some(&mut shfi),
                size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON,
            );
            if ok == 0 || shfi.hIcon.is_invalid() {
                return None;
            }
            hicon = shfi.hIcon;
        }

        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            let _ = DestroyIcon(hicon);
            return None;
        }

        let mut bmp = BITMAP::default();
        let hbm = if !icon_info.hbmColor.is_invalid() {
            icon_info.hbmColor
        } else {
            icon_info.hbmMask
        };

        if GetObjectW(hbm, size_of::<BITMAP>() as i32, Some(&mut bmp as *mut _ as *mut _)) == 0 {
            if !icon_info.hbmColor.is_invalid() {
                let _ = DeleteObject(icon_info.hbmColor);
            }
            if !icon_info.hbmMask.is_invalid() {
                let _ = DeleteObject(icon_info.hbmMask);
            }
            let _ = DestroyIcon(hicon);
            return None;
        }

        let width = bmp.bmWidth;
        let height = bmp.bmHeight.abs();
        if width <= 0 || height <= 0 {
            if !icon_info.hbmColor.is_invalid() {
                let _ = DeleteObject(icon_info.hbmColor);
            }
            if !icon_info.hbmMask.is_invalid() {
                let _ = DeleteObject(icon_info.hbmMask);
            }
            let _ = DestroyIcon(hicon);
            return None;
        }

        let hdc = CreateCompatibleDC(None);
        let mut bi = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // top-down DIB
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            biSizeImage: (width * height * 4) as u32,
            ..Default::default()
        };

        let pixel_count = (width * height) as usize;
        let mut pixels = vec![0u8; pixel_count * 4];
        let lines = GetDIBits(
            hdc,
            hbm,
            0,
            height as u32,
            Some(pixels.as_mut_ptr() as *mut _),
            &mut bi as *mut _ as *mut _,
            DIB_RGB_COLORS,
        );

        let has_alpha = pixels.chunks_exact(4).any(|px| px[3] != 0);

        if lines > 0 && !has_alpha && !icon_info.hbmMask.is_invalid() {
            let mut mask_pixels = vec![0u8; pixel_count * 4];
            let mut mask_bi = bi;
            let mask_lines = GetDIBits(
                hdc,
                icon_info.hbmMask,
                0,
                height as u32,
                Some(mask_pixels.as_mut_ptr() as *mut _),
                &mut mask_bi as *mut _ as *mut _,
                DIB_RGB_COLORS,
            );
            if mask_lines > 0 {
                for (px, mpx) in pixels.chunks_exact_mut(4).zip(mask_pixels.chunks_exact(4)) {
                    px[3] = if mpx[0] == 0 { 255 } else { 0 };
                }
            } else {
                for px in pixels.chunks_exact_mut(4) {
                    px[3] = 255;
                }
            }
        }

        let _ = DeleteDC(hdc);
        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(icon_info.hbmColor);
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(icon_info.hbmMask);
        }
        let _ = DestroyIcon(hicon);

        if lines == 0 {
            return None;
        }

        for px in pixels.chunks_exact_mut(4) {
            px.swap(0, 2);
        }

        let mut png_bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_bytes, width as u32, height as u32);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let Ok(mut writer) = encoder.write_header() else {
                return None;
            };
            if writer.write_image_data(&pixels).is_err() {
                return None;
            }
        }

        Some(format!("data:image/png;base64,{}", BASE64.encode(png_bytes)))
    }
}

#[cfg(not(windows))]
fn extract_icon_as_png_data_url(_path: &str, _show_shortcut_arrow: bool) -> Option<String> {
    None
}

pub fn set_windows_auto_start(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let run_key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let value_name = "DesktopFencesDemo";

        if enabled {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let exe_val = format!("\"{}\"", exe.to_string_lossy());
            let status = std::process::Command::new("reg.exe")
                .args(["add", run_key, "/v", value_name, "/t", "REG_SZ", "/d", &exe_val, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("写入开机自启失败: {}", e))?;
            if !status.success() {
                return Err("写入注册表开机自启失败".to_string());
            }
        } else {
            let _ = std::process::Command::new("reg.exe")
                .args(["delete", run_key, "/v", value_name, "/f"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        Ok(())
    }
}

pub fn init_fs_watcher(app: AppHandle, state: &FsWatcherState, extra_dirs: Vec<PathBuf>) {
    let (tx, rx) = std::sync::mpsc::channel();
    let Ok(mut watcher) = notify::recommended_watcher(move |res| {
        if let Ok(event) = res {
            let _ = tx.send(event);
        }
    }) else {
        return;
    };

    let mut dirs_to_watch = HashSet::new();
    for (p, _) in get_desktop_paths() {
        dirs_to_watch.insert(p);
    }
    for p in extra_dirs {
        if p.exists() {
            dirs_to_watch.insert(p);
        }
    }

    for dir in &dirs_to_watch {
        let _ = watcher.watch(dir, RecursiveMode::NonRecursive);
    }

    *state.watched_dirs.lock().unwrap_or_else(|e| e.into_inner()) = dirs_to_watch;
    *state.watcher.lock().unwrap_or_else(|e| e.into_inner()) = Some(watcher);

    std::thread::spawn(move || {
        let mut last_emit = Instant::now() - Duration::from_secs(5);
        while rx.recv().is_ok() {
            // Debounce rapid filesystem events (e.g. browser downloads)
            if last_emit.elapsed() >= Duration::from_millis(450) {
                last_emit = Instant::now();
                let _ = app.emit("desktop-fs-changed", ());
            }
        }
    });
}

pub fn watch_extra_dir(state: &FsWatcherState, dir: &Path) {
    if !dir.exists() {
        return;
    }
    let mut dirs_guard = state.watched_dirs.lock().unwrap_or_else(|e| e.into_inner());
    if dirs_guard.contains(dir) {
        return;
    }
    if let Some(watcher) = state.watcher.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        if watcher.watch(dir, RecursiveMode::NonRecursive).is_ok() {
            dirs_guard.insert(dir.to_path_buf());
        }
    }
}

pub fn vault_root(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("vault");
    let _ = fs::create_dir_all(&dir);
    dir
}

#[cfg(windows)]
fn set_path_hidden_attr(path: &Path, hidden: bool) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        GetFileAttributesW, SetFileAttributesW, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM,
        FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
    };

    let wide: Vec<u16> = path
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    let mask = FILE_ATTRIBUTE_HIDDEN.0 | FILE_ATTRIBUTE_SYSTEM.0;
    unsafe {
        let attrs = GetFileAttributesW(PCWSTR(wide.as_ptr()));
        if attrs == INVALID_FILE_ATTRIBUTES {
            return false;
        }
        let new_attrs = if hidden {
            attrs | mask
        } else {
            attrs & !mask
        };
        if SetFileAttributesW(PCWSTR(wide.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(new_attrs)).is_ok() {
            notify_shell_path_change(path, path.is_dir(), !hidden);
            return true;
        }
    }
    false
}

#[cfg(not(windows))]
fn set_path_hidden_attr(_path: &Path, _hidden: bool) -> bool {
    false
}

#[cfg(windows)]
fn notify_shell_path_change(path: &Path, is_dir: bool, created: bool) {
    use windows::Win32::UI::Shell::{
        SHChangeNotify, SHCNE_CREATE, SHCNE_DELETE, SHCNE_MKDIR, SHCNE_RMDIR, SHCNF_FLUSHNOWAIT,
        SHCNF_PATHW,
    };

    let event = match (created, is_dir) {
        (true, true) => SHCNE_MKDIR,
        (true, false) => SHCNE_CREATE,
        (false, true) => SHCNE_RMDIR,
        (false, false) => SHCNE_DELETE,
    };

    let wide: Vec<u16> = path
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();

    unsafe {
        SHChangeNotify(
            event,
            SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
            Some(wide.as_ptr() as *const _),
            None,
        );
    }
}

#[cfg(not(windows))]
fn notify_shell_path_change(_path: &Path, _is_dir: bool, _created: bool) {}

/// Core testable stash logic operating on explicit desktop and vault directories.
fn stash_desktop_file_with_dirs(
    raw_path: &str,
    user_desktop: &Path,
    vault_dir: &Path,
) -> Result<String, String> {
    let src = PathBuf::from(raw_path);
    if !src.exists() {
        return Err(format!("文件不存在或已被移动: {}", raw_path));
    }

    let vault_lower = vault_dir.to_string_lossy().to_lowercase();
    let src_lower = src.to_string_lossy().to_lowercase();
    if src_lower.starts_with(&vault_lower) {
        return Ok(raw_path.to_string());
    }

    let public_desktop = Path::new(r"C:\Users\Public\Desktop");
    let is_on_desktop = src
        .parent()
        .map(|p| {
            let p_str = p.to_string_lossy();
            p_str.eq_ignore_ascii_case(&user_desktop.to_string_lossy())
                || p_str.eq_ignore_ascii_case(&public_desktop.to_string_lossy())
        })
        .unwrap_or(false);

    if !is_on_desktop {
        return Ok(raw_path.to_string());
    }

    let Some(file_name) = src.file_name() else {
        return Ok(raw_path.to_string());
    };

    let is_dir = src.is_dir();
    fs::create_dir_all(vault_dir).map_err(|e| format!("创建收纳目录失败: {}", e))?;

    let file_name_str = file_name.to_string_lossy();
    let direct_dest = vault_dir.join(file_name);
    let use_direct = !direct_dest.exists() && !file_name_str.starts_with("slot-");

    let (dest, created_slot): (PathBuf, Option<PathBuf>) = if use_direct {
        (direct_dest, None)
    } else {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let slot_dir = vault_dir.join(format!("slot-{}", stamp));
        fs::create_dir_all(&slot_dir).map_err(|e| format!("创建收纳目录失败: {}", e))?;
        (slot_dir.join(file_name), Some(slot_dir))
    };

    match fs::rename(&src, &dest) {
        Ok(()) => {
            notify_shell_path_change(&src, is_dir, false);
            Ok(dest.to_string_lossy().to_string())
        }
        Err(_) => {
            // Folder/file is likely locked by another running app (e.g. Explorer/VSCode/WPS).
            // Clean up empty slot (if created) and hide it on the Desktop via FILE_ATTRIBUTE_HIDDEN instead.
            if let Some(slot_dir) = created_slot {
                let _ = fs::remove_dir(&slot_dir);
            }
            let _ = set_path_hidden_attr(&src, true);
            Ok(raw_path.to_string())
        }
    }
}

/// Move a file/folder from the user's Desktop into the app's vault so it is hidden from native Desktop.
/// Non-desktop files (or Public Desktop files lacking write permission) are returned unchanged.
pub fn stash_desktop_file(app: &AppHandle, raw_path: &str) -> Result<String, String> {
    let Some(user_desktop) = dirs::desktop_dir() else {
        let src = PathBuf::from(raw_path);
        if !src.exists() {
            return Err(format!("文件不存在: {}", raw_path));
        }
        return Ok(raw_path.to_string());
    };
    stash_desktop_file_with_dirs(raw_path, &user_desktop, &vault_root(app))
}

/// Core testable restore logic operating on explicit desktop and vault directories.
fn restore_to_desktop_with_dirs(
    raw_path: &str,
    user_desktop: &Path,
    vault_dir: &Path,
) -> Result<String, String> {
    let src = PathBuf::from(raw_path);
    let vault_lower = vault_dir.to_string_lossy().to_lowercase();
    let src_lower = src.to_string_lossy().to_lowercase();
    if !src.exists() {
        return Ok(raw_path.to_string());
    }
    if !src_lower.starts_with(&vault_lower) {
        // If it was hidden in-place on Desktop (fallback for locked items), unhide it
        let public_desktop = Path::new(r"C:\Users\Public\Desktop");
        let is_on_desktop = src
            .parent()
            .map(|p| {
                let p_str = p.to_string_lossy();
                p_str.eq_ignore_ascii_case(&user_desktop.to_string_lossy())
                    || p_str.eq_ignore_ascii_case(&public_desktop.to_string_lossy())
            })
            .unwrap_or(false);
        if is_on_desktop {
            let _ = set_path_hidden_attr(&src, false);
        }
        return Ok(raw_path.to_string());
    }

    let is_dir = src.is_dir();
    let file_name = src
        .file_name()
        .ok_or_else(|| "无效文件名".to_string())?
        .to_string_lossy()
        .to_string();

    let mut dest = user_desktop.join(&file_name);
    if dest.exists() {
        let stem = src
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| file_name.clone());
        let ext = src
            .extension()
            .map(|e| format!(".{}", e.to_string_lossy()))
            .unwrap_or_default();
        let mut idx = 1;
        while dest.exists() {
            dest = user_desktop.join(format!("{} ({}){}", stem, idx, ext));
            idx += 1;
        }
    }

    fs::rename(&src, &dest).map_err(|e| format!("还原到桌面失败: {}", e))?;
    notify_shell_path_change(&dest, is_dir, true);

    if let Some(parent) = src.parent() {
        let parent_lower = parent.to_string_lossy().to_lowercase();
        if parent_lower.starts_with(&vault_lower) && parent != vault_dir {
            let _ = fs::remove_dir(parent);
        }
    }

    Ok(dest.to_string_lossy().to_string())
}

#[cfg(windows)]
fn position_desktop_icon_at_point(dest_path: PathBuf, target_x: i32, target_y: i32) {
    std::thread::spawn(move || {
        use windows::core::{Interface, PCWSTR, VARIANT};
        use windows::Win32::Foundation::POINT;
        use windows::Win32::System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IServiceProvider,
            CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED,
        };
        use windows::Win32::UI::Shell::Common::ITEMIDLIST;
        use windows::Win32::UI::Shell::{
            IFolderView, IShellBrowser, IShellWindows, ILFindLastID, SHParseDisplayName,
            SID_STopLevelBrowser, ShellWindows, CSIDL_DESKTOP, SVSI_POSITIONITEM, SWC_DESKTOP,
            SWFO_NEEDDISPATCH,
        };

        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);

            let wide_path: Vec<u16> = dest_path
                .to_string_lossy()
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();

            // Retry briefly to give Windows Explorer time to register the restored item in its view
            for delay_ms in [60u64, 160u64, 300u64] {
                std::thread::sleep(Duration::from_millis(delay_ms));

                let Ok(shell_windows): Result<IShellWindows, _> =
                    CoCreateInstance(&ShellWindows, None, CLSCTX_LOCAL_SERVER)
                else {
                    continue;
                };

                let mut desktop_hwnd = 0i32;
                let loc = VARIANT::from(CSIDL_DESKTOP as i32);
                let empty = VARIANT::default();
                let Ok(disp) = shell_windows.FindWindowSW(
                    &loc,
                    &empty,
                    SWC_DESKTOP,
                    &mut desktop_hwnd,
                    SWFO_NEEDDISPATCH,
                ) else {
                    continue;
                };

                let Ok(sp) = disp.cast::<IServiceProvider>() else {
                    continue;
                };
                let Ok(browser) = sp.QueryService::<IShellBrowser>(&SID_STopLevelBrowser) else {
                    continue;
                };
                let Ok(shell_view) = browser.QueryActiveShellView() else {
                    continue;
                };
                let Ok(folder_view) = shell_view.cast::<IFolderView>() else {
                    continue;
                };

                let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                if SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut pidl, 0, None).is_ok()
                    && !pidl.is_null()
                {
                    let child_pidl = ILFindLastID(pidl) as *const ITEMIDLIST;
                    let pt = POINT {
                        x: target_x,
                        y: target_y,
                    };
                    let ok = folder_view
                        .SelectAndPositionItems(
                            1,
                            &child_pidl,
                            Some(&pt),
                            SVSI_POSITIONITEM.0 as u32,
                        )
                        .is_ok();
                    CoTaskMemFree(Some(pidl as *const _));
                    if ok {
                        break;
                    }
                }
            }

            CoUninitialize();
        }
    });
}

/// Restore a vaulted file/folder back to the user's Desktop.
/// When `at_cursor` is true, positions the restored icon at the current mouse cursor on the Desktop.
pub fn restore_to_desktop(
    app: &AppHandle,
    raw_path: &str,
    at_cursor: bool,
) -> Result<String, String> {
    #[cfg(windows)]
    let drop_pt = if at_cursor {
        use windows::Win32::Foundation::POINT;
        use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut pt = POINT::default();
        if unsafe { GetCursorPos(&mut pt).is_ok() } {
            Some((pt.x, pt.y))
        } else {
            None
        }
    } else {
        None
    };

    #[cfg(not(windows))]
    let _ = at_cursor;

    let user_desktop = dirs::desktop_dir().ok_or_else(|| "无法获取用户桌面路径".to_string())?;
    let restored = restore_to_desktop_with_dirs(raw_path, &user_desktop, &vault_root(app))?;

    #[cfg(windows)]
    if let Some((x, y)) = drop_pt {
        // Center icon roughly on cursor drop point
        position_desktop_icon_at_point(PathBuf::from(&restored), (x - 32).max(0), (y - 32).max(0));
    }

    Ok(restored)
}

/// Core testable restore-all logic: restores flat files/folders in `vault_dir`
/// as well as legacy/conflict items nested inside `slot-*` subdirectories.
fn restore_all_vault_files_with_dirs(
    user_desktop: &Path,
    vault_dir: &Path,
) -> Result<usize, String> {
    let mut restored_count = 0usize;
    let Ok(entries) = fs::read_dir(vault_dir) else {
        return Ok(0);
    };
    for entry in entries.flatten() {
        let entry_path = entry.path();
        let is_slot_dir = entry_path.is_dir()
            && entry
                .file_name()
                .to_string_lossy()
                .starts_with("slot-");

        if is_slot_dir {
            if let Ok(files) = fs::read_dir(&entry_path) {
                for file_entry in files.flatten() {
                    let file_str = file_entry.path().to_string_lossy().to_string();
                    if restore_to_desktop_with_dirs(&file_str, user_desktop, vault_dir).is_ok() {
                        restored_count += 1;
                    }
                }
            }
            let _ = fs::remove_dir(&entry_path);
        } else {
            let file_str = entry_path.to_string_lossy().to_string();
            if restore_to_desktop_with_dirs(&file_str, user_desktop, vault_dir).is_ok() {
                restored_count += 1;
            }
        }
    }
    Ok(restored_count)
}

/// Restore EVERY file/folder currently sitting in the vault back to the user's Desktop.
pub fn restore_all_vault_files(app: &AppHandle) -> Result<usize, String> {
    let user_desktop = dirs::desktop_dir().ok_or_else(|| "无法获取用户桌面路径".to_string())?;
    restore_all_vault_files_with_dirs(&user_desktop, &vault_root(app))
}

/// Move a file or folder to the Windows Recycle Bin (safe delete).
pub fn delete_to_recycle_bin(raw_path: &str) -> Result<(), String> {
    let target = PathBuf::from(raw_path);
    if !target.exists() {
        return Ok(());
    }

    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::Shell::{
            SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT, FO_DELETE,
            SHFILEOPSTRUCTW,
        };

        // SHFileOperationW requires a double-null-terminated UTF-16 string
        let mut wide: Vec<u16> = raw_path.encode_utf16().collect();
        wide.push(0);
        wide.push(0);

        let mut op = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: PCWSTR(wide.as_ptr()),
            fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT).0 as u16,
            ..Default::default()
        };

        let code = unsafe { SHFileOperationW(&mut op) };
        if code != 0 {
            return Err(format!("移入回收站失败，错误码: {}", code));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        if target.is_dir() {
            fs::remove_dir_all(target).map_err(|e| e.to_string())
        } else {
            fs::remove_file(target).map_err(|e| e.to_string())
        }
    }
}

pub fn rename_item(raw_path: &str, new_name: &str) -> Result<String, String> {
    let old_path = PathBuf::from(raw_path);
    if !old_path.exists() {
        return Err("原文件或文件夹不存在".to_string());
    }

    let trimmed = new_name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err("名称不能为空".to_string());
    }

    const INVALID_CHARS: &[char] = &['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
    if trimmed.chars().any(|c| INVALID_CHARS.contains(&c)) {
        return Err("名称不能包含 \\ / : * ? \" < > | 等非法字符".to_string());
    }

    let parent = old_path
        .parent()
        .ok_or_else(|| "无法确定所在目录".to_string())?;

    let is_dir = old_path.is_dir();
    let old_ext = if is_dir {
        String::new()
    } else {
        old_path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    };

    // Preserve .lnk / .url extension automatically since display names hide shortcut extensions
    let final_name = if !is_dir && (old_ext == "lnk" || old_ext == "url") {
        let suffix = format!(".{}", old_ext);
        if trimmed.to_lowercase().ends_with(&suffix) {
            trimmed.to_string()
        } else {
            format!("{}{}", trimmed, suffix)
        }
    } else {
        trimmed.to_string()
    };

    let new_path = parent.join(&final_name);
    let old_str = old_path.to_string_lossy().to_string();
    let new_str = new_path.to_string_lossy().to_string();

    if old_str == new_str {
        return Ok(new_str);
    }

    let is_case_only_rename = old_str.eq_ignore_ascii_case(&new_str);
    if new_path.exists() && !is_case_only_rename {
        return Err(format!("同目录下已存在名为“{}”的项目", final_name));
    }

    fs::rename(&old_path, &new_path).map_err(|e| format!("重命名失败: {}", e))?;

    Ok(new_str)
}

pub fn reveal_in_explorer(raw_path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .args(["/select,", raw_path])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .args(["-R", raw_path])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = raw_path;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stash_and_restore_no_ghost_duplicates() {
        let base = std::env::temp_dir().join(format!(
            "desktop_fences_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let desktop = base.join("desktop");
        let vault = base.join("vault");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(&vault).unwrap();

        let sample = desktop.join("demo_video.mp4");
        fs::write(&sample, b"hello video").unwrap();
        let sample_str = sample.to_string_lossy().to_string();

        // First stash succeeds and removes file from desktop
        let stashed = stash_desktop_file_with_dirs(&sample_str, &desktop, &vault).unwrap();
        assert!(!sample.exists(), "Original desktop file should be moved");
        assert!(Path::new(&stashed).exists(), "Stashed file must exist in vault");

        // Second stash on already-moved desktop path MUST return Err (prevents duplicate ghost entries)
        let dup_res = stash_desktop_file_with_dirs(&sample_str, &desktop, &vault);
        assert!(dup_res.is_err(), "Re-stashing moved path must return Err");

        // Restoring moves it back to desktop cleanly
        let restored = restore_to_desktop_with_dirs(&stashed, &desktop, &vault).unwrap();
        assert!(Path::new(&restored).exists(), "Restored file must exist on desktop");
        assert!(!Path::new(&stashed).exists(), "Vault file should be moved back");

        // Test hidden attribute fallback & unhide on restore
        let locked_dir = desktop.join("locked_folder");
        fs::create_dir_all(&locked_dir).unwrap();
        assert!(set_path_hidden_attr(&locked_dir, true));
        let locked_str = locked_dir.to_string_lossy().to_string();
        let unhidden = restore_to_desktop_with_dirs(&locked_str, &desktop, &vault).unwrap();
        assert_eq!(unhidden, locked_str);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_flat_vault_layout_and_conflict_slot_fallback() {
        let base = std::env::temp_dir().join(format!(
            "desktop_fences_flat_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let desktop = base.join("desktop");
        let vault = base.join("vault");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(&vault).unwrap();

        // 1. Normal file is stashed flat at vault/report.txt
        let file1 = desktop.join("report.txt");
        fs::write(&file1, b"v1").unwrap();
        let stashed1 =
            stash_desktop_file_with_dirs(&file1.to_string_lossy(), &desktop, &vault).unwrap();
        assert_eq!(PathBuf::from(&stashed1), vault.join("report.txt"));

        // 2. Conflicting file with same name falls back to vault/slot-*/report.txt
        let file2 = desktop.join("report.txt");
        fs::write(&file2, b"v2").unwrap();
        let stashed2 =
            stash_desktop_file_with_dirs(&file2.to_string_lossy(), &desktop, &vault).unwrap();
        let stashed2_path = PathBuf::from(&stashed2);
        assert_ne!(stashed2_path, vault.join("report.txt"));
        assert!(stashed2_path
            .parent()
            .unwrap()
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("slot-"));

        // 3. Normal folder is stashed flat at vault/MyProject (preserving inner files)
        let folder = desktop.join("MyProject");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("readme.md"), b"doc").unwrap();
        let stashed_dir =
            stash_desktop_file_with_dirs(&folder.to_string_lossy(), &desktop, &vault).unwrap();
        assert_eq!(PathBuf::from(&stashed_dir), vault.join("MyProject"));

        // 4. restore_all restores flat file, conflict file, and flat folder intact (without unpacking folder!)
        let count = restore_all_vault_files_with_dirs(&desktop, &vault).unwrap();
        assert_eq!(count, 3);
        assert!(desktop.join("MyProject").join("readme.md").exists());
        assert!(desktop.join("report.txt").exists());
        assert!(desktop.join("report (1).txt").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_rename_item_validation_and_shortcut_ext() {
        let base = std::env::temp_dir().join(format!(
            "desktop_fences_rename_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();

        // Regular file rename
        let file = base.join("notes.txt");
        fs::write(&file, b"abc").unwrap();
        let renamed = rename_item(&file.to_string_lossy(), "summary.txt").unwrap();
        assert_eq!(PathBuf::from(&renamed), base.join("summary.txt"));
        assert!(base.join("summary.txt").exists());

        // Shortcut preserves .lnk extension automatically
        let lnk = base.join("WeChat.lnk");
        fs::write(&lnk, b"fake lnk").unwrap();
        let renamed_lnk = rename_item(&lnk.to_string_lossy(), "微信").unwrap();
        assert_eq!(PathBuf::from(&renamed_lnk), base.join("微信.lnk"));
        assert!(base.join("微信.lnk").exists());

        // Invalid characters rejected
        assert!(rename_item(&renamed, "bad/name.txt").is_err());
        assert!(rename_item(&renamed, "   ").is_err());

        // Duplicate name rejected
        let another = base.join("other.txt");
        fs::write(&another, b"def").unwrap();
        assert!(rename_item(&renamed, "other.txt").is_err());

        let _ = fs::remove_dir_all(&base);
    }
}
