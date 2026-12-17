use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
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
    pub is_thumbnail: bool,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileMoveProgress {
    pub name: String,
    pub copied_bytes: u64,
    pub total_bytes: u64,
    pub percent: f64,
    pub done: bool,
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

pub fn list_desktop_items(
    show_shortcut_arrow: bool,
    show_media_thumbnails: bool,
) -> Vec<DesktopItem> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();

    for (dir, source) in get_desktop_paths() {
        for item in list_directory_items(&dir, source, show_shortcut_arrow, show_media_thumbnails) {
            if seen.insert(item.path.to_lowercase()) {
                result.push(item);
            }
        }
    }
    result
}

fn is_media_thumbnail_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "bmp"
            | "gif"
            | "ico"
            | "tif"
            | "tiff"
            | "heic"
            | "avif"
            | "svg"
            | "mp4"
            | "mkv"
            | "avi"
            | "mov"
            | "wmv"
            | "webm"
            | "m4v"
            | "flv"
            | "ts"
    )
}

static THUMB_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

pub fn build_item_from_path(
    path: &Path,
    source: &str,
    show_shortcut_arrow: bool,
    show_media_thumbnails: bool,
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
    let (size, modified_ms) = match fs::metadata(path) {
        Ok(meta) => {
            let sz = if is_dir { 0 } else { meta.len() };
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            (sz, mtime)
        }
        Err(_) => (0, 0),
    };

    let mut is_thumbnail = false;
    let icon_base64 = if show_media_thumbnails && !is_dir && is_media_thumbnail_ext(&ext) {
        let cache_key = format!("{}|{}|{}", path_str.to_lowercase(), size, modified_ms);
        let cache = THUMB_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
        let cached = cache.lock().ok().and_then(|g| g.get(&cache_key).cloned());
        if let Some(url) = cached {
            is_thumbnail = true;
            Some(url)
        } else if let Some(url) = extract_file_thumbnail_data_url(&path_str, 128) {
            is_thumbnail = true;
            if let Ok(mut g) = cache.lock() {
                if g.len() > 600 {
                    g.clear();
                }
                g.insert(cache_key, url.clone());
            }
            Some(url)
        } else {
            extract_icon_as_png_data_url(&path_str, show_shortcut_arrow)
        }
    } else {
        extract_icon_as_png_data_url(&path_str, show_shortcut_arrow)
    };

    Some(DesktopItem {
        name: display_name,
        path: path_str,
        ext,
        is_dir,
        is_shortcut,
        source: source.to_string(),
        icon_base64,
        is_thumbnail,
        size,
        modified_ms,
    })
}

pub fn list_items_by_paths(
    paths: &[String],
    show_shortcut_arrow: bool,
    show_media_thumbnails: bool,
) -> Vec<DesktopItem> {
    paths
        .iter()
        .filter_map(|p| {
            build_item_from_path(
                Path::new(p),
                "external",
                show_shortcut_arrow,
                show_media_thumbnails,
            )
        })
        .collect()
}

pub fn list_directory_items(
    dir: &Path,
    source: &str,
    show_shortcut_arrow: bool,
    show_media_thumbnails: bool,
) -> Vec<DesktopItem> {
    let mut items = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return items;
    };

    for entry in entries.flatten() {
        if let Some(item) = build_item_from_path(
            &entry.path(),
            source,
            show_shortcut_arrow,
            show_media_thumbnails,
        ) {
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

#[cfg(windows)]
pub fn extract_file_thumbnail_data_url(path: &str, max_dim: i32) -> Option<String> {
    use std::mem::size_of;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{
        IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK,
        SIIGBF_THUMBNAILONLY,
    };

    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let dim = max_dim.clamp(48, 512);
    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let com_inited = hr.is_ok();
        let result = (|| -> Option<String> {
            let factory: IShellItemImageFactory =
                SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).ok()?;
            let hbm = factory
                .GetImage(
                    SIZE { cx: dim, cy: dim },
                    SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK,
                )
                .ok()?;
            if hbm.is_invalid() {
                return None;
            }

            let mut bmp = BITMAP::default();
            if GetObjectW(
                hbm,
                size_of::<BITMAP>() as i32,
                Some(&mut bmp as *mut _ as *mut _),
            ) == 0
            {
                let _ = DeleteObject(hbm);
                return None;
            }

            let width = bmp.bmWidth;
            let height = bmp.bmHeight.abs();
            if width <= 0 || height <= 0 || width > 2048 || height > 2048 {
                let _ = DeleteObject(hbm);
                return None;
            }

            let hdc = CreateCompatibleDC(None);
            let mut bi = BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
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
            let _ = DeleteDC(hdc);
            let _ = DeleteObject(hbm);

            if lines == 0 {
                return None;
            }

            let has_alpha = pixels.chunks_exact(4).any(|px| px[3] != 0);
            for px in pixels.chunks_exact_mut(4) {
                px.swap(0, 2);
                if !has_alpha {
                    px[3] = 255;
                }
            }

            let mut png_bytes = Vec::new();
            {
                let mut encoder = png::Encoder::new(&mut png_bytes, width as u32, height as u32);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                let mut writer = encoder.write_header().ok()?;
                writer.write_image_data(&pixels).ok()?;
            }
            Some(format!("data:image/png;base64,{}", BASE64.encode(png_bytes)))
        })();

        if com_inited {
            CoUninitialize();
        }
        result
    }
}

#[cfg(not(windows))]
pub fn extract_file_thumbnail_data_url(_path: &str, _max_dim: i32) -> Option<String> {
    None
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
            if cfg!(debug_assertions) {
                return Err(
                    "开发调试模式（Debug）不支持开启开机自启，请使用正式打包版本".to_string(),
                );
            }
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

static VAULT_SYNC_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn is_valid_single_folder_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return false;
    }
    const INVALID_CHARS: &[char] = &['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
    if trimmed.chars().any(|c| INVALID_CHARS.contains(&c)) {
        return false;
    }
    if trimmed.to_lowercase().starts_with("slot-") {
        return false;
    }
    true
}

fn sanitize_vault_folder_name(title: &str, fallback_id: &str) -> String {
    const INVALID_CHARS: &[char] = &['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
        "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    ];

    let clean = |raw: &str| -> String {
        let replaced: String = raw
            .trim()
            .chars()
            .map(|c| if INVALID_CHARS.contains(&c) || c.is_control() { '_' } else { c })
            .collect();
        let trimmed = replaced.trim_matches(|c: char| c == ' ' || c == '.').to_string();
        if trimmed.is_empty()
            || trimmed == "."
            || trimmed == ".."
            || trimmed.to_lowercase().starts_with("slot-")
            || RESERVED.iter().any(|r| trimmed.eq_ignore_ascii_case(r))
        {
            String::new()
        } else {
            trimmed
        }
    };

    let primary = clean(title);
    if !primary.is_empty() {
        return primary;
    }
    let fallback = clean(fallback_id);
    if !fallback.is_empty() {
        return fallback;
    }
    "分区".to_string()
}

fn allocate_unique_vault_folder_name(
    vault_dir: &Path,
    desired: &str,
    used_lower: &HashSet<String>,
) -> String {
    let mut candidate = desired.to_string();
    let mut idx = 2usize;
    while used_lower.contains(&candidate.to_lowercase()) || vault_dir.join(&candidate).exists() {
        candidate = format!("{} ({})", desired, idx);
        idx += 1;
    }
    candidate
}

fn resolve_vault_target_dir(vault_dir: &Path, fence_folder: Option<&str>) -> PathBuf {
    if let Some(folder) = fence_folder {
        let trimmed = folder.trim();
        if is_valid_single_folder_name(trimmed) {
            let sub = vault_dir.join(trimmed);
            let _ = fs::create_dir_all(&sub);
            return sub;
        }
    }
    let _ = fs::create_dir_all(vault_dir);
    vault_dir.to_path_buf()
}

fn ensure_fence_vault_dir_with_root(
    vault_dir: &Path,
    fence_id: &str,
    fence_title: &str,
    existing_folder: Option<&str>,
    used_folders: &[String],
) -> Result<String, String> {
    fs::create_dir_all(vault_dir).map_err(|e| format!("创建收纳仓根目录失败: {}", e))?;
    if let Some(existing) = existing_folder {
        let trimmed = existing.trim();
        if is_valid_single_folder_name(trimmed) {
            let dir = vault_dir.join(trimmed);
            fs::create_dir_all(&dir).map_err(|e| format!("创建分区收纳目录失败: {}", e))?;
            return Ok(trimmed.to_string());
        }
    }
    let desired = sanitize_vault_folder_name(fence_title, fence_id);
    let used_lower: HashSet<String> = used_folders
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let allocated = allocate_unique_vault_folder_name(vault_dir, &desired, &used_lower);
    let dir = vault_dir.join(&allocated);
    fs::create_dir_all(&dir).map_err(|e| format!("创建分区收纳目录失败: {}", e))?;
    Ok(allocated)
}

fn collect_used_vault_folders(
    cfg: &crate::rules::AppConfig,
    exclude_id: Option<&str>,
) -> Vec<String> {
    let mut used = Vec::new();
    for f in &cfg.fences {
        if exclude_id != Some(f.id.as_str()) {
            if let Some(vf) = &f.vault_folder {
                used.push(vf.clone());
            }
        }
        for t in &f.tabs {
            if exclude_id != Some(t.id.as_str()) {
                if let Some(vf) = &t.vault_folder {
                    used.push(vf.clone());
                }
            }
        }
    }
    used
}

pub fn ensure_fence_vault_dir(
    app: &AppHandle,
    owner_id: &str,
    title: &str,
    existing_folder: Option<&str>,
) -> Result<String, String> {
    let vault = vault_root(app);
    let cfg = crate::rules::load_config(app);
    let used = collect_used_vault_folders(&cfg, Some(owner_id));
    ensure_fence_vault_dir_with_root(&vault, owner_id, title, existing_folder, &used)
}

pub fn open_fence_vault_dir(
    app: &AppHandle,
    owner_id: &str,
    title: &str,
    existing_folder: Option<&str>,
) -> Result<(String, String), String> {
    let folder_name = ensure_fence_vault_dir(app, owner_id, title, existing_folder)?;
    let full_path = vault_root(app).join(&folder_name);
    let full_str = full_path.to_string_lossy().to_string();
    open_shell_item(&full_str)?;
    Ok((folder_name, full_str))
}

fn rename_fence_vault_dir_with_root(
    vault_dir: &Path,
    old_folder: &str,
    new_title: &str,
    used_folders: &[String],
) -> Option<(String, String, String)> {
    let old_trimmed = old_folder.trim();
    if !is_valid_single_folder_name(old_trimmed) {
        return None;
    }
    let old_path = vault_dir.join(old_trimmed);
    if !old_path.exists() || !old_path.is_dir() {
        return None;
    }
    let desired = sanitize_vault_folder_name(new_title, old_trimmed);
    if desired.eq_ignore_ascii_case(old_trimmed) {
        return None;
    }
    let used_lower: HashSet<String> = used_folders
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case(old_trimmed))
        .collect();
    let new_folder = allocate_unique_vault_folder_name(vault_dir, &desired, &used_lower);
    let new_path = vault_dir.join(&new_folder);
    match fs::rename(&old_path, &new_path) {
        Ok(()) => Some((
            new_folder,
            old_path.to_string_lossy().to_string(),
            new_path.to_string_lossy().to_string(),
        )),
        Err(_) => None,
    }
}

pub fn rename_fence_vault_dir(
    app: &AppHandle,
    owner_id: &str,
    old_folder: &str,
    new_title: &str,
) -> Option<(String, String, String)> {
    let vault = vault_root(app);
    let cfg = crate::rules::load_config(app);
    let used = collect_used_vault_folders(&cfg, Some(owner_id));
    rename_fence_vault_dir_with_root(&vault, old_folder, new_title, &used)
}

pub fn remove_empty_fence_vault_dir(app: &AppHandle, folder_name: &str) {
    let trimmed = folder_name.trim();
    if !is_valid_single_folder_name(trimmed) {
        return;
    }
    let dir = vault_root(app).join(trimmed);
    if dir.exists() && dir.is_dir() {
        let _ = fs::remove_dir(&dir);
    }
}

fn sync_fences_vault_dirs_with_root(
    config: &mut crate::rules::AppConfig,
    vault_dir: &Path,
) -> bool {
    let _ = fs::create_dir_all(vault_dir);
    let mut changed = false;

    let mut used_lower: HashSet<String> = config
        .fences
        .iter()
        .flat_map(|f| f.tabs.iter())
        .filter_map(|t| t.vault_folder.as_deref())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let vault_prefix = format!(
        "{}{}",
        vault_dir
            .to_string_lossy()
            .trim_end_matches(&['\\', '/'][..])
            .to_lowercase(),
        std::path::MAIN_SEPARATOR
    );

    for fence in &mut config.fences {
        let legacy_fence_folder = fence.vault_folder.clone();
        let mut legacy_claimed = false;
        let mut first_regular_folder: Option<String> = None;

        for tab in &mut fence.tabs {
            if tab.mapped_path.is_some() {
                continue;
            }

            let folder_name = match tab.vault_folder.as_deref() {
                Some(existing) if is_valid_single_folder_name(existing) => {
                    let name = existing.trim().to_string();
                    let _ = fs::create_dir_all(vault_dir.join(&name));
                    name
                }
                _ => {
                    // Migrate first regular tab smoothly from legacy fence-level vault_folder (v1.8.3)
                    let inherited = if !legacy_claimed {
                        legacy_fence_folder
                            .as_deref()
                            .map(|s| s.trim())
                            .filter(|s| {
                                is_valid_single_folder_name(s)
                                    && !used_lower.contains(&s.to_lowercase())
                            })
                            .map(|s| s.to_string())
                    } else {
                        None
                    };

                    let allocated = if let Some(inh) = inherited {
                        legacy_claimed = true;
                        inh
                    } else {
                        let desired = sanitize_vault_folder_name(&tab.title, &tab.id);
                        allocate_unique_vault_folder_name(vault_dir, &desired, &used_lower)
                    };
                    let _ = fs::create_dir_all(vault_dir.join(&allocated));
                    used_lower.insert(allocated.to_lowercase());
                    tab.vault_folder = Some(allocated.clone());
                    changed = true;
                    allocated
                }
            };

            if first_regular_folder.is_none() {
                first_regular_folder = Some(folder_name.clone());
            }

            let target_dir = vault_dir.join(&folder_name);
            let target_lower = target_dir
                .to_string_lossy()
                .trim_end_matches(&['\\', '/'][..])
                .to_lowercase();
            let target_prefix = format!("{}{}", target_lower, std::path::MAIN_SEPARATOR);

            // Migrate any existing vaulted items of this tab into its dedicated folder
            for item_path in &mut tab.item_paths {
                let src = PathBuf::from(&*item_path);
                if !src.exists() {
                    continue;
                }
                let src_lower = src.to_string_lossy().to_lowercase();
                if !src_lower.starts_with(&vault_prefix) {
                    continue;
                }
                if src_lower == target_lower || src_lower.starts_with(&target_prefix) {
                    continue;
                }
                let Some(file_name) = src.file_name() else {
                    continue;
                };
                let file_name_str = file_name.to_string_lossy();
                let direct_dest = target_dir.join(file_name);
                let use_direct = !direct_dest.exists() && !file_name_str.starts_with("slot-");
                let (dest, created_slot): (PathBuf, Option<PathBuf>) = if use_direct {
                    (direct_dest, None)
                } else {
                    let stamp = SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_nanos())
                        .unwrap_or(0);
                    let slot_dir = target_dir.join(format!("slot-{}", stamp));
                    if fs::create_dir_all(&slot_dir).is_err() {
                        continue;
                    }
                    (slot_dir.join(file_name), Some(slot_dir))
                };

                match fs::rename(&src, &dest) {
                    Ok(()) => {
                        if let Some(old_parent) = src.parent() {
                            if old_parent
                                .file_name()
                                .map(|n| n.to_string_lossy().starts_with("slot-"))
                                .unwrap_or(false)
                            {
                                let _ = fs::remove_dir(old_parent);
                            }
                        }
                        *item_path = dest.to_string_lossy().to_string();
                        changed = true;
                    }
                    Err(_) => {
                        if let Some(slot_dir) = created_slot {
                            let _ = fs::remove_dir(&slot_dir);
                        }
                    }
                }
            }
        }

        if fence.vault_folder != first_regular_folder {
            fence.vault_folder = first_regular_folder;
            changed = true;
        }
    }

    changed
}

pub fn sync_fence_vault_dirs(app: &AppHandle) -> Result<crate::rules::AppConfig, String> {
    let lock = VAULT_SYNC_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().map_err(|_| "获取收纳仓同步锁失败".to_string())?;
    let mut cfg = crate::rules::load_config(app);
    let vault = vault_root(app);
    if sync_fences_vault_dirs_with_root(&mut cfg, &vault) {
        crate::rules::save_config(app, &cfg)?;
        let _ = app.emit("config-updated", &cfg);
    }
    Ok(cfg)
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
pub fn stash_desktop_file(
    app: &AppHandle,
    raw_path: &str,
    fence_folder: Option<&str>,
) -> Result<String, String> {
    let Some(user_desktop) = dirs::desktop_dir() else {
        let src = PathBuf::from(raw_path);
        if !src.exists() {
            return Err(format!("文件不存在: {}", raw_path));
        }
        return Ok(raw_path.to_string());
    };
    let target_vault = resolve_vault_target_dir(&vault_root(app), fence_folder);
    stash_desktop_file_with_dirs(raw_path, &user_desktop, &target_vault)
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
        let is_slot_dir = parent
            .file_name()
            .map(|n| n.to_string_lossy().starts_with("slot-"))
            .unwrap_or(false);
        if is_slot_dir && parent_lower.starts_with(&vault_lower) && parent != vault_dir {
            let _ = fs::remove_dir(parent);
        }
    }

    Ok(dest.to_string_lossy().to_string())
}

pub fn get_cursor_screen_pos() -> Option<(i32, i32)> {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::POINT;
        use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
        let mut pt = POINT::default();
        if unsafe { GetCursorPos(&mut pt).is_ok() } {
            return Some((pt.x, pt.y));
        }
        None
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[cfg(windows)]
fn position_desktop_icons_at_point(dest_paths: Vec<PathBuf>, drop_x: i32, drop_y: i32) {
    if dest_paths.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        use windows::core::{Interface, PCWSTR, VARIANT};
        use windows::Win32::Foundation::POINT;
        use windows::Win32::Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        };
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

            // Determine the work area of the monitor containing the drop point
            let mut work_left = 0i32;
            let mut work_top = 0i32;
            let mut work_right = 1920i32;
            let mut work_bottom = 1040i32;
            let hmon = MonitorFromPoint(POINT { x: drop_x, y: drop_y }, MONITOR_DEFAULTTONEAREST);
            if !hmon.is_invalid() {
                let mut mi = MONITORINFO {
                    cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                if GetMonitorInfoW(hmon, &mut mi).as_bool() {
                    work_left = mi.rcWork.left;
                    work_top = mi.rcWork.top;
                    work_right = mi.rcWork.right;
                    work_bottom = mi.rcWork.bottom;
                }
            }

            let mut pending: Vec<(Vec<u16>, usize)> = dest_paths
                .into_iter()
                .enumerate()
                .map(|(idx, p)| {
                    let wide: Vec<u16> = p
                        .to_string_lossy()
                        .encode_utf16()
                        .chain(std::iter::once(0))
                        .collect();
                    (wide, idx)
                })
                .collect();
            let total_count = pending.len();

            // Retry briefly to give Windows Explorer time to register all restored items in its view
            for delay_ms in [60u64, 160u64, 300u64, 500u64] {
                if pending.is_empty() {
                    break;
                }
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

                // Query actual desktop grid spacing so multiple icons sit neatly side-by-side without overlapping
                let mut spacing = POINT::default();
                let (step_x, step_y) = if folder_view.GetSpacing(&mut spacing).is_ok()
                    && spacing.x >= 48
                    && spacing.y >= 48
                {
                    (spacing.x, spacing.y)
                } else {
                    (96, 100)
                };

                let max_rows_on_screen = ((work_bottom - work_top) / step_y).max(1);
                let rows_per_col = ((total_count as f64).sqrt().ceil() as i32)
                    .max(1)
                    .min(max_rows_on_screen);
                let cols = ((total_count as i32) + rows_per_col - 1) / rows_per_col;
                let cluster_w = cols * step_x;
                let cluster_h = (total_count as i32).min(rows_per_col) * step_y;

                let base_x = (drop_x - step_x / 2)
                    .min(work_right - cluster_w)
                    .max(work_left);
                let base_y = (drop_y - step_y / 2)
                    .min(work_bottom - cluster_h)
                    .max(work_top);

                let mut still_pending = Vec::new();
                for (wide_path, idx) in pending {
                    let col = (idx as i32) / rows_per_col;
                    let row = (idx as i32) % rows_per_col;
                    let pt = POINT {
                        x: (base_x + col * step_x).clamp(work_left, (work_right - step_x).max(work_left)),
                        y: (base_y + row * step_y).clamp(work_top, (work_bottom - step_y).max(work_top)),
                    };

                    let mut positioned = false;
                    let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                    if SHParseDisplayName(PCWSTR(wide_path.as_ptr()), None, &mut pidl, 0, None)
                        .is_ok()
                        && !pidl.is_null()
                    {
                        let child_pidl = ILFindLastID(pidl) as *const ITEMIDLIST;
                        positioned = folder_view
                            .SelectAndPositionItems(
                                1,
                                &child_pidl,
                                Some(&pt),
                                SVSI_POSITIONITEM.0 as u32,
                            )
                            .is_ok();
                        CoTaskMemFree(Some(pidl as *const _));
                    }

                    if !positioned {
                        still_pending.push((wide_path, idx));
                    }
                }
                pending = still_pending;
            }

            CoUninitialize();
        }
    });
}

pub fn position_desktop_icons(paths: &[String], x: i32, y: i32) {
    #[cfg(windows)]
    {
        let dest_paths: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
        position_desktop_icons_at_point(dest_paths, x, y);
    }
    #[cfg(not(windows))]
    {
        let _ = (paths, x, y);
    }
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
        get_cursor_screen_pos()
    } else {
        None
    };

    #[cfg(not(windows))]
    let _ = at_cursor;

    let user_desktop = dirs::desktop_dir().ok_or_else(|| "无法获取用户桌面路径".to_string())?;
    let restored = restore_to_desktop_with_dirs(raw_path, &user_desktop, &vault_root(app))?;

    #[cfg(windows)]
    if let Some((x, y)) = drop_pt {
        position_desktop_icons_at_point(vec![PathBuf::from(&restored)], x, y);
    }

    Ok(restored)
}

/// Core testable restore-all logic: restores flat files/folders in `vault_dir`,
/// items inside per-fence vault folders, as well as legacy/conflict items nested inside `slot-*` subdirectories.
fn restore_all_vault_files_with_dirs(
    user_desktop: &Path,
    vault_dir: &Path,
    fence_folders: &[String],
) -> Result<usize, String> {
    let mut restored_count = 0usize;
    let fence_folder_set: HashSet<String> = fence_folders
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let Ok(entries) = fs::read_dir(vault_dir) else {
        return Ok(0);
    };
    for entry in entries.flatten() {
        let entry_path = entry.path();
        let entry_name = entry.file_name().to_string_lossy().to_string();
        let is_slot_dir = entry_path.is_dir() && entry_name.starts_with("slot-");
        let is_fence_dir =
            entry_path.is_dir() && fence_folder_set.contains(&entry_name.to_lowercase());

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
        } else if is_fence_dir {
            if let Ok(children) = fs::read_dir(&entry_path) {
                for child in children.flatten() {
                    let child_path = child.path();
                    let child_is_slot = child_path.is_dir()
                        && child.file_name().to_string_lossy().starts_with("slot-");
                    if child_is_slot {
                        if let Ok(slot_files) = fs::read_dir(&child_path) {
                            for slot_entry in slot_files.flatten() {
                                let file_str = slot_entry.path().to_string_lossy().to_string();
                                if restore_to_desktop_with_dirs(&file_str, user_desktop, vault_dir)
                                    .is_ok()
                                {
                                    restored_count += 1;
                                }
                            }
                        }
                        let _ = fs::remove_dir(&child_path);
                    } else {
                        let file_str = child_path.to_string_lossy().to_string();
                        if restore_to_desktop_with_dirs(&file_str, user_desktop, vault_dir).is_ok()
                        {
                            restored_count += 1;
                        }
                    }
                }
            }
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
    let cfg = crate::rules::load_config(app);
    let fence_folders = collect_used_vault_folders(&cfg, None);
    restore_all_vault_files_with_dirs(&user_desktop, &vault_root(app), &fence_folders)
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

fn calc_total_size(path: &Path) -> u64 {
    if path.is_file() {
        return fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total = total.saturating_add(calc_total_size(&p));
            } else {
                total = total.saturating_add(entry.metadata().map(|m| m.len()).unwrap_or(0));
            }
        }
    }
    total
}

fn emit_move_progress(
    app: Option<&AppHandle>,
    name: &str,
    copied: u64,
    total: u64,
    done: bool,
) {
    if let Some(app_handle) = app {
        let percent = if done {
            100.0
        } else if total > 0 {
            ((copied as f64 / total as f64) * 100.0).min(99.5)
        } else {
            0.0
        };
        let _ = app_handle.emit(
            "file-move-progress",
            FileMoveProgress {
                name: name.to_string(),
                copied_bytes: copied,
                total_bytes: total,
                percent,
                done,
            },
        );
    }
}

fn copy_file_with_progress(
    src: &Path,
    dst: &Path,
    copied: &mut u64,
    total: u64,
    item_name: &str,
    app: Option<&AppHandle>,
    last_emit: &mut Instant,
) -> Result<(), String> {
    use std::io::{Read, Write};
    let mut reader = fs::File::open(src).map_err(|e| format!("打开源文件失败: {}", e))?;
    let mut writer = fs::File::create(dst).map_err(|e| format!("创建目标文件失败: {}", e))?;
    let mut buf = vec![0u8; 1024 * 1024]; // 1MB streaming buffer

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("读取源文件失败: {}", e))?;
        if n == 0 {
            break;
        }
        writer
            .write_all(&buf[..n])
            .map_err(|e| format!("写入目标文件失败: {}", e))?;
        *copied = copied.saturating_add(n as u64);
        if last_emit.elapsed() >= Duration::from_millis(60) {
            *last_emit = Instant::now();
            emit_move_progress(app, item_name, *copied, total, false);
        }
    }
    Ok(())
}

fn copy_dir_recursive_with_progress(
    src: &Path,
    dst: &Path,
    copied: &mut u64,
    total: u64,
    item_name: &str,
    app: Option<&AppHandle>,
    last_emit: &mut Instant,
) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建目标目录失败: {}", e))?;
    let entries = fs::read_dir(src).map_err(|e| format!("读取源目录失败: {}", e))?;
    for entry in entries.flatten() {
        let entry_path = entry.path();
        let target_path = dst.join(entry.file_name());
        if entry_path.is_dir() {
            copy_dir_recursive_with_progress(
                &entry_path,
                &target_path,
                copied,
                total,
                item_name,
                app,
                last_emit,
            )?;
        } else {
            copy_file_with_progress(
                &entry_path,
                &target_path,
                copied,
                total,
                item_name,
                app,
                last_emit,
            )?;
        }
    }
    Ok(())
}

fn unique_path_in_dir(dir: &Path, file_name: &std::ffi::OsStr) -> PathBuf {
    let direct = dir.join(file_name);
    if !direct.exists() {
        return direct;
    }
    let candidate = Path::new(file_name);
    let stem = candidate
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| file_name.to_string_lossy().to_string());
    let ext = candidate
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    for idx in 1..10000 {
        let next = dir.join(format!("{} ({}){}", stem, idx, ext));
        if !next.exists() {
            return next;
        }
    }
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    dir.join(format!("{}-{}{}", stem, ts, ext))
}

#[cfg(test)]
pub fn move_item_to_folder(raw_path: &str, target_dir: &str) -> Result<String, String> {
    move_item_to_folder_inner(raw_path, target_dir, None)
}

pub fn move_item_to_folder_with_progress(
    app: &AppHandle,
    raw_path: &str,
    target_dir: &str,
) -> Result<String, String> {
    move_item_to_folder_inner(raw_path, target_dir, Some(app))
}

fn move_item_to_folder_inner(
    raw_path: &str,
    target_dir: &str,
    app: Option<&AppHandle>,
) -> Result<String, String> {
    let src = PathBuf::from(raw_path);
    let dst_dir = PathBuf::from(target_dir);

    if !src.exists() {
        return Err(format!("源文件或文件夹不存在: {}", raw_path));
    }
    if !dst_dir.exists() || !dst_dir.is_dir() {
        return Err(format!("目标文件夹不存在: {}", target_dir));
    }

    // Already directly inside target_dir -> no-op
    if let Some(parent) = src.parent() {
        if parent
            .to_string_lossy()
            .eq_ignore_ascii_case(&dst_dir.to_string_lossy())
        {
            return Ok(src.to_string_lossy().to_string());
        }
    }

    let is_dir = src.is_dir();

    // Prevent moving a folder into itself or one of its subdirectories
    if is_dir {
        let src_canon = fs::canonicalize(&src).unwrap_or_else(|_| src.clone());
        let dst_canon = fs::canonicalize(&dst_dir).unwrap_or_else(|_| dst_dir.clone());
        let src_lower = src_canon.to_string_lossy().to_lowercase();
        let dst_lower = dst_canon.to_string_lossy().to_lowercase();
        if dst_lower == src_lower
            || dst_lower.starts_with(&format!("{}{}", src_lower, std::path::MAIN_SEPARATOR))
        {
            return Err("不能将文件夹移动到自身或其子目录中".to_string());
        }
    }

    let file_name = src
        .file_name()
        .ok_or_else(|| "无法获取源文件名称".to_string())?;
    let display_name = file_name.to_string_lossy().to_string();
    let dest_path = unique_path_in_dir(&dst_dir, file_name);

    // Same-volume fast atomic rename; fallback to streaming cross-volume copy + remove with progress
    if fs::rename(&src, &dest_path).is_err() {
        let total_bytes = calc_total_size(&src);
        let mut copied_bytes = 0u64;
        let mut last_emit = Instant::now();
        emit_move_progress(app, &display_name, 0, total_bytes, false);

        let copy_res = if is_dir {
            copy_dir_recursive_with_progress(
                &src,
                &dest_path,
                &mut copied_bytes,
                total_bytes,
                &display_name,
                app,
                &mut last_emit,
            )
        } else {
            copy_file_with_progress(
                &src,
                &dest_path,
                &mut copied_bytes,
                total_bytes,
                &display_name,
                app,
                &mut last_emit,
            )
        };

        if let Err(err) = copy_res {
            emit_move_progress(app, &display_name, copied_bytes, total_bytes, true);
            return Err(err);
        }

        let remove_res = if is_dir {
            fs::remove_dir_all(&src).map_err(|e| format!("清理原文件夹失败: {}", e))
        } else {
            fs::remove_file(&src).map_err(|e| format!("清理原文件失败: {}", e))
        };

        emit_move_progress(app, &display_name, total_bytes, total_bytes, true);
        remove_res?;
    }

    let _ = set_path_hidden_attr(&dest_path, false);
    notify_shell_path_change(&src, is_dir, false);
    notify_shell_path_change(&dest_path, is_dir, true);

    Ok(dest_path.to_string_lossy().to_string())
}

pub fn move_item_to_desktop(
    app: &AppHandle,
    raw_path: &str,
    at_cursor: bool,
) -> Result<String, String> {
    #[cfg(windows)]
    let drop_pt = if at_cursor {
        get_cursor_screen_pos()
    } else {
        None
    };

    #[cfg(not(windows))]
    let _ = at_cursor;

    let user_desktop = dirs::desktop_dir().ok_or_else(|| "无法获取用户桌面路径".to_string())?;
    let moved = move_item_to_folder_inner(raw_path, &user_desktop.to_string_lossy(), Some(app))?;

    #[cfg(windows)]
    if let Some((x, y)) = drop_pt {
        position_desktop_icons_at_point(vec![PathBuf::from(&moved)], x, y);
    }

    Ok(moved)
}

pub fn move_item_to_vault(
    app: &AppHandle,
    raw_path: &str,
    fence_folder: Option<&str>,
) -> Result<String, String> {
    let vault = vault_root(app);
    let target = resolve_vault_target_dir(&vault, fence_folder);
    let src = PathBuf::from(raw_path);
    if let Some(parent) = src.parent() {
        if parent
            .to_string_lossy()
            .eq_ignore_ascii_case(&target.to_string_lossy())
        {
            return Ok(raw_path.to_string());
        }
    }
    let old_parent = src.parent().map(|p| p.to_path_buf());
    let moved = move_item_to_folder_inner(raw_path, &target.to_string_lossy(), Some(app))?;
    if let Some(parent) = old_parent {
        let vault_lower = vault.to_string_lossy().to_lowercase();
        let parent_lower = parent.to_string_lossy().to_lowercase();
        let is_slot_dir = parent
            .file_name()
            .map(|n| n.to_string_lossy().starts_with("slot-"))
            .unwrap_or(false);
        if is_slot_dir && parent_lower.starts_with(&vault_lower) && parent != vault {
            let _ = fs::remove_dir(&parent);
        }
    }
    Ok(moved)
}

/// Move an item between per-fence vault folders ONLY if it already resides inside `vault/`.
/// Non-vault items (e.g. Public Desktop shortcuts or locked desktop files) are returned unchanged.
pub fn move_vault_item_to_fence(
    app: &AppHandle,
    raw_path: &str,
    fence_folder: Option<&str>,
) -> Result<String, String> {
    let vault = vault_root(app);
    let vault_prefix = format!(
        "{}{}",
        vault
            .to_string_lossy()
            .trim_end_matches(&['\\', '/'][..])
            .to_lowercase(),
        std::path::MAIN_SEPARATOR
    );
    let src_lower = raw_path.to_lowercase();
    if !src_lower.starts_with(&vault_prefix) {
        return Ok(raw_path.to_string());
    }
    move_item_to_vault(app, raw_path, fence_folder)
}

#[cfg(windows)]
pub fn copy_paths_to_clipboard(paths: &[String], cut: bool) -> Result<(), String> {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HANDLE, POINT};
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
    };
    use windows::Win32::UI::Shell::DROPFILES;

    const CF_HDROP: u32 = 15;
    const DROPEFFECT_COPY: u32 = 1;
    const DROPEFFECT_MOVE: u32 = 2;

    let valid_paths: Vec<&String> = paths
        .iter()
        .filter(|p| Path::new(p.as_str()).exists())
        .collect();
    if valid_paths.is_empty() {
        return Err("没有可复制的有效文件".to_string());
    }

    let mut wide_list: Vec<u16> = Vec::new();
    for p in &valid_paths {
        wide_list.extend(p.encode_utf16());
        wide_list.push(0);
    }
    wide_list.push(0); // double-null terminator

    let drop_size = size_of::<DROPFILES>() + wide_list.len() * size_of::<u16>();

    unsafe {
        OpenClipboard(None).map_err(|e| format!("打开系统剪贴板失败: {}", e))?;
        let res = (|| -> Result<(), String> {
            EmptyClipboard().map_err(|e| format!("清空剪贴板失败: {}", e))?;

            let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, drop_size)
                .map_err(|e| format!("分配剪贴板内存失败: {}", e))?;
            let ptr = GlobalLock(hmem);
            if ptr.is_null() {
                return Err("锁定剪贴板内存失败".to_string());
            }

            let df = ptr as *mut DROPFILES;
            (*df).pFiles = size_of::<DROPFILES>() as u32;
            (*df).pt = POINT { x: 0, y: 0 };
            (*df).fNC = false.into();
            (*df).fWide = true.into();

            let data_ptr = (ptr as *mut u8).add(size_of::<DROPFILES>()) as *mut u16;
            std::ptr::copy_nonoverlapping(wide_list.as_ptr(), data_ptr, wide_list.len());
            let _ = GlobalUnlock(hmem);

            SetClipboardData(CF_HDROP, HANDLE(hmem.0))
                .map_err(|e| format!("写入剪贴板文件列表失败: {}", e))?;

            // Set Preferred DropEffect so Explorer / DeskBox knows Copy vs Cut
            let fmt_name: Vec<u16> = "Preferred DropEffect"
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            let fmt = RegisterClipboardFormatW(PCWSTR(fmt_name.as_ptr()));
            if fmt != 0 {
                if let Ok(heff) = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, size_of::<u32>()) {
                    let eptr = GlobalLock(heff) as *mut u32;
                    if !eptr.is_null() {
                        *eptr = if cut { DROPEFFECT_MOVE } else { DROPEFFECT_COPY };
                        let _ = GlobalUnlock(heff);
                        let _ = SetClipboardData(fmt, HANDLE(heff.0 as *mut c_void));
                    }
                }
            }

            Ok(())
        })();
        let _ = CloseClipboard();
        res
    }
}

#[cfg(not(windows))]
pub fn copy_paths_to_clipboard(_paths: &[String], _cut: bool) -> Result<(), String> {
    Err("当前平台暂不支持文件剪贴板复制".to_string())
}

enum ClipboardPayload {
    Files { sources: Vec<String>, is_cut: bool },
    PngBytes(Vec<u8>),
    Text(String),
    Empty,
}

fn local_timestamp_stamp() -> String {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct WinSystemTime {
            w_year: u16,
            w_month: u16,
            w_day_of_week: u16,
            w_day: u16,
            w_hour: u16,
            w_minute: u16,
            w_second: u16,
            w_milliseconds: u16,
        }
        extern "system" {
            fn GetLocalTime(lp_system_time: *mut WinSystemTime);
        }
        let mut st = WinSystemTime {
            w_year: 0,
            w_month: 0,
            w_day_of_week: 0,
            w_day: 0,
            w_hour: 0,
            w_minute: 0,
            w_second: 0,
            w_milliseconds: 0,
        };
        unsafe {
            GetLocalTime(&mut st);
        }
        format!(
            "{:04}{:02}{:02}_{:02}{:02}{:02}",
            st.w_year, st.w_month, st.w_day, st.w_hour, st.w_minute, st.w_second
        )
    }
    #[cfg(not(windows))]
    {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("{}", secs)
    }
}

fn extract_masked_channel(pixel: u32, mask: u32) -> u8 {
    if mask == 0 {
        return 0;
    }
    let shift = mask.trailing_zeros();
    let max_val = mask >> shift;
    if max_val == 0 {
        return 0;
    }
    let val = (pixel & mask) >> shift;
    if max_val == 255 {
        val as u8
    } else {
        ((val as u64 * 255) / (max_val as u64)) as u8
    }
}

/// Convert a Windows CF_DIB / CF_DIBV5 byte slice (BITMAPINFOHEADER + pixel data) into PNG bytes.
fn dib_bytes_to_png(dib: &[u8]) -> Result<Vec<u8>, String> {
    if dib.len() < 40 {
        return Err("剪贴板位图数据长度不足".to_string());
    }
    let read_u16 = |off: usize| -> u16 { u16::from_le_bytes([dib[off], dib[off + 1]]) };
    let read_u32 = |off: usize| -> u32 {
        u32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]])
    };
    let read_i32 = |off: usize| -> i32 {
        i32::from_le_bytes([dib[off], dib[off + 1], dib[off + 2], dib[off + 3]])
    };

    let header_size = read_u32(0) as usize;
    if header_size < 40 || header_size > dib.len() {
        return Err("无效的位图头尺寸".to_string());
    }
    let width_i = read_i32(4);
    let height_i = read_i32(8);
    let bit_count = read_u16(14);
    let compression = read_u32(16);
    let clr_used = read_u32(32) as usize;

    if width_i <= 0 || height_i == 0 || width_i > 16384 || height_i.unsigned_abs() > 16384 {
        return Err("不支持的位图尺寸".to_string());
    }
    let width = width_i as usize;
    let height = height_i.unsigned_abs() as usize;
    let top_down = height_i < 0;

    if bit_count != 24 && bit_count != 32 {
        return Err(format!("暂不支持 {} 位剪贴板位图", bit_count));
    }
    // BI_RGB = 0, BI_BITFIELDS = 3
    if compression != 0 && compression != 3 {
        return Err(format!("暂不支持压缩格式为 {} 的剪贴板位图", compression));
    }

    let mut mask_r = 0x00FF_0000u32;
    let mut mask_g = 0x0000_FF00u32;
    let mut mask_b = 0x0000_00FFu32;
    let mut mask_a = 0xFF00_0000u32;
    let mut pixel_offset = header_size;

    if compression == 3 {
        if header_size == 40 {
            if dib.len() < 52 {
                return Err("位图掩码数据不完整".to_string());
            }
            mask_r = read_u32(40);
            mask_g = read_u32(44);
            mask_b = read_u32(48);
            mask_a = !(mask_r | mask_g | mask_b);
            pixel_offset += 12;
        } else if header_size >= 56 {
            mask_r = read_u32(40);
            mask_g = read_u32(44);
            mask_b = read_u32(48);
            mask_a = read_u32(52);
        }
    }
    pixel_offset = pixel_offset.saturating_add(clr_used.saturating_mul(4));

    let stride = ((width * (bit_count as usize) + 31) / 32) * 4;
    let needed = pixel_offset
        .checked_add(stride.checked_mul(height).ok_or("位图尺寸溢出")?)
        .ok_or("位图偏移溢出")?;
    if needed > dib.len() {
        return Err("剪贴板位图像素数据不完整".to_string());
    }

    let mut rgba = vec![0u8; width * height * 4];
    let mut any_nonzero_alpha = false;

    for dst_y in 0..height {
        let src_y = if top_down { dst_y } else { height - 1 - dst_y };
        let row = &dib[pixel_offset + src_y * stride..pixel_offset + (src_y + 1) * stride];
        let dst_row = &mut rgba[dst_y * width * 4..(dst_y + 1) * width * 4];
        if bit_count == 24 {
            for x in 0..width {
                let s = x * 3;
                let d = x * 4;
                dst_row[d] = row[s + 2];
                dst_row[d + 1] = row[s + 1];
                dst_row[d + 2] = row[s];
                dst_row[d + 3] = 255;
            }
            any_nonzero_alpha = true;
        } else if compression == 3 {
            for x in 0..width {
                let s = x * 4;
                let px = u32::from_le_bytes([row[s], row[s + 1], row[s + 2], row[s + 3]]);
                let d = x * 4;
                dst_row[d] = extract_masked_channel(px, mask_r);
                dst_row[d + 1] = extract_masked_channel(px, mask_g);
                dst_row[d + 2] = extract_masked_channel(px, mask_b);
                let a = if mask_a != 0 {
                    extract_masked_channel(px, mask_a)
                } else {
                    255
                };
                if a != 0 {
                    any_nonzero_alpha = true;
                }
                dst_row[d + 3] = a;
            }
        } else {
            for x in 0..width {
                let s = x * 4;
                let d = x * 4;
                dst_row[d] = row[s + 2];
                dst_row[d + 1] = row[s + 1];
                dst_row[d + 2] = row[s];
                let a = row[s + 3];
                if a != 0 {
                    any_nonzero_alpha = true;
                }
                dst_row[d + 3] = a;
            }
        }
    }

    if !any_nonzero_alpha {
        for px in rgba.chunks_exact_mut(4) {
            px[3] = 255;
        }
    }

    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width as u32, height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("PNG 编码头失败: {}", e))?;
        writer
            .write_image_data(&rgba)
            .map_err(|e| format!("PNG 编码像素失败: {}", e))?;
    }
    Ok(out)
}

#[cfg(windows)]
fn read_clipboard_payload() -> Result<ClipboardPayload, String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::HGLOBAL;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, GetClipboardData, OpenClipboard, RegisterClipboardFormatW,
    };
    use windows::Win32::System::Memory::{GlobalLock, GlobalSize, GlobalUnlock};
    use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

    const CF_DIB: u32 = 8;
    const CF_UNICODETEXT: u32 = 13;
    const CF_HDROP: u32 = 15;
    const CF_DIBV5: u32 = 17;
    const DROPEFFECT_MOVE: u32 = 2;

    unsafe {
        OpenClipboard(None).map_err(|e| format!("打开系统剪贴板失败: {}", e))?;
        let res = (|| -> Result<ClipboardPayload, String> {
            // 1. Files (CF_HDROP)
            if let Ok(hdata) = GetClipboardData(CF_HDROP) {
                let hdrop = HDROP(hdata.0);
                let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, None);
                let mut files = Vec::with_capacity(count as usize);
                for i in 0..count {
                    let len = DragQueryFileW(hdrop, i, None);
                    if len == 0 {
                        continue;
                    }
                    let mut buf = vec![0u16; (len + 1) as usize];
                    let copied = DragQueryFileW(hdrop, i, Some(&mut buf));
                    if copied > 0 {
                        files.push(String::from_utf16_lossy(&buf[..copied as usize]));
                    }
                }
                if !files.is_empty() {
                    let mut is_cut = false;
                    let fmt_name: Vec<u16> = "Preferred DropEffect"
                        .encode_utf16()
                        .chain(std::iter::once(0))
                        .collect();
                    let fmt = RegisterClipboardFormatW(PCWSTR(fmt_name.as_ptr()));
                    if fmt != 0 {
                        if let Ok(heff) = GetClipboardData(fmt) {
                            let ptr = GlobalLock(HGLOBAL(heff.0)) as *const u32;
                            if !ptr.is_null() {
                                is_cut = (*ptr & DROPEFFECT_MOVE) != 0;
                                let _ = GlobalUnlock(HGLOBAL(heff.0));
                            }
                        }
                    }
                    if is_cut {
                        let _ = EmptyClipboard();
                    }
                    return Ok(ClipboardPayload::Files {
                        sources: files,
                        is_cut,
                    });
                }
            }

            // 2. Registered "PNG" image format (used by Snipaste, Chrome, WeChat, etc.)
            let png_fmt_name: Vec<u16> = "PNG".encode_utf16().chain(std::iter::once(0)).collect();
            let png_fmt = RegisterClipboardFormatW(PCWSTR(png_fmt_name.as_ptr()));
            if png_fmt != 0 {
                if let Ok(hpng) = GetClipboardData(png_fmt) {
                    let hmem = HGLOBAL(hpng.0);
                    let size = GlobalSize(hmem);
                    if size > 8 {
                        let ptr = GlobalLock(hmem) as *const u8;
                        if !ptr.is_null() {
                            let bytes = std::slice::from_raw_parts(ptr, size).to_vec();
                            let _ = GlobalUnlock(hmem);
                            if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                                return Ok(ClipboardPayload::PngBytes(bytes));
                            }
                        }
                    }
                }
            }

            // 3. Standard DIB bitmap (CF_DIBV5 / CF_DIB)
            for fmt in [CF_DIBV5, CF_DIB] {
                if let Ok(hdib) = GetClipboardData(fmt) {
                    let hmem = HGLOBAL(hdib.0);
                    let size = GlobalSize(hmem);
                    if size >= 40 {
                        let ptr = GlobalLock(hmem) as *const u8;
                        if !ptr.is_null() {
                            let dib = std::slice::from_raw_parts(ptr, size).to_vec();
                            let _ = GlobalUnlock(hmem);
                            if let Ok(png_bytes) = dib_bytes_to_png(&dib) {
                                return Ok(ClipboardPayload::PngBytes(png_bytes));
                            }
                        }
                    }
                }
            }

            // 4. Plain Unicode text (CF_UNICODETEXT)
            if let Ok(htext) = GetClipboardData(CF_UNICODETEXT) {
                let hmem = HGLOBAL(htext.0);
                let size = GlobalSize(hmem);
                if size >= 2 {
                    let ptr = GlobalLock(hmem) as *const u16;
                    if !ptr.is_null() {
                        let max_units = size / 2;
                        let slice = std::slice::from_raw_parts(ptr, max_units);
                        let len = slice.iter().position(|&c| c == 0).unwrap_or(max_units);
                        let text = String::from_utf16_lossy(&slice[..len]);
                        let _ = GlobalUnlock(hmem);
                        if !text.trim().is_empty() {
                            return Ok(ClipboardPayload::Text(text));
                        }
                    }
                }
            }

            Ok(ClipboardPayload::Empty)
        })();
        let _ = CloseClipboard();
        res
    }
}

#[cfg(not(windows))]
fn read_clipboard_payload() -> Result<ClipboardPayload, String> {
    Ok(ClipboardPayload::Empty)
}

fn copy_item_to_folder_inner(
    raw_path: &str,
    target_dir: &str,
    app: Option<&AppHandle>,
) -> Result<String, String> {
    let src = PathBuf::from(raw_path);
    let dst_dir = PathBuf::from(target_dir);
    if !src.exists() {
        return Err(format!("源文件不存在: {}", raw_path));
    }
    if !dst_dir.exists() || !dst_dir.is_dir() {
        return Err(format!("目标文件夹不存在: {}", target_dir));
    }

    let is_dir = src.is_dir();
    if is_dir {
        let src_canon = fs::canonicalize(&src).unwrap_or_else(|_| src.clone());
        let dst_canon = fs::canonicalize(&dst_dir).unwrap_or_else(|_| dst_dir.clone());
        let src_lower = src_canon.to_string_lossy().to_lowercase();
        let dst_lower = dst_canon.to_string_lossy().to_lowercase();
        if dst_lower == src_lower
            || dst_lower.starts_with(&format!("{}{}", src_lower, std::path::MAIN_SEPARATOR))
        {
            return Err("不能将文件夹复制到自身或其子目录中".to_string());
        }
    }

    let file_name = src
        .file_name()
        .ok_or_else(|| "无法获取源文件名称".to_string())?;
    let display_name = file_name.to_string_lossy().to_string();
    let dest_path = unique_path_in_dir(&dst_dir, file_name);

    let total_bytes = calc_total_size(&src);
    let mut copied_bytes = 0u64;
    let mut last_emit = Instant::now();
    // Only show progress toast for copies >= 4MB or directories
    let show_toast = is_dir || total_bytes >= 4 * 1024 * 1024;
    let progress_app = if show_toast { app } else { None };
    if show_toast {
        emit_move_progress(progress_app, &display_name, 0, total_bytes, false);
    }

    let copy_res = if is_dir {
        copy_dir_recursive_with_progress(
            &src,
            &dest_path,
            &mut copied_bytes,
            total_bytes,
            &display_name,
            progress_app,
            &mut last_emit,
        )
    } else {
        copy_file_with_progress(
            &src,
            &dest_path,
            &mut copied_bytes,
            total_bytes,
            &display_name,
            progress_app,
            &mut last_emit,
        )
    };

    if show_toast {
        emit_move_progress(progress_app, &display_name, total_bytes, total_bytes, true);
    }
    copy_res?;

    let _ = set_path_hidden_attr(&dest_path, false);
    notify_shell_path_change(&dest_path, is_dir, true);
    Ok(dest_path.to_string_lossy().to_string())
}

pub fn paste_files_from_clipboard(
    app: &AppHandle,
    target_dir: Option<&str>,
    fence_folder: Option<&str>,
) -> Result<(Vec<String>, bool, Vec<String>), String> {
    let payload = read_clipboard_payload()?;

    let dest_folder = match target_dir {
        Some(dir) if !dir.trim().is_empty() => dir.to_string(),
        _ => resolve_vault_target_dir(&vault_root(app), fence_folder)
            .to_string_lossy()
            .to_string(),
    };

    match payload {
        ClipboardPayload::Files { sources, is_cut } => {
            let mut pasted_paths = Vec::new();
            let mut moved_sources = Vec::new();
            for src in sources {
                if is_cut {
                    if let Ok(dest) = move_item_to_folder_inner(&src, &dest_folder, Some(app)) {
                        pasted_paths.push(dest);
                        moved_sources.push(src);
                    }
                } else if let Ok(dest) = copy_item_to_folder_inner(&src, &dest_folder, Some(app)) {
                    pasted_paths.push(dest);
                }
            }
            Ok((pasted_paths, is_cut, moved_sources))
        }
        ClipboardPayload::PngBytes(png_bytes) => {
            let dir = PathBuf::from(&dest_folder);
            if !dir.exists() {
                fs::create_dir_all(&dir).map_err(|e| format!("创建目标目录失败: {}", e))?;
            }
            let file_name = format!("截图_{}.png", local_timestamp_stamp());
            let dest = unique_path_in_dir(&dir, std::ffi::OsStr::new(&file_name));
            fs::write(&dest, &png_bytes).map_err(|e| format!("保存剪贴板图片失败: {}", e))?;
            notify_shell_path_change(&dest, false, true);
            Ok((vec![dest.to_string_lossy().to_string()], false, Vec::new()))
        }
        ClipboardPayload::Text(text) => {
            let dir = PathBuf::from(&dest_folder);
            if !dir.exists() {
                fs::create_dir_all(&dir).map_err(|e| format!("创建目标目录失败: {}", e))?;
            }
            let file_name = format!("便签_{}.txt", local_timestamp_stamp());
            let dest = unique_path_in_dir(&dir, std::ffi::OsStr::new(&file_name));
            fs::write(&dest, text.as_bytes()).map_err(|e| format!("保存剪贴板文本失败: {}", e))?;
            notify_shell_path_change(&dest, false, true);
            Ok((vec![dest.to_string_lossy().to_string()], false, Vec::new()))
        }
        ClipboardPayload::Empty => Ok((Vec::new(), false, Vec::new())),
    }
}

fn create_new_entry_in_dir(dir: &Path, is_dir: bool, base_name: &str) -> Result<String, String> {
    if !dir.exists() {
        fs::create_dir_all(dir).map_err(|e| format!("创建目标目录失败: {}", e))?;
    }
    let trimmed = base_name.trim();
    if trimmed.is_empty() {
        return Err("默认名称不能为空".to_string());
    }
    let dest = unique_path_in_dir(dir, std::ffi::OsStr::new(trimmed));
    if is_dir {
        fs::create_dir(&dest).map_err(|e| format!("新建文件夹失败: {}", e))?;
    } else {
        fs::write(&dest, b"").map_err(|e| format!("新建文件失败: {}", e))?;
    }
    notify_shell_path_change(&dest, is_dir, true);
    Ok(dest.to_string_lossy().to_string())
}

pub fn create_new_entry(
    app: &AppHandle,
    target_dir: Option<&str>,
    is_dir: bool,
    base_name: &str,
    fence_folder: Option<&str>,
) -> Result<String, String> {
    let dir = match target_dir {
        Some(d) if !d.trim().is_empty() => PathBuf::from(d),
        _ => resolve_vault_target_dir(&vault_root(app), fence_folder),
    };
    create_new_entry_in_dir(&dir, is_dir, base_name)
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
        let count = restore_all_vault_files_with_dirs(&desktop, &vault, &[]).unwrap();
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

    #[test]
    fn test_move_item_to_folder_and_guards() {
        let base = std::env::temp_dir().join(format!(
            "desktop_fences_move_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let src_dir = base.join("src");
        let dst_dir = base.join("mapped");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        // 1. Move file cleanly
        let f1 = src_dir.join("photo.jpg");
        fs::write(&f1, b"img1").unwrap();
        let moved1 =
            move_item_to_folder(&f1.to_string_lossy(), &dst_dir.to_string_lossy()).unwrap();
        assert_eq!(PathBuf::from(&moved1), dst_dir.join("photo.jpg"));
        assert!(!f1.exists());
        assert!(dst_dir.join("photo.jpg").exists());

        // 2. Duplicate file name auto-numbered instead of overwriting
        let f2 = src_dir.join("photo.jpg");
        fs::write(&f2, b"img2").unwrap();
        let moved2 =
            move_item_to_folder(&f2.to_string_lossy(), &dst_dir.to_string_lossy()).unwrap();
        assert_eq!(PathBuf::from(&moved2), dst_dir.join("photo (1).jpg"));
        assert_eq!(fs::read(dst_dir.join("photo.jpg")).unwrap(), b"img1");
        assert_eq!(fs::read(dst_dir.join("photo (1).jpg")).unwrap(), b"img2");

        // 3. Guard against moving a folder into itself or its child
        let nested = dst_dir.join("sub");
        fs::create_dir_all(&nested).unwrap();
        assert!(move_item_to_folder(&dst_dir.to_string_lossy(), &nested.to_string_lossy()).is_err());

        // 4. Create new folder & file with automatic deduplication
        let nf1 = create_new_entry_in_dir(&dst_dir, true, "新建文件夹").unwrap();
        let nf2 = create_new_entry_in_dir(&dst_dir, true, "新建文件夹").unwrap();
        assert_eq!(PathBuf::from(&nf1), dst_dir.join("新建文件夹"));
        assert_eq!(PathBuf::from(&nf2), dst_dir.join("新建文件夹 (1)"));

        let f_new1 = create_new_entry_in_dir(&dst_dir, false, "新建文本文档.txt").unwrap();
        let f_new2 = create_new_entry_in_dir(&dst_dir, false, "新建文本文档.txt").unwrap();
        assert_eq!(PathBuf::from(&f_new1), dst_dir.join("新建文本文档.txt"));
        assert_eq!(PathBuf::from(&f_new2), dst_dir.join("新建文本文档 (1).txt"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_per_fence_vault_folders_sync_rename_and_restore() {
        let base = std::env::temp_dir().join(format!(
            "desktop_fences_per_fence_vault_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let desktop = base.join("desktop");
        let vault = base.join("vault");
        fs::create_dir_all(&desktop).unwrap();
        fs::create_dir_all(&vault).unwrap();

        // Legacy flat file in vault root + legacy slot file
        let legacy_file = vault.join("notes.txt");
        fs::write(&legacy_file, b"hello").unwrap();
        let legacy_slot = vault.join("slot-123");
        fs::create_dir_all(&legacy_slot).unwrap();
        let legacy_slot_file = legacy_slot.join("dup.txt");
        fs::write(&legacy_slot_file, b"world").unwrap();

        let mut cfg = crate::rules::AppConfig::default();
        cfg.fences = vec![
            crate::rules::Fence {
                id: "fence-1".to_string(),
                x: 0.0,
                y: 0.0,
                width: 300.0,
                height: 240.0,
                collapsed: false,
                color: String::new(),
                tabs: vec![
                    crate::rules::FenceTab {
                        id: "tab-1".to_string(),
                        title: "文件".to_string(),
                        mapped_path: None,
                        item_paths: vec![legacy_file.to_string_lossy().to_string()],
                        vault_folder: None,
                    },
                    crate::rules::FenceTab {
                        id: "tab-1b".to_string(),
                        title: "不常用文件".to_string(),
                        mapped_path: None,
                        item_paths: vec![legacy_slot_file.to_string_lossy().to_string()],
                        vault_folder: None,
                    },
                ],
                active_tab_id: "tab-1".to_string(),
                view_mode: "grid".to_string(),
                locked: false,
                icon_size: None,
                theme: None,
                sort_by: None,
                sort_order: None,
                sort_dirs_first: None,
                auto_sort: false,
                hidden: false,
                vault_folder: None,
            },
            crate::rules::Fence {
                id: "fence-2".to_string(),
                x: 320.0,
                y: 0.0,
                width: 300.0,
                height: 240.0,
                collapsed: false,
                color: String::new(),
                tabs: vec![crate::rules::FenceTab {
                    id: "tab-2".to_string(),
                    title: "文件".to_string(),
                    mapped_path: None,
                    item_paths: vec![],
                    vault_folder: None,
                }],
                active_tab_id: "tab-2".to_string(),
                view_mode: "grid".to_string(),
                locked: false,
                icon_size: None,
                theme: None,
                sort_by: None,
                sort_order: None,
                sort_dirs_first: None,
                auto_sort: false,
                hidden: false,
                vault_folder: None,
            },
        ];

        // 1. Sync creates distinct folders per tab ("文件", "不常用文件", "文件 (2)") and migrates legacy items
        let changed = sync_fences_vault_dirs_with_root(&mut cfg, &vault);
        assert!(changed);
        assert_eq!(cfg.fences[0].tabs[0].vault_folder.as_deref(), Some("文件"));
        assert_eq!(
            cfg.fences[0].tabs[1].vault_folder.as_deref(),
            Some("不常用文件")
        );
        assert_eq!(
            cfg.fences[1].tabs[0].vault_folder.as_deref(),
            Some("文件 (2)")
        );
        assert!(vault.join("文件").join("notes.txt").exists());
        assert!(vault.join("不常用文件").join("dup.txt").exists());
        assert!(!legacy_slot.exists(), "Empty legacy slot-* dir should be removed");

        // 2. Rename tab folder cleanly
        let renamed = rename_fence_vault_dir_with_root(
            &vault,
            "文件",
            "工作/资料*",
            &["不常用文件".to_string(), "文件 (2)".to_string()],
        )
        .unwrap();
        assert_eq!(renamed.0, "工作_资料_");
        assert!(vault.join("工作_资料_").join("notes.txt").exists());

        // 3. Restoring a single file does NOT delete the tab's own vault folder
        let notes_in_fence = vault.join("工作_资料_").join("notes.txt");
        let restored =
            restore_to_desktop_with_dirs(&notes_in_fence.to_string_lossy(), &desktop, &vault)
                .unwrap();
        assert!(Path::new(&restored).exists());
        assert!(vault.join("工作_资料_").exists());

        // 4. restore_all_vault_files_with_dirs unpacks known tab folders without moving the container folders
        let count = restore_all_vault_files_with_dirs(
            &desktop,
            &vault,
            &[
                "工作_资料_".to_string(),
                "不常用文件".to_string(),
                "文件 (2)".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(count, 1);
        assert!(desktop.join("dup.txt").exists());
        assert!(!desktop.join("不常用文件").exists());
        assert!(vault.join("不常用文件").exists());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_dib_bytes_to_png_24bit_and_32bit() {
        // 2x1 32-bit BGRA bottom-up DIB with zeroed alpha (typical Win32 GDI screenshot)
        let mut dib = vec![0u8; 40 + 8];
        dib[0..4].copy_from_slice(&40u32.to_le_bytes()); // biSize
        dib[4..8].copy_from_slice(&2i32.to_le_bytes()); // biWidth
        dib[8..12].copy_from_slice(&1i32.to_le_bytes()); // biHeight
        dib[12..14].copy_from_slice(&1u16.to_le_bytes()); // biPlanes
        dib[14..16].copy_from_slice(&32u16.to_le_bytes()); // biBitCount
        // Pixel 0: pure red in BGRA (0, 0, 255, 0)
        dib[40..44].copy_from_slice(&[0, 0, 255, 0]);
        // Pixel 1: pure blue in BGRA (255, 0, 0, 0)
        dib[44..48].copy_from_slice(&[255, 0, 0, 0]);

        let png_bytes = dib_bytes_to_png(&dib).unwrap();
        assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

        // Decode PNG back and verify alpha was fixed to 255 and RGB order is correct
        let decoder = png::Decoder::new(&png_bytes[..]);
        let mut reader = decoder.read_info().unwrap();
        let mut buf = vec![0u8; reader.output_buffer_size()];
        let info = reader.next_frame(&mut buf).unwrap();
        assert_eq!(info.width, 2);
        assert_eq!(info.height, 1);
        assert_eq!(&buf[0..4], &[255, 0, 0, 255]);
        assert_eq!(&buf[4..8], &[0, 0, 255, 255]);
    }
}
