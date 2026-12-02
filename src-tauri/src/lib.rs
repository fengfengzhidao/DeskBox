mod desktop_layer;
mod fs_ops;
mod native_drag;
mod rules;
mod shell_menu;
mod updater;

use desktop_layer::{HitRect, HitTestState, OverlayBounds};
use fs_ops::{DesktopItem, FsWatcherState};
use native_drag::NativeDragResult;
use rules::AppConfig;
use updater::UpdateInfo;
use std::path::PathBuf;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};

#[tauri::command]
fn get_desktop_items(app: AppHandle) -> Vec<DesktopItem> {
    let cfg = rules::load_config(&app);
    fs_ops::list_desktop_items(cfg.show_shortcut_arrow)
}

#[tauri::command]
fn get_items_by_paths(app: AppHandle, paths: Vec<String>) -> Vec<DesktopItem> {
    let cfg = rules::load_config(&app);
    fs_ops::list_items_by_paths(&paths, cfg.show_shortcut_arrow)
}

#[tauri::command]
fn get_mapped_folder_items(
    app: AppHandle,
    folder_path: String,
    watcher_state: State<FsWatcherState>,
) -> Vec<DesktopItem> {
    let cfg = rules::load_config(&app);
    let path = PathBuf::from(&folder_path);
    fs_ops::watch_extra_dir(&watcher_state, &path);
    fs_ops::list_directory_items(&path, "mapped", cfg.show_shortcut_arrow)
}

#[tauri::command]
fn open_item(path: String) -> Result<(), String> {
    fs_ops::open_shell_item(&path)
}

#[tauri::command]
fn stash_desktop_file(app: AppHandle, path: String) -> Result<String, String> {
    fs_ops::stash_desktop_file(&app, &path)
}

#[tauri::command]
fn restore_to_desktop(
    app: AppHandle,
    path: String,
    at_cursor: Option<bool>,
) -> Result<String, String> {
    fs_ops::restore_to_desktop(&app, &path, at_cursor.unwrap_or(false))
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
fn restore_all_vault_files(app: AppHandle) -> Result<usize, String> {
    fs_ops::restore_all_vault_files(&app)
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
async fn move_item_to_vault(app: AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || fs_ops::move_item_to_vault(&app, &path))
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
) -> Result<(Vec<String>, bool, Vec<String>), String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs_ops::paste_files_from_clipboard(&app, target_dir.as_deref())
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
) -> Result<String, String> {
    fs_ops::create_new_entry(&app, target_dir.as_deref(), is_dir, &base_name)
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
) -> Result<String, String> {
    #[cfg(windows)]
    let owner_hwnd: isize = app
        .get_webview_window("main")
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as isize)
        .unwrap_or(0);
    #[cfg(not(windows))]
    let owner_hwnd: isize = {
        let _ = &app;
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
    if let Some(win) = app.get_webview_window("settings") {
        let theme = match theme_mode {
            "light" => Some(tauri::Theme::Light),
            "dark" => Some(tauri::Theme::Dark),
            _ => None,
        };
        let _ = win.set_theme(theme);
    }
}

#[tauri::command]
fn save_app_config(
    app: AppHandle,
    config: AppConfig,
    hit_state: State<HitTestState>,
) -> Result<(), String> {
    rules::save_config(&app, &config)?;
    desktop_layer::set_overlay_always_on_bottom(&app, &hit_state, config.always_on_bottom);
    desktop_layer::set_double_click_hide_enabled(config.double_click_hide_desktop);
    apply_settings_window_theme(&app, &config.theme_mode);
    let _ = app.emit("config-updated", &config);
    Ok(())
}

#[tauri::command]
fn trigger_one_click_organize(app: AppHandle) {
    let _ = app.emit("trigger-organize", ());
}

#[tauri::command]
fn notify_organize_result(app: AppHandle, count: usize) {
    let _ = app.emit("organize-completed", count);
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
fn set_modal_open(app: AppHandle, open: bool, state: State<HitTestState>) {
    if let Ok(mut guard) = state.modal_open.lock() {
        *guard = open;
    }
    if open && !state.native_drag_active.load(std::sync::atomic::Ordering::Acquire) {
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
async fn test_network_proxy(
    proxy_enabled: bool,
    proxy_url: String,
) -> Result<String, String> {
    let proxy = if proxy_enabled {
        let trimmed = proxy_url.trim().to_string();
        if trimmed.is_empty() {
            return Err("请输入代理地址后再测试".to_string());
        }
        Some(trimmed)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        updater::test_github_connection(proxy.as_deref())
    })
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
        .manage(HitTestState::default())
        .manage(FsWatcherState::default())
        .setup(|app| {
            let app_handle = app.handle().clone();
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

            if config.hide_native_icons {
                let _ = desktop_layer::set_native_icons_visible(false);
            }

            // Setup System Tray Icon
            let open_main_item =
                MenuItem::with_id(app, "open_settings", "打开控制中心", true, None::<&str>)?;
            let show_overlay_item =
                MenuItem::with_id(app, "show_overlay", "刷新桌面分区", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出程序", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_main_item, &show_overlay_item, &quit_item])?;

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
                if window.label() == "settings" {
                    // Hide settings window to tray instead of exiting the desktop overlay
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            WindowEvent::Destroyed => {
                if window.label() == "main" {
                    let _ = desktop_layer::set_native_icons_visible(true);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_items,
            get_items_by_paths,
            get_mapped_folder_items,
            open_item,
            stash_desktop_file,
            restore_to_desktop,
            get_cursor_screen_pos,
            position_desktop_icons,
            start_native_file_drag,
            restore_all_vault_files,
            delete_file_to_recycle_bin,
            move_item_to_folder,
            move_item_to_desktop,
            move_item_to_vault,
            copy_paths_to_clipboard,
            paste_files_from_clipboard,
            create_new_entry,
            rename_item,
            open_vault_dir,
            reveal_in_explorer,
            path_exists,
            show_native_context_menu,
            set_auto_start,
            load_app_config,
            save_app_config,
            trigger_one_click_organize,
            notify_organize_result,
            open_settings_window,
            update_hit_rects,
            set_modal_open,
            set_click_through_enabled,
            toggle_native_icons,
            get_overlay_bounds,
            check_for_updates,
            test_network_proxy,
            download_and_install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
