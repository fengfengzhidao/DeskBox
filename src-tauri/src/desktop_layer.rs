use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Debug, Clone, Deserialize)]
pub struct HitRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonitorBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct OverlayBounds {
    pub origin_x: f64,
    pub origin_y: f64,
    pub width: f64,
    pub height: f64,
    pub window_scale: f64,
    pub monitors: Vec<MonitorBounds>,
}

#[derive(Default)]
pub struct HitTestState {
    pub rects: Arc<Mutex<Vec<HitRect>>>,
    pub modal_open: Arc<Mutex<bool>>,
    pub click_through_enabled: Arc<Mutex<bool>>,
    pub always_on_bottom: Arc<Mutex<bool>>,
    pub native_drag_active: Arc<AtomicBool>,
    pub elevated_modal: Arc<AtomicBool>,
}

static DOUBLE_CLICK_HIDE_ENABLED: AtomicBool = AtomicBool::new(true);
static HOOK_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static LAST_DESKTOP_CLICK: OnceLock<Mutex<Option<(Instant, i32, i32)>>> = OnceLock::new();

pub fn set_double_click_hide_enabled(enabled: bool) {
    DOUBLE_CLICK_HIDE_ENABLED.store(enabled, Ordering::Relaxed);
}

#[cfg(windows)]
mod win32_impl {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{BOOL, HWND, LPARAM, POINT, RECT};
    use windows::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, FindWindowExW, FindWindowW, GetClassNameW, GetCursorPos, GetForegroundWindow,
        GetWindow, GetWindowLongPtrW, IsIconic, IsWindowVisible, SetForegroundWindow,
        SetWindowLongPtrW, SetWindowPos, ShowWindow, SystemParametersInfoW, GWLP_HWNDPARENT,
        GWL_EXSTYLE, GW_HWNDNEXT, GW_HWNDPREV, HWND_BOTTOM, HWND_NOTOPMOST, HWND_TOP,
        HWND_TOPMOST, MONITORINFOF_PRIMARY, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOW, SW_SHOWNOACTIVATE,
        SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WS_EX_TOOLWINDOW,
    };

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct MonitorLayout {
        pub work_rect: RECT,
        pub dpi: u32,
        pub is_primary: bool,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct VirtualDesktopLayout {
        pub left: i32,
        pub top: i32,
        pub width: i32,
        pub height: i32,
        pub primary_left: i32,
        pub primary_top: i32,
        pub monitors: Vec<MonitorLayout>,
    }

    unsafe extern "system" fn enum_monitors_proc(
        hmonitor: HMONITOR,
        _hdc: HDC,
        _rect: *mut RECT,
        lparam: LPARAM,
    ) -> BOOL {
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(hmonitor, &mut mi).as_bool() {
            let mut dpi_x: u32 = 96;
            let mut dpi_y: u32 = 96;
            let _ = GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
            let dpi = if dpi_x >= 48 { dpi_x } else { 96 };
            let list = &mut *(lparam.0 as *mut Vec<MonitorLayout>);
            let is_primary = (mi.dwFlags & MONITORINFOF_PRIMARY) != 0;
            list.push(MonitorLayout {
                work_rect: mi.rcWork,
                dpi,
                is_primary,
            });
        }
        BOOL(1)
    }

    /// Enumerate all connected monitors' work areas (excluding taskbars) and per-monitor DPI,
    /// and compute the bounding virtual rectangle that covers every screen.
    pub fn get_virtual_desktop_layout() -> VirtualDesktopLayout {
        unsafe {
            let mut monitors: Vec<MonitorLayout> = Vec::new();
            let _ = EnumDisplayMonitors(
                HDC::default(),
                None,
                Some(enum_monitors_proc),
                LPARAM(&mut monitors as *mut Vec<MonitorLayout> as isize),
            );

            if monitors.is_empty() {
                let mut work_area = RECT::default();
                let _ = SystemParametersInfoW(
                    SPI_GETWORKAREA,
                    0,
                    Some(&mut work_area as *mut _ as *mut _),
                    SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
                );
                monitors.push(MonitorLayout {
                    work_rect: work_area,
                    dpi: 96,
                    is_primary: true,
                });
            }

            let min_left = monitors.iter().map(|m| m.work_rect.left).min().unwrap_or(0);
            let min_top = monitors.iter().map(|m| m.work_rect.top).min().unwrap_or(0);
            let max_right = monitors
                .iter()
                .map(|m| m.work_rect.right)
                .max()
                .unwrap_or(1280);
            let max_bottom = monitors
                .iter()
                .map(|m| m.work_rect.bottom)
                .max()
                .unwrap_or(720);

            let (primary_left, primary_top) = monitors
                .iter()
                .find(|m| m.is_primary)
                .map(|m| (m.work_rect.left, m.work_rect.top))
                .unwrap_or((min_left, min_top));

            VirtualDesktopLayout {
                left: min_left,
                top: min_top,
                width: (max_right - min_left).max(800),
                height: (max_bottom - min_top).max(600),
                primary_left,
                primary_top,
                monitors,
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe extern "system" fn enum_windows_find_desktop_host(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let shell_view_name = to_wide("SHELLDLL_DefView");
        if let Ok(def_view) = FindWindowExW(
            hwnd,
            HWND::default(),
            PCWSTR(shell_view_name.as_ptr()),
            PCWSTR::null(),
        ) {
            if !def_view.0.is_null() {
                let target_ptr = lparam.0 as *mut HWND;
                *target_ptr = hwnd;
                return BOOL(0);
            }
        }
        BOOL(1)
    }

    /// Find the top-level desktop host window (Progman or WorkerW owning SHELLDLL_DefView).
    /// Setting it as our overlay's owner (GWLP_HWNDPARENT) keeps fences visible during Win+D.
    fn find_desktop_host_hwnd() -> HWND {
        unsafe {
            let progman_name = to_wide("Progman");
            let progman =
                FindWindowW(PCWSTR(progman_name.as_ptr()), PCWSTR::null()).unwrap_or_default();
            if !progman.0.is_null() {
                let shell_view_name = to_wide("SHELLDLL_DefView");
                if let Ok(def_view) = FindWindowExW(
                    progman,
                    HWND::default(),
                    PCWSTR(shell_view_name.as_ptr()),
                    PCWSTR::null(),
                ) {
                    if !def_view.0.is_null() {
                        return progman;
                    }
                }
            }

            let mut host = HWND::default();
            let _ = EnumWindows(
                Some(enum_windows_find_desktop_host),
                LPARAM(&mut host as *mut HWND as isize),
            );
            if !host.0.is_null() {
                return host;
            }
            progman
        }
    }

    fn bind_owner_to_desktop(hwnd: HWND) {
        unsafe {
            let desktop_host = find_desktop_host_hwnd();
            if !desktop_host.0.is_null() && desktop_host != hwnd {
                let current_owner = GetWindowLongPtrW(hwnd, GWLP_HWNDPARENT);
                if current_owner != desktop_host.0 as isize {
                    SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, desktop_host.0 as isize);
                }
            }
        }
    }

    pub fn setup_desktop_overlay(window: &WebviewWindow, always_on_bottom: bool) {
        let Ok(raw_hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(raw_hwnd.0);

        unsafe {
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style | (WS_EX_TOOLWINDOW.0 as isize));
            bind_owner_to_desktop(hwnd);

            let layout = get_virtual_desktop_layout();
            let z_order = if always_on_bottom { HWND_BOTTOM } else { HWND_TOP };

            let _ = window.set_position(tauri::PhysicalPosition::new(layout.left, layout.top));
            let _ = window.set_size(tauri::PhysicalSize::new(
                layout.width as u32,
                layout.height as u32,
            ));

            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                hwnd,
                z_order,
                layout.left,
                layout.top,
                layout.width,
                layout.height,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    pub fn check_layout_changed(last_layout: &mut Option<VirtualDesktopLayout>) -> bool {
        let layout = get_virtual_desktop_layout();
        if last_layout.as_ref() != Some(&layout) {
            *last_layout = Some(layout);
            return true;
        }
        false
    }

    pub fn get_work_area_logical(window: &WebviewWindow) -> Option<OverlayBounds> {
        let layout = get_virtual_desktop_layout();
        let scale = window.scale_factor().unwrap_or(1.0).max(0.5);

        let origin_x = (layout.left - layout.primary_left) as f64 / scale;
        let origin_y = (layout.top - layout.primary_top) as f64 / scale;
        let width = (layout.width as f64) / scale;
        let height = (layout.height as f64) / scale;

        let monitors = layout
            .monitors
            .into_iter()
            .map(|m| MonitorBounds {
                x: (m.work_rect.left - layout.primary_left) as f64 / scale,
                y: (m.work_rect.top - layout.primary_top) as f64 / scale,
                width: (m.work_rect.right - m.work_rect.left).max(1) as f64 / scale,
                height: (m.work_rect.bottom - m.work_rect.top).max(1) as f64 / scale,
                scale: (m.dpi as f64) / 96.0,
                is_primary: m.is_primary,
            })
            .collect();

        Some(OverlayBounds {
            origin_x,
            origin_y,
            width,
            height,
            window_scale: scale,
            monitors,
        })
    }

    pub fn set_window_elevated(window: &WebviewWindow, elevated: bool, always_on_bottom: bool) {
        let Ok(raw_hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            if elevated {
                // Temporarily detach from desktop owner so HWND_TOPMOST rises above all app windows
                SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0);
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                );
                let _ = SetForegroundWindow(hwnd);
            } else {
                // Drop topmost and restore desktop-layer binding cleanly
                let _ = SetWindowPos(
                    hwnd,
                    HWND_NOTOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                bind_owner_to_desktop(hwnd);
                if always_on_bottom {
                    let _ = SetWindowPos(
                        hwnd,
                        HWND_BOTTOM,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            }
        }
    }

    pub fn set_window_bottom(window: &WebviewWindow, bottom: bool) {
        let Ok(raw_hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(raw_hwnd.0);
        let z = if bottom { HWND_BOTTOM } else { HWND_TOP };
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                z,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    pub fn is_overlay_hidden_or_iconic(window: &WebviewWindow) -> bool {
        let Ok(raw_hwnd) = window.hwnd() else {
            return false;
        };
        let hwnd = HWND(raw_hwnd.0);
        unsafe { IsIconic(hwnd).as_bool() || !IsWindowVisible(hwnd).as_bool() }
    }

    fn get_window_class(hwnd: HWND) -> Option<String> {
        unsafe {
            let mut cls_buf = [0u16; 64];
            let len = GetClassNameW(hwnd, &mut cls_buf) as usize;
            if len == 0 {
                return None;
            }
            Some(String::from_utf16_lossy(&cls_buf[..len]))
        }
    }

    fn is_desktop_shell_class(hwnd: HWND) -> bool {
        matches!(
            get_window_class(hwnd).as_deref(),
            Some("Progman" | "WorkerW" | "SHELLDLL_DefView")
        )
    }

    fn is_native_menu_host_class(hwnd: HWND) -> bool {
        matches!(
            get_window_class(hwnd).as_deref(),
            Some("DesktopFencesNativeMenuHost" | "#32768")
        )
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum ZOrderAction {
        None,
        RaiseAboveDesktop,
        SinkToBottom,
    }

    /// Inspect foreground window & Z-order from the background thread (read-only Win32 calls)
    /// and return what Z-order adjustment should be executed on the main UI thread.
    pub fn check_bottom_z_order(
        window: &WebviewWindow,
        last_fg: &mut isize,
        periodic_check: bool,
    ) -> ZOrderAction {
        let Ok(raw_hwnd) = window.hwnd() else {
            return ZOrderAction::None;
        };
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            let fg = GetForegroundWindow();
            let fg_raw = fg.0 as isize;
            let fg_changed = fg_raw != *last_fg;
            *last_fg = fg_raw;

            // Do not fight focus while the user is actively interacting inside a fence
            // (e.g. inline rename, search box, keyboard shortcuts) or our native shell menu
            if fg == hwnd || (!fg.0.is_null() && is_native_menu_host_class(fg)) {
                return ZOrderAction::None;
            }

            // When user presses Win+D or focuses the Desktop (Progman / WorkerW / SHELLDLL_DefView),
            // keep the overlay owned by the desktop host and NEVER sink it behind the raised desktop!
            if !fg.0.is_null() && is_desktop_shell_class(fg) {
                if fg_changed || periodic_check {
                    return ZOrderAction::RaiseAboveDesktop;
                }
                return ZOrderAction::None;
            }

            if !fg_changed && !periodic_check {
                return ZOrderAction::None;
            }

            // Check if any visible non-desktop window currently sits behind our overlay
            let mut needs_sink = fg_changed;
            if !needs_sink {
                let mut next = GetWindow(hwnd, GW_HWNDNEXT).unwrap_or_default();
                let mut steps = 0;
                while !next.0.is_null() && steps < 512 {
                    steps += 1;
                    if IsWindowVisible(next).as_bool()
                        && !is_desktop_shell_class(next)
                        && !is_native_menu_host_class(next)
                    {
                        needs_sink = true;
                        break;
                    }
                    next = GetWindow(next, GW_HWNDNEXT).unwrap_or_default();
                }
            }

            if needs_sink {
                ZOrderAction::SinkToBottom
            } else {
                ZOrderAction::None
            }
        }
    }

    /// Apply Z-order adjustment on the main UI thread (the thread that owns `hwnd`),
    /// avoiding cross-thread SetWindowPos deadlocks and ensuring HWND_BOTTOM takes effect reliably.
    pub fn apply_z_order_action(window: &WebviewWindow, action: ZOrderAction) {
        let Ok(raw_hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(raw_hwnd.0);
        unsafe {
            match action {
                ZOrderAction::None => {}
                ZOrderAction::RaiseAboveDesktop => {
                    bind_owner_to_desktop(hwnd);
                    // Place our overlay DIRECTLY above the desktop host (Progman/WorkerW),
                    // NEVER blindly at HWND_TOP:
                    // - On Win+D, Windows raises desktop_host above all apps, so directly above
                    //   desktop_host keeps fences visible across all monitors.
                    // - On dual-monitor when clicking blank desktop on Monitor 2 while Chrome is
                    //   open on Monitor 1, desktop_host stays below Chrome, so inserting after
                    //   GetWindow(desktop_host, GW_HWNDPREV) keeps fences BELOW Chrome!
                    let desktop_host = find_desktop_host_hwnd();
                    if !desktop_host.0.is_null() {
                        let prev = GetWindow(desktop_host, GW_HWNDPREV).unwrap_or_default();
                        if prev != hwnd {
                            let insert_after = if prev.0.is_null() { HWND_TOP } else { prev };
                            let _ = SetWindowPos(
                                hwnd,
                                insert_after,
                                0,
                                0,
                                0,
                                0,
                                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                            );
                        }
                    }
                }
                ZOrderAction::SinkToBottom => {
                    bind_owner_to_desktop(hwnd);
                    let _ = SetWindowPos(
                        hwnd,
                        HWND_BOTTOM,
                        0,
                        0,
                        0,
                        0,
                        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                    );
                }
            }
        }
    }

    unsafe extern "system" fn enum_windows_find_defview(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let shell_view_name = to_wide("SHELLDLL_DefView");
        if let Ok(def_view) = FindWindowExW(
            hwnd,
            HWND::default(),
            PCWSTR(shell_view_name.as_ptr()),
            PCWSTR::null(),
        ) {
            if !def_view.0.is_null() {
                let list_view_name = to_wide("SysListView32");
                if let Ok(list_view) = FindWindowExW(
                    def_view,
                    HWND::default(),
                    PCWSTR(list_view_name.as_ptr()),
                    PCWSTR::null(),
                ) {
                    if !list_view.0.is_null() {
                        let target_ptr = lparam.0 as *mut HWND;
                        *target_ptr = list_view;
                        return BOOL(0);
                    }
                }
            }
        }
        BOOL(1)
    }

    pub fn set_native_desktop_icons_visible(visible: bool) -> Result<(), String> {
        unsafe {
            let progman_name = to_wide("Progman");
            let progman =
                FindWindowW(PCWSTR(progman_name.as_ptr()), PCWSTR::null()).unwrap_or_default();

            let mut list_view = HWND::default();
            if !progman.0.is_null() {
                let shell_view_name = to_wide("SHELLDLL_DefView");
                if let Ok(def_view) = FindWindowExW(
                    progman,
                    HWND::default(),
                    PCWSTR(shell_view_name.as_ptr()),
                    PCWSTR::null(),
                ) {
                    if !def_view.0.is_null() {
                        let list_view_name = to_wide("SysListView32");
                        list_view = FindWindowExW(
                            def_view,
                            HWND::default(),
                            PCWSTR(list_view_name.as_ptr()),
                            PCWSTR::null(),
                        )
                        .unwrap_or_default();
                    }
                }
            }

            if list_view.0.is_null() {
                let _ = EnumWindows(
                    Some(enum_windows_find_defview),
                    LPARAM(&mut list_view as *mut HWND as isize),
                );
            }

            if list_view.0.is_null() {
                return Err("未找到桌面图标列表控件 (SysListView32)".to_string());
            }

            let cmd = if visible { SW_SHOW } else { SW_HIDE };
            let _ = ShowWindow(list_view, cmd);
            Ok(())
        }
    }

    pub fn get_cursor_pos_logical(window: &WebviewWindow) -> Option<(f64, f64)> {
        unsafe {
            let mut pt = POINT::default();
            if GetCursorPos(&mut pt).is_ok() {
                let scale = window.scale_factor().unwrap_or(1.0);
                let pos = window.outer_position().unwrap_or_default();
                let lx = (pt.x - pos.x) as f64 / scale;
                let ly = (pt.y - pos.y) as f64 / scale;
                return Some((lx, ly));
            }
        }
        None
    }

    unsafe extern "system" fn low_level_mouse_proc(
        code: i32,
        wparam: windows::Win32::Foundation::WPARAM,
        lparam: LPARAM,
    ) -> windows::Win32::Foundation::LRESULT {
        use windows::Win32::UI::WindowsAndMessaging::{
            CallNextHookEx, GetClassNameW, SendMessageW, WindowFromPoint, MSLLHOOKSTRUCT,
            WM_LBUTTONDOWN, WM_LBUTTONUP, WM_RBUTTONDOWN,
        };
        const LVM_GETSELECTEDCOUNT: u32 = 0x1032;

        if code >= 0 {
            let msg = wparam.0 as u32;
            if msg == WM_LBUTTONDOWN || msg == WM_RBUTTONDOWN {
                let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
                let hwnd_under = WindowFromPoint(info.pt);
                if !hwnd_under.0.is_null() {
                    let mut cls_buf = [0u16; 64];
                    let len = GetClassNameW(hwnd_under, &mut cls_buf) as usize;
                    let cls_name = String::from_utf16_lossy(&cls_buf[..len]);
                    if matches!(
                        cls_name.as_str(),
                        "SysListView32" | "SHELLDLL_DefView" | "WorkerW" | "Progman"
                    ) {
                        if let Some(app) = HOOK_APP_HANDLE.get() {
                            let _ = app.emit("desktop-clicked", ());
                        }
                    }
                }
            } else if msg == WM_LBUTTONUP
                && DOUBLE_CLICK_HIDE_ENABLED.load(Ordering::Relaxed)
            {
                let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
                let pt = info.pt;
                let hwnd_under = WindowFromPoint(pt);
                if !hwnd_under.0.is_null() {
                    let mut cls_buf = [0u16; 64];
                    let len = GetClassNameW(hwnd_under, &mut cls_buf) as usize;
                    let cls_name = String::from_utf16_lossy(&cls_buf[..len]);

                    let is_blank_desktop = if cls_name == "SysListView32" {
                        // Only treat as blank desktop click when no native icon is selected
                        SendMessageW(
                            hwnd_under,
                            LVM_GETSELECTEDCOUNT,
                            windows::Win32::Foundation::WPARAM(0),
                            LPARAM(0),
                        )
                        .0 == 0
                    } else {
                        cls_name == "SHELLDLL_DefView"
                            || cls_name == "WorkerW"
                            || cls_name == "Progman"
                    };

                    if is_blank_desktop {
                        let lock = LAST_DESKTOP_CLICK.get_or_init(|| Mutex::new(None));
                        if let Ok(mut guard) = lock.lock() {
                            let now = Instant::now();
                            if let Some((prev_time, px, py)) = *guard {
                                if now.duration_since(prev_time) <= Duration::from_millis(450)
                                    && (pt.x - px).abs() <= 8
                                    && (pt.y - py).abs() <= 8
                                {
                                    *guard = None;
                                    if let Some(app) = HOOK_APP_HANDLE.get() {
                                        let _ = app.emit("double-click-desktop-toggle", ());
                                    }
                                } else {
                                    *guard = Some((now, pt.x, pt.y));
                                }
                            } else {
                                *guard = Some((now, pt.x, pt.y));
                            }
                        }
                    }
                }
            }
        }

        CallNextHookEx(None, code, wparam, lparam)
    }

    pub fn start_desktop_double_click_hook(app: AppHandle) {
        let _ = HOOK_APP_HANDLE.set(app);
        std::thread::spawn(move || {
            use windows::Win32::UI::WindowsAndMessaging::{
                DispatchMessageW, GetMessageW, SetWindowsHookExW, TranslateMessage, MSG,
                WH_MOUSE_LL,
            };
            unsafe {
                let Ok(_hook) = SetWindowsHookExW(WH_MOUSE_LL, Some(low_level_mouse_proc), None, 0)
                else {
                    return;
                };
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        });
    }
}

pub fn init_desktop_layer(
    app: &AppHandle,
    state: &HitTestState,
    always_on_bottom: bool,
    double_click_hide: bool,
) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    *state.always_on_bottom.lock().unwrap_or_else(|e| e.into_inner()) = always_on_bottom;
    set_double_click_hide_enabled(double_click_hide);

    #[cfg(windows)]
    {
        win32_impl::setup_desktop_overlay(&window, always_on_bottom);
        if !crate::fs_ops::isolated_dev() { win32_impl::start_desktop_double_click_hook(app.clone()); }
    }

    let rects = Arc::clone(&state.rects);
    let modal_open = Arc::clone(&state.modal_open);
    let enabled = Arc::clone(&state.click_through_enabled);
    let native_drag_active = Arc::clone(&state.native_drag_active);
    #[cfg(windows)]
    let bottom_flag = Arc::clone(&state.always_on_bottom);
    #[cfg(windows)]
    let elevated_modal = Arc::clone(&state.elevated_modal);
    #[cfg(windows)]
    let app_handle_for_loop = app.clone();

    std::thread::spawn(move || {
        let mut last_ignored: Option<bool> = None;
        #[cfg(windows)]
        let mut last_fg: isize = 0;
        #[cfg(windows)]
        let mut z_tick: u32 = 0;
        #[cfg(windows)]
        let mut last_layout: Option<win32_impl::VirtualDesktopLayout> =
            Some(win32_impl::get_virtual_desktop_layout());
        #[cfg(windows)]
        let z_pending = Arc::new(AtomicBool::new(false));
        #[cfg(windows)]
        let restore_pending = Arc::new(AtomicBool::new(false));
        loop {
            std::thread::sleep(Duration::from_millis(35));

            #[cfg(windows)]
            {
                let is_bottom = *bottom_flag.lock().unwrap_or_else(|e| e.into_inner());
                if win32_impl::is_overlay_hidden_or_iconic(&window)
                    && !restore_pending.swap(true, Ordering::AcqRel)
                {
                    let win_clone = window.clone();
                    let pending_clone = Arc::clone(&restore_pending);
                    let res = app_handle_for_loop.run_on_main_thread(move || {
                        win32_impl::setup_desktop_overlay(&win_clone, is_bottom);
                        pending_clone.store(false, Ordering::Release);
                    });
                    if res.is_err() {
                        restore_pending.store(false, Ordering::Release);
                    }
                }
                z_tick = z_tick.wrapping_add(1);
                if z_tick % 35 == 0 && win32_impl::check_layout_changed(&mut last_layout) {
                    let app_clone = app_handle_for_loop.clone();
                    let win_clone = window.clone();
                    let _ = app_handle_for_loop.run_on_main_thread(move || {
                        win32_impl::setup_desktop_overlay(&win_clone, is_bottom);
                        let bounds = get_overlay_bounds(&app_clone);
                        let _ = app_clone.emit("overlay-bounds-changed", &bounds);
                    });
                }
                if is_bottom && !elevated_modal.load(Ordering::Acquire) {
                    let action =
                        win32_impl::check_bottom_z_order(&window, &mut last_fg, z_tick % 10 == 0);
                    if action != win32_impl::ZOrderAction::None
                        && !z_pending.swap(true, Ordering::AcqRel)
                    {
                        let win_clone = window.clone();
                        let pending_clone = Arc::clone(&z_pending);
                        let res = app_handle_for_loop.run_on_main_thread(move || {
                            win32_impl::apply_z_order_action(&win_clone, action);
                            pending_clone.store(false, Ordering::Release);
                        });
                        if res.is_err() {
                            z_pending.store(false, Ordering::Release);
                        }
                    }
                }
            }

            if native_drag_active.load(Ordering::Acquire) {
                if last_ignored != Some(true) {
                    let _ = window.set_ignore_cursor_events(true);
                    last_ignored = Some(true);
                }
                continue;
            }

            let is_enabled = *enabled.lock().unwrap_or_else(|e| e.into_inner());
            if !is_enabled {
                if last_ignored != Some(false) {
                    let _ = window.set_ignore_cursor_events(false);
                    last_ignored = Some(false);
                }
                continue;
            }

            let is_modal = *modal_open.lock().unwrap_or_else(|e| e.into_inner());
            if is_modal {
                if last_ignored != Some(false) {
                    let _ = window.set_ignore_cursor_events(false);
                    last_ignored = Some(false);
                }
                continue;
            }

            #[cfg(windows)]
            if let Some((cx, cy)) = win32_impl::get_cursor_pos_logical(&window) {
                let guard = rects.lock().unwrap_or_else(|e| e.into_inner());
                let inside = guard.iter().any(|r| {
                    cx >= r.x && cx <= r.x + r.width && cy >= r.y && cy <= r.y + r.height
                });
                let should_ignore = !inside;
                if last_ignored != Some(should_ignore) {
                    let _ = window.set_ignore_cursor_events(should_ignore);
                    last_ignored = Some(should_ignore);
                }
            }
        }
    });
}

pub fn set_native_icons_visible(visible: bool) -> Result<(), String> {
    if crate::fs_ops::isolated_dev() { return Ok(()); }
    #[cfg(windows)]
    {
        win32_impl::set_native_desktop_icons_visible(visible)
    }
    #[cfg(not(windows))]
    {
        let _ = visible;
        Ok(())
    }
}

pub fn set_overlay_elevated(app: &AppHandle, state: &HitTestState, elevated: bool) {
    let prev = state.elevated_modal.swap(elevated, Ordering::AcqRel);
    if prev == elevated {
        return;
    }
    let bottom = *state
        .always_on_bottom
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(window) = app.get_webview_window("main") {
        let win_clone = window.clone();
        let _ = app.run_on_main_thread(move || {
            #[cfg(windows)]
            {
                let _ = win_clone.set_always_on_bottom(if elevated { false } else { bottom });
                win32_impl::set_window_elevated(&win_clone, elevated, bottom);
            }
            #[cfg(not(windows))]
            {
                let _ = win_clone.set_always_on_bottom(if elevated { false } else { bottom });
                let _ = win_clone.set_always_on_top(elevated);
                if elevated {
                    let _ = win_clone.set_focus();
                }
            }
        });
    }
}

pub fn set_overlay_always_on_bottom(app: &AppHandle, state: &HitTestState, bottom: bool) {
    *state.always_on_bottom.lock().unwrap_or_else(|e| e.into_inner()) = bottom;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_bottom(bottom);
        #[cfg(windows)]
        win32_impl::set_window_bottom(&window, bottom);
    }
}

pub fn restore_overlay(app: &AppHandle, bottom: bool) {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        win32_impl::setup_desktop_overlay(&window, bottom);
        let _ = window.show();
        let bounds = get_overlay_bounds(app);
        let _ = app.emit("overlay-bounds-changed", &bounds);
    }
}

pub fn get_overlay_bounds(app: &AppHandle) -> OverlayBounds {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        if let Some(bounds) = win32_impl::get_work_area_logical(&window) {
            return bounds;
        }
        let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
        if let Ok(size) = window.inner_size() {
            if size.width > 0 && size.height > 0 {
                let width = size.width as f64 / scale;
                let height = size.height as f64 / scale;
                return OverlayBounds {
                    origin_x: 0.0,
                    origin_y: 0.0,
                    width,
                    height,
                    window_scale: scale,
                    monitors: vec![MonitorBounds {
                        x: 0.0,
                        y: 0.0,
                        width,
                        height,
                        scale,
                        is_primary: true,
                    }],
                };
            }
        }
    }
    OverlayBounds {
        origin_x: 0.0,
        origin_y: 0.0,
        width: 1280.0,
        height: 720.0,
        window_scale: 1.0,
        monitors: vec![MonitorBounds {
            x: 0.0,
            y: 0.0,
            width: 1280.0,
            height: 720.0,
            scale: 1.0,
            is_primary: true,
        }],
    }
}
