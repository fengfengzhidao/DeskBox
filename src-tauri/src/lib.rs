mod desktop_layer;
mod diagnostics;
mod file_search;
mod fs_ops;
mod global_hotkey;
mod native_drag;
mod pinyin;
mod preview;
mod rules;
mod shell_menu;
mod updater;

use desktop_layer::{HitRect, HitTestState, OverlayBounds};
use file_search::{SearchEngineState, SearchIndexStatus, SearchResponse};
use fs_ops::{DesktopItem, FsWatcherState};
use global_hotkey::GlobalHotkeyState;
use native_drag::NativeDragResult;
use preview::FilePreviewData;
use rules::AppConfig;
use std::collections::HashSet;
use std::path::PathBuf;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use updater::UpdateInfo;

#[tauri::command]
async fn get_desktop_items(app: AppHandle) -> Result<Vec<DesktopItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = rules::load_config(&app);
        fs_ops::list_desktop_items(cfg.show_shortcut_arrow, cfg.show_media_thumbnails)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_items_by_paths(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<Vec<DesktopItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = rules::load_config(&app);
        fs_ops::list_items_by_paths(&paths, cfg.show_shortcut_arrow, cfg.show_media_thumbnails)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn get_mapped_folder_items(
    app: AppHandle,
    folder_path: String,
) -> Result<Vec<DesktopItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = rules::load_config(&app);
        let path = PathBuf::from(&folder_path);
        fs_ops::watch_extra_dir(&app.state::<FsWatcherState>(), &path);
        fs_ops::list_directory_items(
            &path,
            "mapped",
            cfg.show_shortcut_arrow,
            cfg.show_media_thumbnails,
        )
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn read_file_preview(path: String) -> Result<FilePreviewData, String> {
    tauri::async_runtime::spawn_blocking(move || preview::read_file_preview(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn focus_fence_in_overlay(app: AppHandle, fence_id: String, tab_id: Option<String>) {
    #[derive(serde::Serialize, Clone)]
    struct FocusFencePayload {
        fence_id: String,
        tab_id: Option<String>,
    }
    let _ = app.emit("focus-fence", FocusFencePayload { fence_id, tab_id });
}

#[tauri::command]
fn open_item(path: String) -> Result<(), String> {
    fs_ops::open_shell_item(&path)
}

#[tauri::command]
fn stash_desktop_file(
    app: AppHandle,
    path: String,
    fence_folder: Option<String>,
) -> Result<String, String> {
    fs_ops::stash_desktop_file(&app, &path, fence_folder.as_deref())
}

#[tauri::command]
async fn restore_to_desktop(
    app: AppHandle,
    path: String,
    at_cursor: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_ops::restore_to_desktop(&app, &path, at_cursor.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn get_cursor_screen_pos() -> Option<(i32, i32)> {
    fs_ops::get_cursor_screen_pos()
}

#[tauri::command]
fn position_desktop_icons(paths: Vec<String>, x: i32, y: i32) {
    fs_ops::position_desktop_icons(&paths, x, y);
}

#[tauri::command]
async fn start_native_file_drag(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<NativeDragResult, String> {
    tauri::async_runtime::spawn_blocking(move || native_drag::start_native_file_drag(&app, paths))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn delete_file_to_recycle_bin(path: String) -> Result<(), String> {
    fs_ops::delete_to_recycle_bin(&path)
}

#[tauri::command]
async fn move_item_to_folder(
    app: AppHandle,
    path: String,
    target_dir: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_ops::move_item_to_folder_with_progress(&app, &path, &target_dir)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn move_item_to_desktop(
    app: AppHandle,
    path: String,
    at_cursor: Option<bool>,
) -> Result<String, String> {
    let at_cursor = at_cursor.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        fs_ops::move_item_to_desktop(&app, &path, at_cursor)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn move_item_to_vault(
    app: AppHandle,
    path: String,
    fence_folder: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_ops::move_item_to_vault(&app, &path, fence_folder.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn move_vault_item_to_fence(
    app: AppHandle,
    path: String,
    fence_folder: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_ops::move_vault_item_to_fence(&app, &path, fence_folder.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn copy_paths_to_clipboard(paths: Vec<String>, cut: Option<bool>) -> Result<(), String> {
    fs_ops::copy_paths_to_clipboard(&paths, cut.unwrap_or(false))
}

#[tauri::command]
async fn paste_files_from_clipboard(
    app: AppHandle,
    target_dir: Option<String>,
    fence_folder: Option<String>,
) -> Result<(Vec<String>, bool, Vec<String>, Vec<String>), String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_ops::paste_files_from_clipboard(&app, target_dir.as_deref(), fence_folder.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn create_new_entry(
    app: AppHandle,
    target_dir: Option<String>,
    is_dir: bool,
    base_name: String,
    fence_folder: Option<String>,
) -> Result<String, String> {
    fs_ops::create_new_entry(
        &app,
        target_dir.as_deref(),
        is_dir,
        &base_name,
        fence_folder.as_deref(),
    )
}

#[tauri::command]
fn rename_item(path: String, new_name: String) -> Result<String, String> {
    fs_ops::rename_item(&path, &new_name)
}

#[tauri::command]
fn open_vault_dir(app: AppHandle) -> Result<String, String> {
    let vault = fs_ops::vault_root(&app);
    let vault_str = vault.to_string_lossy().to_string();
    fs_ops::open_shell_item(&vault_str)?;
    Ok(vault_str)
}

#[tauri::command]
fn ensure_fence_vault_dir(
    app: AppHandle,
    fence_id: String,
    fence_title: String,
    existing_folder: Option<String>,
) -> Result<String, String> {
    fs_ops::ensure_fence_vault_dir(&app, &fence_id, &fence_title, existing_folder.as_deref())
}

#[tauri::command]
fn rename_fence_vault_dir(
    app: AppHandle,
    fence_id: String,
    old_folder: String,
    new_title: String,
) -> Option<(String, String, String)> {
    fs_ops::rename_fence_vault_dir(&app, &fence_id, &old_folder, &new_title)
}

#[tauri::command]
fn remove_empty_fence_vault_dir(app: AppHandle, folder_name: String) {
    fs_ops::remove_empty_fence_vault_dir(&app, &folder_name);
}

#[tauri::command]
async fn sync_fence_vault_dirs(app: AppHandle, startup: bool) -> Result<rules::AppConfig, String> {
    tauri::async_runtime::spawn_blocking(move || fs_ops::sync_fence_vault_dirs(&app, startup))
        .await
        .map_err(|err| err.to_string())?
}

#[tauri::command]
fn reveal_in_explorer(path: String) -> Result<(), String> {
    fs_ops::reveal_in_explorer(&path)
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

#[tauri::command]
async fn show_native_context_menu(
    app: AppHandle,
    path: String,
    allow_eject: bool,
    window_label: Option<String>,
) -> Result<String, String> {
    let label = window_label.unwrap_or_else(|| "main".to_string());
    #[cfg(windows)]
    let owner_hwnd: isize = app
        .get_webview_window(&label)
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
        .unwrap_or(0);
    #[cfg(not(windows))]
    let owner_hwnd: isize = {
        let _ = (&app, &label);
        0
    };

    tauri::async_runtime::spawn_blocking(move || {
        shell_menu::show_native_context_menu(&path, allow_eject, owner_hwnd)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_auto_start(enabled: bool) -> Result<(), String> {
    fs_ops::set_windows_auto_start(enabled)
}

#[tauri::command]
fn load_app_config(app: AppHandle) -> AppConfig {
    rules::load_config(&app)
}

fn apply_settings_window_theme(app: &AppHandle, theme_mode: &str) {
    let theme = match theme_mode {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.set_theme(theme);
    }
    if let Some(win) = app.get_webview_window("search") {
        let _ = win.set_theme(theme);
    }
}

#[tauri::command]
fn save_app_config(
    app: AppHandle,
    config: AppConfig,
    hit_state: State<HitTestState>,
    search_state: State<SearchEngineState>,
) -> Result<AppConfig, String> {
    let previous = rules::load_config(&app);
    let config = rules::update_config(&app, |current| {
        if config.revision != current.revision {
            return Err("STALE_CONFIG".into());
        }
        if config.schema_version != 2 {
            return Err("配置版本不兼容".into());
        }
        *current = config;
        Ok(true)
    })?;
    if previous.always_on_bottom != config.always_on_bottom {
        desktop_layer::set_overlay_always_on_bottom(&app, &hit_state, config.always_on_bottom);
    }
    desktop_layer::set_double_click_hide_enabled(config.double_click_hide_desktop);
    if previous.theme_mode != config.theme_mode {
        apply_settings_window_theme(&app, &config.theme_mode);
    }
    if previous.search_index_roots != config.search_index_roots {
        search_state.sync_roots_with_config(&app, &config.search_index_roots);
    }
    Ok(config)
}

#[tauri::command]
async fn search_files(
    app: AppHandle,
    query: String,
    filter_kind: Option<String>,
    limit: Option<usize>,
    search_state: State<'_, SearchEngineState>,
) -> Result<SearchResponse, String> {
    let cfg = rules::load_config(&app);
    let enabled_ids: HashSet<String> = cfg
        .search_index_roots
        .iter()
        .filter(|r| r.enabled)
        .map(|r| r.id.clone())
        .collect();
    let engine = search_state.inner().clone();
    let kind = filter_kind.unwrap_or_else(|| "all".to_string());
    let max_items = limit.unwrap_or(80);
    let fences = cfg.fences;
    tauri::async_runtime::spawn_blocking(move || {
        engine.search(&query, &enabled_ids, &kind, max_items, &fences)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_search_index_status(search_state: State<SearchEngineState>) -> SearchIndexStatus {
    search_state.get_status()
}

#[tauri::command]
fn rebuild_search_index(
    app: AppHandle,
    root_id: Option<String>,
    search_state: State<SearchEngineState>,
) {
    let cfg = rules::load_config(&app);
    if let Some(id) = root_id {
        if let Some(root) = cfg.search_index_roots.into_iter().find(|r| r.id == id) {
            search_state.rebuild_root_async(app, root);
        }
    } else {
        search_state.rebuild_all_async(app, cfg.search_index_roots);
    }
}

#[tauri::command]
fn update_search_hotkey(
    enabled: bool,
    shortcut: String,
    hotkey_state: State<GlobalHotkeyState>,
) -> Result<(), String> {
    global_hotkey::update_global_hotkey(&hotkey_state, enabled, shortcut)
}

#[tauri::command]
fn open_search_window(app: AppHandle) {
    global_hotkey::show_search_window(&app);
}

#[tauri::command]
fn hide_search_window(app: AppHandle) {
    global_hotkey::hide_search_window(&app);
}

#[tauri::command]
fn start_search_window_drag(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("search") {
        win.start_dragging().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn set_search_always_on_top(app: AppHandle, always_on_top: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("search") {
        win.set_always_on_top(always_on_top)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_settings_tab(app: AppHandle, tab: String) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = app.emit("settings-navigate", tab);
    }
}

#[tauri::command]
fn get_quick_index_presets() -> Vec<(String, String)> {
    let mut list = Vec::new();
    if let Some(p) = dirs::desktop_dir() {
        list.push(("桌面".to_string(), p.to_string_lossy().to_string()));
    }
    if let Some(p) = dirs::document_dir() {
        list.push(("文档".to_string(), p.to_string_lossy().to_string()));
    }
    if let Some(p) = dirs::download_dir() {
        list.push(("下载".to_string(), p.to_string_lossy().to_string()));
    }
    #[cfg(windows)]
    {
        for letter in ['C', 'D', 'E', 'F', 'G'] {
            let drive = format!("{}:\\", letter);
            if std::path::Path::new(&drive).exists() {
                list.push((format!("本地磁盘 ({}:)", letter), drive));
            }
        }
    }
    list
}

#[tauri::command]
fn trigger_one_click_organize(app: AppHandle) {
    let _ = app.emit("trigger-organize", ());
}

#[tauri::command]
fn notify_organize_result(app: AppHandle, count: usize) {
    let _ = app.emit("organize-completed", count);
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
struct QuickLookItemPayload {
    path: String,
    name: String,
}

#[derive(serde::Serialize, Clone)]
struct QuickLookOpenPayload {
    items: Vec<QuickLookItemPayload>,
    index: usize,
    theme: String,
}

#[derive(Default)]
struct QuickLookState(std::sync::Mutex<Option<QuickLookOpenPayload>>);

#[tauri::command]
fn get_quicklook_payload(state: State<QuickLookState>) -> Option<QuickLookOpenPayload> {
    state.0.lock().ok().and_then(|g| g.clone())
}

#[tauri::command]
fn open_quicklook_window(
    app: AppHandle,
    items: Vec<QuickLookItemPayload>,
    index: usize,
    theme: String,
    state: State<QuickLookState>,
) -> Result<(), String> {
    let payload = QuickLookOpenPayload {
        items,
        index,
        theme,
    };
    if let Ok(mut guard) = state.0.lock() {
        *guard = Some(payload.clone());
    }

    let Some(win) = app.get_webview_window("quicklook") else {
        return Err("未找到快速预览窗口".to_string());
    };

    let _ = app.emit_to("quicklook", "quicklook-open", payload);

    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(win) = app_clone.get_webview_window("quicklook") else {
            return;
        };
        let cursor = fs_ops::get_cursor_screen_pos();
        if let Ok(monitors) = win.available_monitors() {
            let target_mon = cursor
                .and_then(|(cx, cy)| {
                    monitors.iter().find(|m| {
                        let pos = m.position();
                        let size = m.size();
                        cx >= pos.x
                            && cx < pos.x + size.width as i32
                            && cy >= pos.y
                            && cy < pos.y + size.height as i32
                    })
                })
                .or_else(|| monitors.first());
            if let Some(mon) = target_mon {
                let mpos = mon.position();
                let msize = mon.size();
                let wsize = win
                    .outer_size()
                    .unwrap_or(tauri::PhysicalSize::new(940, 680));
                let x = mpos.x + ((msize.width as i32 - wsize.width as i32) / 2);
                let y = mpos.y + ((msize.height as i32 - wsize.height as i32) / 2);
                let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
            }
        }
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    });
    let _ = win;
    Ok(())
}

#[tauri::command]
fn close_quicklook_window(app: AppHandle, state: State<QuickLookState>) {
    if let Ok(mut guard) = state.0.lock() {
        *guard = None;
    }
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window("quicklook") {
            let _ = win.hide();
        }
    });
}

#[tauri::command]
fn open_settings_window(app: AppHandle) {
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn update_hit_rects(rects: Vec<HitRect>, state: State<HitTestState>) {
    if let Ok(mut guard) = state.rects.lock() {
        *guard = rects;
    }
}

#[tauri::command]
fn set_modal_open(app: AppHandle, open: bool, elevate: Option<bool>, state: State<HitTestState>) {
    if let Ok(mut guard) = state.modal_open.lock() {
        *guard = open;
    }
    if let Some(should_elevate) = elevate {
        desktop_layer::set_overlay_elevated(&app, &state, should_elevate);
    }
    if open
        && !state
            .native_drag_active
            .load(std::sync::atomic::Ordering::Acquire)
    {
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_ignore_cursor_events(false);
        }
    }
}

#[tauri::command]
fn set_click_through_enabled(enabled: bool, state: State<HitTestState>) {
    if let Ok(mut guard) = state.click_through_enabled.lock() {
        *guard = enabled;
    }
}

#[tauri::command]
fn toggle_native_icons(visible: bool) -> Result<(), String> {
    desktop_layer::set_native_icons_visible(visible)
}

#[tauri::command]
fn get_overlay_bounds(app: AppHandle) -> OverlayBounds {
    desktop_layer::get_overlay_bounds(&app)
}

fn active_proxy_url(app: &AppHandle) -> Option<String> {
    let cfg = rules::load_config(app);
    if cfg.proxy_enabled {
        let trimmed = cfg.proxy_url.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    None
}

#[tauri::command]
async fn check_for_updates(app: AppHandle) -> Result<UpdateInfo, String> {
    let proxy = active_proxy_url(&app);
    tauri::async_runtime::spawn_blocking(move || updater::check_for_updates(proxy.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn test_network_proxy(proxy_enabled: bool, proxy_url: String) -> Result<String, String> {
    let proxy = if proxy_enabled {
        let trimmed = proxy_url.trim().to_string();
        if trimmed.is_empty() {
            return Err("请输入代理地址后再测试".to_string());
        }
        Some(trimmed)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || updater::test_github_connection(proxy.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn download_and_install_update(
    app: AppHandle,
    download_url: String,
    asset_name: String,
) -> Result<(), String> {
    let proxy = active_proxy_url(&app);
    tauri::async_runtime::spawn_blocking(move || {
        updater::download_and_install_update(&app, &download_url, &asset_name, proxy.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(win) = app.get_webview_window("settings") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        // WebViews may issue commands while Tauri is still creating other windows.
        // Plugins are initialized before any configured window is constructed.
        .plugin(
            tauri::plugin::Builder::<tauri::Wry, ()>::new("config-store")
                .setup(|app, _| {
                    use tauri_plugin_dialog::DialogExt;
                    if fs_ops::isolated_dev()
                        && app.config().identifier != "com.fengfengzhidao.deskbox.dev"
                    {
                        return Err("开发版必须使用隔离的应用标识".into());
                    }
                    match rules::initialize(app) {
                        Ok(true) => {
                            app.dialog()
                                .message(
                                    "配置损坏或丢失，已从备份恢复。损坏的原件保留在配置目录中。",
                                )
                                .show(|_| {});
                        }
                        Ok(false) => {}
                        Err(error) => {
                            app.dialog()
                                .message(format!("无法打开配置，已停止启动。{}", error))
                                .blocking_show();
                            return Err(error.into());
                        }
                    }
                    Ok(())
                })
                .build(),
        )
        .manage(HitTestState::default())
        .manage(FsWatcherState::default())
        .manage(SearchEngineState::default())
        .manage(GlobalHotkeyState::default())
        .manage(QuickLookState::default())
        .setup(|app| {
            let app_handle = app.handle().clone();
            diagnostics::init(&app_handle);
            if fs_ops::isolated_dev() {
                if let Some(win) = app.get_webview_window("settings") {
                    let _ = win.set_title("DeskBox 开发版 · 模拟桌面");
                }
            }
            let config = rules::load_config(&app_handle);
            apply_settings_window_theme(&app_handle, &config.theme_mode);

            // Collect mapped folder paths across all fence tabs
            let mapped_dirs: Vec<PathBuf> = config
                .fences
                .iter()
                .flat_map(|f| f.tabs.iter())
                .filter_map(|t| t.mapped_path.as_ref().map(PathBuf::from))
                .collect();

            let hit_state = app.state::<HitTestState>();
            *hit_state.click_through_enabled.lock().unwrap() = true;
            desktop_layer::init_desktop_layer(
                &app_handle,
                &hit_state,
                config.always_on_bottom,
                config.double_click_hide_desktop,
            );

            let fs_state = app.state::<FsWatcherState>();
            fs_ops::init_fs_watcher(app_handle.clone(), &fs_state, mapped_dirs);

            let search_state = app.state::<SearchEngineState>();
            search_state.load_cache_and_sync(app_handle.clone(), config.search_index_roots.clone());

            let hotkey_state = app.state::<GlobalHotkeyState>();
            global_hotkey::init_global_hotkey(
                app_handle.clone(),
                &hotkey_state,
                config.search_enabled,
                config.search_hotkey.clone(),
            );

            if config.hide_native_icons {
                let _ = desktop_layer::set_native_icons_visible(false);
            }

            // Setup System Tray Icon
            let open_search_item =
                MenuItem::with_id(app, "open_search", "全局搜索 / 启动器", true, None::<&str>)?;
            let open_scenes_item =
                MenuItem::with_id(app, "open_scenes", "布局快照与场景", true, None::<&str>)?;
            let open_main_item =
                MenuItem::with_id(app, "open_settings", "打开控制中心", true, None::<&str>)?;
            let show_overlay_item =
                MenuItem::with_id(app, "show_overlay", "刷新桌面分区", true, None::<&str>)?;
            let rebuild_overlay_item =
                MenuItem::with_id(app, "rebuild_overlay", "重建桌面覆盖层", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出程序", true, None::<&str>)?;
            let menu = Menu::with_items(
                app,
                &[
                    &open_search_item,
                    &open_scenes_item,
                    &open_main_item,
                    &show_overlay_item,
                    &rebuild_overlay_item,
                    &quit_item,
                ],
            )?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("桌面分区整理 - 点击打开控制中心")
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(win) = app.get_webview_window("settings") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open_search" => {
                        global_hotkey::show_search_window(app);
                    }
                    "open_scenes" => {
                        if let Some(win) = app.get_webview_window("settings") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                            let _ = app.emit("settings-navigate", "scenes");
                        }
                    }
                    "open_settings" => {
                        if let Some(win) = app.get_webview_window("settings") {
                            let _ = win.unminimize();
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "show_overlay" => {
                        let bottom = app
                            .state::<HitTestState>()
                            .always_on_bottom
                            .lock()
                            .map(|g| *g)
                            .unwrap_or(true);
                        desktop_layer::restore_overlay(app, bottom);
                    }
                    "rebuild_overlay" => {
                        desktop_layer::rebuild_overlay_window(
                            app.clone(),
                            "manual tray rebuild".to_string(),
                            true,
                        );
                    }
                    "quit" => {
                        let _ = desktop_layer::set_native_icons_visible(true);
                        app.exit(0);
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let tray = tray_builder.build(app)?;
            app.manage(tray);

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                if window.label() == "settings"
                    || window.label() == "search"
                    || window.label() == "quicklook"
                {
                    // Hide auxiliary windows instead of exiting the desktop overlay
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            WindowEvent::Destroyed => {
                if window.label() == "main" {
                    let hit_state = window.app_handle().state::<HitTestState>();
                    if !desktop_layer::is_rebuilding_overlay(&hit_state) {
                        let _ = desktop_layer::set_native_icons_visible(true);
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_items,
            get_items_by_paths,
            get_mapped_folder_items,
            read_file_preview,
            focus_fence_in_overlay,
            open_item,
            stash_desktop_file,
            restore_to_desktop,
            get_cursor_screen_pos,
            position_desktop_icons,
            start_native_file_drag,
            fs_ops::recovery::restore_group,
            delete_file_to_recycle_bin,
            move_item_to_folder,
            move_item_to_desktop,
            move_item_to_vault,
            move_vault_item_to_fence,
            copy_paths_to_clipboard,
            paste_files_from_clipboard,
            create_new_entry,
            rename_item,
            open_vault_dir,
            ensure_fence_vault_dir,
            fs_ops::directory::directory_action,
            rename_fence_vault_dir,
            remove_empty_fence_vault_dir,
            sync_fence_vault_dirs,
            reveal_in_explorer,
            path_exists,
            show_native_context_menu,
            set_auto_start,
            load_app_config,
            save_app_config,
            trigger_one_click_organize,
            notify_organize_result,
            open_settings_window,
            open_quicklook_window,
            close_quicklook_window,
            get_quicklook_payload,
            update_hit_rects,
            set_modal_open,
            set_click_through_enabled,
            toggle_native_icons,
            get_overlay_bounds,
            check_for_updates,
            test_network_proxy,
            download_and_install_update,
            search_files,
            get_search_index_status,
            rebuild_search_index,
            update_search_hotkey,
            open_search_window,
            hide_search_window,
            start_search_window_drag,
            set_search_always_on_top,
            open_settings_tab,
            get_quick_index_presets,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
