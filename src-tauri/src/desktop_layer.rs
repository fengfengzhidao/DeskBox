use crate::diagnostics;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(windows)]
use std::sync::OnceLock;
use std::time::{Duration, Instant};
#[cfg(windows)]
use tauri::WebviewWindow;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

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

/// Tracks the current session's `dwm.exe` PID to detect DWM crashes and restarts
/// reliably on Windows 10/11 even when `WM_DWMCOMPOSITIONCHANGED` is not broadcast.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default)]
pub(crate) struct DwmPidTracker {
    last_known_pid: Option<u32>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl DwmPidTracker {
    pub(crate) fn new(initial: Option<u32>) -> Self {
        Self {
            last_known_pid: initial,
        }
    }

    /// Observe the currently active `dwm.exe` PID.
    /// Returns `Some((old_pid, new_pid))` if DWM restarted (including `Some(old) -> None -> Some(new)`).
    pub(crate) fn observe(&mut self, current: Option<u32>) -> Option<(u32, u32)> {
        let pid = current?;
        match self.last_known_pid {
            Some(prev) if prev != pid => {
                self.last_known_pid = Some(pid);
                Some((prev, pid))
            }
            Some(_) => None,
            None => {
                self.last_known_pid = Some(pid);
                None
            }
        }
    }
}

/// Prevents automatic overlay window rebuilds from looping endlessly under persistent failures.
#[derive(Debug)]
pub(crate) struct RebuildRateLimiter {
    min_interval: Duration,
    window_duration: Duration,
    max_in_window: usize,
    recent: VecDeque<Instant>,
}

impl Default for RebuildRateLimiter {
    fn default() -> Self {
        Self::new(Duration::from_secs(15), Duration::from_secs(300), 3)
    }
}

impl RebuildRateLimiter {
    pub(crate) fn new(
        min_interval: Duration,
        window_duration: Duration,
        max_in_window: usize,
    ) -> Self {
        Self {
            min_interval,
            window_duration,
            max_in_window,
            recent: VecDeque::new(),
        }
    }

    pub(crate) fn try_acquire(
        &mut self,
        now: Instant,
        force_manual: bool,
    ) -> Result<(), &'static str> {
        while let Some(&front) = self.recent.front() {
            if now.saturating_duration_since(front) > self.window_duration {
                self.recent.pop_front();
            } else {
                break;
            }
        }
        if !force_manual {
            if let Some(&last) = self.recent.back() {
                if now.saturating_duration_since(last) < self.min_interval {
                    return Err("cooldown");
                }
            }
            if self.recent.len() >= self.max_in_window {
                return Err("rate_limited");
            }
        }
        self.recent.push_back(now);
        Ok(())
    }
}

#[derive(Default)]
pub struct HitTestState {
    pub rects: Arc<Mutex<Vec<HitRect>>>,
    pub modal_open: Arc<Mutex<bool>>,
    pub click_through_enabled: Arc<Mutex<bool>>,
    pub always_on_bottom: Arc<Mutex<bool>>,
    pub native_drag_active: Arc<AtomicBool>,
    pub elevated_modal: Arc<AtomicBool>,
    pub rebuilding_overlay: Arc<AtomicBool>,
    pub overlay_generation: Arc<AtomicU64>,
    pub recovery_seq: Arc<AtomicU64>,
    pub rebuild_in_progress: Arc<AtomicBool>,
    pub rebuild_limiter: Arc<Mutex<RebuildRateLimiter>>,
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone)]
pub(crate) struct RecoveryPlan {
    pub reason: String,
    pub initial_delay_ms: u64,
    pub follow_up_delay_ms: Option<u64>,
    pub refresh_layout: bool,
    pub restore_native_icons: bool,
    pub allow_rebuild_fallback: bool,
}

static DOUBLE_CLICK_HIDE_ENABLED: AtomicBool = AtomicBool::new(true);
#[cfg(windows)]
static HOOK_APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
#[cfg(windows)]
static LAST_DESKTOP_CLICK: OnceLock<Mutex<Option<(Instant, i32, i32)>>> = OnceLock::new();

pub fn set_double_click_hide_enabled(enabled: bool) {
    DOUBLE_CLICK_HIDE_ENABLED.store(enabled, Ordering::Relaxed);
}

pub fn is_rebuilding_overlay(state: &HitTestState) -> bool {
    state.rebuilding_overlay.load(Ordering::Acquire)
}

#[cfg(windows)]
mod win32_impl {
    use super::*;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, BOOL, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Dwm::{
        DwmEnableBlurBehindWindow, DwmIsCompositionEnabled, DWM_BB_BLURREGION, DWM_BB_ENABLE,
        DWM_BLURBEHIND,
    };
    use windows::Win32::Graphics::Gdi::{
        CreateRectRgn, DeleteObject, EnumDisplayMonitors, GetMonitorInfoW, InvalidateRect,
        RedrawWindow, HDC, HGDIOBJ, HMONITOR, MONITORINFO, RDW_ALLCHILDREN, RDW_INVALIDATE,
        RDW_UPDATENOW,
    };
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::RemoteDesktop::{
        ProcessIdToSessionId, WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows::Win32::System::Threading::GetCurrentProcessId;
    use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, EnumWindows, FindWindowExW, FindWindowW,
        GetClassNameW, GetCursorPos, GetForegroundWindow, GetMessageW, GetWindow,
        GetWindowLongPtrW, IsIconic, IsWindowVisible, RegisterClassW, RegisterWindowMessageW,
        SetForegroundWindow, SetWindowLongPtrW, SetWindowPos, ShowWindow, SystemParametersInfoW,
        TranslateMessage, GWLP_HWNDPARENT, GWL_EXSTYLE, GW_HWNDNEXT, GW_HWNDPREV, HWND_BOTTOM,
        HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, MONITORINFOF_PRIMARY, MSG, SPI_GETWORKAREA,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
        SW_HIDE, SW_SHOW, SW_SHOWNOACTIVATE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WINDOW_EX_STYLE,
        WINDOW_STYLE, WM_DISPLAYCHANGE, WM_DWMCOMPOSITIONCHANGED, WM_POWERBROADCAST, WNDCLASSW,
        WS_EX_TOOLWINDOW,
    };

    const WM_DWMCOLORIZATIONCOLORCHANGED: u32 = 0x0320;
    const WM_WTSSESSION_CHANGE: u32 = 0x02B1;
    const PBT_APMRESUMESUSPEND: usize = 0x0007;
    const PBT_APMRESUMEAUTOMATIC: usize = 0x0012;
    const WTS_CONSOLE_CONNECT: usize = 0x1;
    const WTS_REMOTE_CONNECT: usize = 0x3;
    const WTS_SESSION_UNLOCK: usize = 0x8;

    static EVENT_LISTENER_APP: OnceLock<AppHandle> = OnceLock::new();
    static TASKBAR_CREATED_MSG: OnceLock<u32> = OnceLock::new();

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

    /// Find the PID of `dwm.exe` belonging to the current Windows session.
    pub fn find_current_session_dwm_pid() -> Option<u32> {
        unsafe {
            let mut my_session: u32 = 0;
            if ProcessIdToSessionId(GetCurrentProcessId(), &mut my_session).is_err() {
                return None;
            }
            let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return None;
            };
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            let mut found = None;
            if Process32FirstW(snapshot, &mut entry).is_ok() {
                loop {
                    let len = entry
                        .szExeFile
                        .iter()
                        .position(|&c| c == 0)
                        .unwrap_or(entry.szExeFile.len());
                    let exe = String::from_utf16_lossy(&entry.szExeFile[..len]);
                    if exe.eq_ignore_ascii_case("dwm.exe") {
                        let mut proc_session: u32 = 0;
                        if ProcessIdToSessionId(entry.th32ProcessID, &mut proc_session).is_ok()
                            && proc_session == my_session
                        {
                            found = Some(entry.th32ProcessID);
                            break;
                        }
                    }
                    if Process32NextW(snapshot, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snapshot);
            found
        }
    }

    /// Re-apply DWM per-pixel transparency (matching `tao`'s `WM_CREATE` setup) and
    /// refresh WebView2's transparent backing color & composition surface.
    pub fn reapply_window_transparency(
        app: &AppHandle,
        window: &WebviewWindow,
        reason: &str,
    ) -> Result<(), String> {
        let raw_hwnd = window
            .hwnd()
            .map_err(|e| format!("failed to query overlay HWND: {e}"))?;
        let hwnd = HWND(raw_hwnd.0);

        unsafe {
            match DwmIsCompositionEnabled() {
                Ok(enabled) if !enabled.as_bool() => {
                    diagnostics::log_warn(
                        "dwm",
                        &format!("DwmIsCompositionEnabled=false during recovery ({reason})"),
                    );
                }
                Err(err) => {
                    diagnostics::log_warn(
                        "dwm",
                        &format!("DwmIsCompositionEnabled failed during recovery ({reason}): {err}"),
                    );
                }
                Ok(_) => {}
            }

            let region = CreateRectRgn(0, 0, -1, -1);
            if region.is_invalid() {
                return Err("CreateRectRgn returned invalid handle".to_string());
            }

            let bb = DWM_BLURBEHIND {
                dwFlags: DWM_BB_ENABLE | DWM_BB_BLURREGION,
                fEnable: BOOL(1),
                hRgnBlur: region,
                fTransitionOnMaximized: BOOL(0),
            };
            let dwm_result = DwmEnableBlurBehindWindow(hwnd, &bb);
            let _ = DeleteObject(HGDIOBJ(region.0));

            if let Err(err) = dwm_result {
                return Err(format!("DwmEnableBlurBehindWindow failed: {err}"));
            }

            let _ = SetWindowPos(
                hwnd,
                HWND::default(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            let _ = InvalidateRect(hwnd, None, BOOL(0));
            let _ = RedrawWindow(
                hwnd,
                None,
                None,
                RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN,
            );
        }

        // Only update WebView2's DefaultBackgroundColor (NEVER call WebviewWindow::set_background_color,
        // which also sets tao's WM_ERASEBKGND solid GDI brush!).
        let webview: &tauri::Webview = window.as_ref();
        if let Err(err) = webview.set_background_color(Some(tauri::window::Color(0, 0, 0, 0))) {
            return Err(format!("webview set_background_color failed: {err}"));
        }

        let app_for_wv = app.clone();
        let reason_for_wv = reason.to_string();
        if let Err(err) = window.with_webview(move |platform_wv| {
            let controller = platform_wv.controller();
            if let Err(e) = unsafe { controller.NotifyParentWindowPositionChanged() } {
                diagnostics::log_warn(
                    "webview2",
                    &format!(
                        "NotifyParentWindowPositionChanged failed during {reason_for_wv}: {e}"
                    ),
                );
                super::rebuild_overlay_window(
                    app_for_wv,
                    format!("WebView2 surface sync failed ({reason_for_wv}): {e}"),
                    false,
                );
            }
        }) {
            return Err(format!("with_webview dispatch failed: {err}"));
        }

        diagnostics::log_info(
            "dwm",
            &format!("Re-applied overlay transparency successfully ({reason})"),
        );
        Ok(())
    }

    /// Attach a WebView2 `ProcessFailed` listener so GPU / Browser / Renderer process
    /// crashes are logged and automatically recovered or rebuilt.
    pub fn attach_webview_health_monitor(app: &AppHandle, window: &WebviewWindow) {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
        };
        use webview2_com::ProcessFailedEventHandler;

        let app_clone = app.clone();
        let _ = window.with_webview(move |platform_wv| unsafe {
            let controller = platform_wv.controller();
            let Ok(core_webview) = controller.CoreWebView2() else {
                diagnostics::log_warn(
                    "webview2",
                    "Could not obtain ICoreWebView2 to attach ProcessFailed monitor",
                );
                return;
            };

            let app_cb = app_clone.clone();
            let handler = ProcessFailedEventHandler::create(Box::new(move |_wv, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND(0);
                if let Some(a) = args {
                    let _ = a.ProcessFailedKind(&mut kind);
                }
                let kind_name = match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                        "BROWSER_PROCESS_EXITED"
                    }
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
                        "RENDER_PROCESS_EXITED"
                    }
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
                        "RENDER_PROCESS_UNRESPONSIVE"
                    }
                    COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => "GPU_PROCESS_EXITED",
                    _ => "OTHER_PROCESS_FAILED",
                };
                diagnostics::log_error(
                    "webview2",
                    &format!("Overlay WebView2 ProcessFailed: {kind_name} (code={})", kind.0),
                );

                match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
                        super::rebuild_overlay_window(
                            app_cb.clone(),
                            format!("WebView2 {kind_name}"),
                            false,
                        );
                    }
                    COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => {
                        static LAST_GPU_FAIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
                        let repeated = {
                            let lock = LAST_GPU_FAIL.get_or_init(|| Mutex::new(None));
                            if let Ok(mut guard) = lock.lock() {
                                let now = Instant::now();
                                let is_repeat = guard
                                    .map(|prev| now.saturating_duration_since(prev) <= Duration::from_secs(60))
                                    .unwrap_or(false);
                                *guard = Some(now);
                                is_repeat
                            } else {
                                false
                            }
                        };
                        if repeated {
                            diagnostics::log_warn(
                                "webview2",
                                "Repeated GPU_PROCESS_EXITED within 60s; escalating to overlay rebuild",
                            );
                            super::rebuild_overlay_window(
                                app_cb.clone(),
                                "Repeated WebView2 GPU_PROCESS_EXITED".to_string(),
                                false,
                            );
                        } else {
                            super::schedule_overlay_recovery(
                                &app_cb,
                                RecoveryPlan {
                                    reason: "WebView2 GPU_PROCESS_EXITED".to_string(),
                                    initial_delay_ms: 400,
                                    follow_up_delay_ms: Some(1500),
                                    refresh_layout: false,
                                    restore_native_icons: false,
                                    allow_rebuild_fallback: true,
                                },
                            );
                        }
                    }
                    _ => {}
                }
                Ok(())
            }));

            let mut token: i64 = 0;
            if let Err(err) = core_webview.add_ProcessFailed(&handler, &mut token) {
                diagnostics::log_warn(
                    "webview2",
                    &format!("Failed to attach ProcessFailed handler: {err}"),
                );
            } else {
                diagnostics::log_info("webview2", "Attached WebView2 ProcessFailed monitor");
            }
        });
    }

    unsafe extern "system" fn system_event_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if let Some(app) = EVENT_LISTENER_APP.get() {
            let taskbar_msg = TASKBAR_CREATED_MSG.get().copied().unwrap_or(0);
            if taskbar_msg != 0 && msg == taskbar_msg {
                diagnostics::log_warn(
                    "system-event",
                    "Received TaskbarCreated (explorer.exe restarted)",
                );
                super::schedule_overlay_recovery(
                    app,
                    RecoveryPlan {
                        reason: "TaskbarCreated".to_string(),
                        initial_delay_ms: 500,
                        follow_up_delay_ms: Some(1500),
                        refresh_layout: true,
                        restore_native_icons: true,
                        allow_rebuild_fallback: true,
                    },
                );
            } else {
                match msg {
                    WM_DWMCOMPOSITIONCHANGED => {
                        diagnostics::log_warn(
                            "system-event",
                            "Received WM_DWMCOMPOSITIONCHANGED",
                        );
                        super::schedule_overlay_recovery(
                            app,
                            RecoveryPlan {
                                reason: "WM_DWMCOMPOSITIONCHANGED".to_string(),
                                initial_delay_ms: 400,
                                follow_up_delay_ms: Some(1500),
                                refresh_layout: true,
                                restore_native_icons: false,
                                allow_rebuild_fallback: true,
                            },
                        );
                    }
                    WM_DWMCOLORIZATIONCOLORCHANGED => {
                        diagnostics::log_info(
                            "system-event",
                            "Received WM_DWMCOLORIZATIONCOLORCHANGED",
                        );
                        super::schedule_overlay_recovery(
                            app,
                            RecoveryPlan {
                                reason: "WM_DWMCOLORIZATIONCOLORCHANGED".to_string(),
                                initial_delay_ms: 300,
                                follow_up_delay_ms: None,
                                refresh_layout: false,
                                restore_native_icons: false,
                                allow_rebuild_fallback: false,
                            },
                        );
                    }
                    WM_DISPLAYCHANGE => {
                        diagnostics::log_info("system-event", "Received WM_DISPLAYCHANGE");
                        super::schedule_overlay_recovery(
                            app,
                            RecoveryPlan {
                                reason: "WM_DISPLAYCHANGE".to_string(),
                                initial_delay_ms: 450,
                                follow_up_delay_ms: Some(1600),
                                refresh_layout: true,
                                restore_native_icons: false,
                                allow_rebuild_fallback: true,
                            },
                        );
                    }
                    WM_POWERBROADCAST => {
                        let event = wparam.0;
                        if event == PBT_APMRESUMEAUTOMATIC || event == PBT_APMRESUMESUSPEND {
                            diagnostics::log_info(
                                "system-event",
                                &format!("Received WM_POWERBROADCAST resume (event=0x{event:X})"),
                            );
                            super::schedule_overlay_recovery(
                                app,
                                RecoveryPlan {
                                    reason: format!("WM_POWERBROADCAST(0x{event:X})"),
                                    initial_delay_ms: 700,
                                    follow_up_delay_ms: Some(2200),
                                    refresh_layout: true,
                                    restore_native_icons: false,
                                    allow_rebuild_fallback: true,
                                },
                            );
                        }
                    }
                    WM_WTSSESSION_CHANGE => {
                        let event = wparam.0;
                        if matches!(
                            event,
                            WTS_CONSOLE_CONNECT | WTS_REMOTE_CONNECT | WTS_SESSION_UNLOCK
                        ) {
                            diagnostics::log_info(
                                "system-event",
                                &format!("Received WM_WTSSESSION_CHANGE (event=0x{event:X})"),
                            );
                            super::schedule_overlay_recovery(
                                app,
                                RecoveryPlan {
                                    reason: format!("WM_WTSSESSION_CHANGE(0x{event:X})"),
                                    initial_delay_ms: 500,
                                    follow_up_delay_ms: Some(1500),
                                    refresh_layout: true,
                                    restore_native_icons: false,
                                    allow_rebuild_fallback: true,
                                },
                            );
                        }
                    }
                    _ => {}
                }
            }
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    /// Spawn a hidden top-level message window (NOT `HWND_MESSAGE`, so top-level system
    /// broadcasts like `WM_DWMCOMPOSITIONCHANGED`, `WM_DISPLAYCHANGE`, `WM_POWERBROADCAST`,
    /// `WM_WTSSESSION_CHANGE`, and `TaskbarCreated` are delivered reliably).
    pub fn start_system_event_listener(app: AppHandle) {
        let _ = EVENT_LISTENER_APP.set(app);
        std::thread::spawn(move || unsafe {
            let class_name = to_wide("DeskBoxSystemEventHost");
            let taskbar_name = to_wide("TaskbarCreated");
            let taskbar_msg = RegisterWindowMessageW(PCWSTR(taskbar_name.as_ptr()));
            let _ = TASKBAR_CREATED_MSG.set(taskbar_msg);

            let hinstance = GetModuleHandleW(PCWSTR::null()).unwrap_or_default();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(system_event_wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);

            let Ok(hwnd) = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                PCWSTR(class_name.as_ptr()),
                PCWSTR(class_name.as_ptr()),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                HWND::default(),
                None,
                hinstance,
                None,
            ) else {
                diagnostics::log_error(
                    "system-event",
                    "Failed to create hidden top-level system event listener window",
                );
                return;
            };

            if let Err(err) = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) {
                diagnostics::log_warn(
                    "system-event",
                    &format!("WTSRegisterSessionNotification failed: {err}"),
                );
            } else {
                diagnostics::log_info(
                    "system-event",
                    "System event listener started (DWM/Display/Power/Session/TaskbarCreated)",
                );
            }

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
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
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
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
            } else if msg == WM_LBUTTONUP && DOUBLE_CLICK_HIDE_ENABLED.load(Ordering::Relaxed) {
                let info = &*(lparam.0 as *const MSLLHOOKSTRUCT);
                let pt = info.pt;
                let hwnd_under = WindowFromPoint(pt);
                if !hwnd_under.0.is_null() {
                    let mut cls_buf = [0u16; 64];
                    let len = GetClassNameW(hwnd_under, &mut cls_buf) as usize;
                    let cls_name = String::from_utf16_lossy(&cls_buf[..len]);

                    let is_blank_desktop = if cls_name == "SysListView32" {
                        // Only treat as blank desktop click when no native icon is selected
                        SendMessageW(hwnd_under, LVM_GETSELECTEDCOUNT, WPARAM(0), LPARAM(0)).0 == 0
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

/// Execute one synchronous transparency + desktop-layer recovery pass on the main UI thread.
#[cfg_attr(not(windows), allow(dead_code))]
fn run_recovery_pass(
    app: &AppHandle,
    reason: &str,
    refresh_layout: bool,
    restore_native_icons: bool,
) -> Result<(), String> {
    let hit_state = app.state::<HitTestState>();
    if hit_state.rebuilding_overlay.load(Ordering::Acquire) {
        return Ok(());
    }
    let is_bottom = *hit_state
        .always_on_bottom
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let is_elevated = hit_state.elevated_modal.load(Ordering::Acquire);

    let (tx, rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
    let app_clone = app.clone();
    let reason_owned = reason.to_string();

    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            let Some(window) = app_clone.get_webview_window("main") else {
                return Err("overlay main window is missing".to_string());
            };
            #[cfg(windows)]
            {
                if refresh_layout && !is_elevated {
                    win32_impl::setup_desktop_overlay(&window, is_bottom);
                }
                win32_impl::reapply_window_transparency(&app_clone, &window, &reason_owned)?;
            }
            #[cfg(not(windows))]
            {
                let _ = (&window, &reason_owned, is_bottom, is_elevated);
            }
            if refresh_layout {
                let bounds = get_overlay_bounds(&app_clone);
                let _ = app_clone.emit("overlay-bounds-changed", &bounds);
            }
            if restore_native_icons {
                let cfg = crate::rules::load_config(&app_clone);
                if cfg.hide_native_icons {
                    let _ = set_native_icons_visible(false);
                }
            }
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| format!("run_on_main_thread failed: {e}"))?;

    match rx.recv_timeout(Duration::from_secs(3)) {
        Ok(res) => res,
        Err(_) => Err("overlay recovery timed out on main thread".to_string()),
    }
}

/// Schedule a debounced overlay transparency recovery (and optional follow-up pass),
/// escalating to full window rebuild if transparency re-application fails.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn schedule_overlay_recovery(app: &AppHandle, plan: RecoveryPlan) {
    let hit_state = app.state::<HitTestState>();
    let seq = hit_state.recovery_seq.fetch_add(1, Ordering::AcqRel) + 1;
    let seq_ref = Arc::clone(&hit_state.recovery_seq);
    let app_clone = app.clone();

    std::thread::spawn(move || {
        if plan.initial_delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(plan.initial_delay_ms));
        }
        if seq_ref.load(Ordering::Acquire) != seq {
            return;
        }

        if let Err(err) = run_recovery_pass(
            &app_clone,
            &plan.reason,
            plan.refresh_layout,
            plan.restore_native_icons,
        ) {
            diagnostics::log_error(
                "recovery",
                &format!("Recovery pass failed ({}): {err}", plan.reason),
            );
            if plan.allow_rebuild_fallback {
                rebuild_overlay_window(
                    app_clone,
                    format!("{} recovery failed: {}", plan.reason, err),
                    false,
                );
            }
            return;
        }

        if let Some(follow_up_ms) = plan.follow_up_delay_ms {
            std::thread::sleep(Duration::from_millis(follow_up_ms));
            if seq_ref.load(Ordering::Acquire) != seq {
                return;
            }
            let follow_reason = format!("{} (follow-up)", plan.reason);
            if let Err(err) = run_recovery_pass(
                &app_clone,
                &follow_reason,
                plan.refresh_layout,
                false,
            ) {
                diagnostics::log_error(
                    "recovery",
                    &format!("Follow-up recovery failed ({follow_reason}): {err}"),
                );
                if plan.allow_rebuild_fallback {
                    rebuild_overlay_window(
                        app_clone,
                        format!("{follow_reason} failed: {err}"),
                        false,
                    );
                }
            }
        }
    });
}

struct RebuildFlagReset {
    rebuilding: Arc<AtomicBool>,
    in_progress: Arc<AtomicBool>,
}

impl Drop for RebuildFlagReset {
    fn drop(&mut self) {
        self.rebuilding.store(false, Ordering::Release);
        self.in_progress.store(false, Ordering::Release);
    }
}

/// Safely destroy and recreate the `"main"` desktop overlay window without restoring
/// hidden native desktop icons or breaking the background cursor/Z-order loop.
pub fn rebuild_overlay_window(app: AppHandle, reason: String, force_manual: bool) {
    let hit_state = app.state::<HitTestState>();
    if hit_state
        .rebuild_in_progress
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        diagnostics::log_info(
            "rebuild",
            &format!("Skipped overlay rebuild ({reason}): another rebuild is already running"),
        );
        return;
    }

    let rate_check = {
        let mut limiter = hit_state
            .rebuild_limiter
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        limiter.try_acquire(Instant::now(), force_manual)
    };
    if let Err(kind) = rate_check {
        hit_state.rebuild_in_progress.store(false, Ordering::Release);
        diagnostics::log_warn(
            "rebuild",
            &format!("Suppressed automatic overlay rebuild ({reason}): {kind}"),
        );
        return;
    }

    hit_state.rebuilding_overlay.store(true, Ordering::Release);
    let guard = RebuildFlagReset {
        rebuilding: Arc::clone(&hit_state.rebuilding_overlay),
        in_progress: Arc::clone(&hit_state.rebuild_in_progress),
    };

    std::thread::spawn(move || {
        let _guard = guard;
        diagnostics::log_warn(
            "rebuild",
            &format!("Starting overlay window rebuild (manual={force_manual}): {reason}"),
        );

        let hit_state = app.state::<HitTestState>();
        let always_on_bottom = *hit_state
            .always_on_bottom
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        if let Some(old_win) = app.get_webview_window("main") {
            if let Err(err) = old_win.destroy() {
                diagnostics::log_warn(
                    "rebuild",
                    &format!("Failed to destroy old main window cleanly: {err}"),
                );
            }
            for _ in 0..40 {
                if app.get_webview_window("main").is_none() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
        }

        if app.get_webview_window("main").is_some() {
            diagnostics::log_error(
                "rebuild",
                "Old main window did not release label within 2s; aborting rebuild",
            );
            return;
        }

        let build_res = WebviewWindowBuilder::new(
            &app,
            "main",
            WebviewUrl::App("index.html".into()),
        )
        .title("DesktopFencesOverlay")
        .transparent(true)
        .decorations(false)
        .always_on_bottom(always_on_bottom)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .shadow(false)
        .fullscreen(false)
        .inner_size(1280.0, 720.0)
        .build();

        let new_window = match build_res {
            Ok(w) => w,
            Err(err) => {
                diagnostics::log_error(
                    "rebuild",
                    &format!("Failed to rebuild main overlay window: {err}"),
                );
                return;
            }
        };

        if let Ok(mut rects) = hit_state.rects.lock() {
            rects.clear();
        }
        if let Ok(mut modal) = hit_state.modal_open.lock() {
            *modal = false;
        }
        hit_state.elevated_modal.store(false, Ordering::Release);
        hit_state.native_drag_active.store(false, Ordering::Release);

        let (tx, rx) = std::sync::mpsc::sync_channel::<()>(1);
        let app_clone = app.clone();
        let win_clone = new_window.clone();
        let _ = app.run_on_main_thread(move || {
            #[cfg(windows)]
            {
                win32_impl::setup_desktop_overlay(&win_clone, always_on_bottom);
                if let Err(err) =
                    win32_impl::reapply_window_transparency(&app_clone, &win_clone, "rebuild")
                {
                    diagnostics::log_warn(
                        "rebuild",
                        &format!("Post-rebuild transparency reapply reported error: {err}"),
                    );
                }
                win32_impl::attach_webview_health_monitor(&app_clone, &win_clone);
            }
            let _ = win_clone.show();
            let bounds = get_overlay_bounds(&app_clone);
            let _ = app_clone.emit("overlay-bounds-changed", &bounds);
            let _ = tx.send(());
        });
        let _ = rx.recv_timeout(Duration::from_secs(3));

        let cfg = crate::rules::load_config(&app);
        if cfg.hide_native_icons {
            let _ = set_native_icons_visible(false);
        }

        let new_gen = hit_state.overlay_generation.fetch_add(1, Ordering::AcqRel) + 1;
        diagnostics::log_info(
            "rebuild",
            &format!("Overlay window rebuilt successfully (generation={new_gen})"),
        );
    });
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
    #[cfg(not(windows))]
    let _ = window;

    *state
        .always_on_bottom
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = always_on_bottom;
    set_double_click_hide_enabled(double_click_hide);

    #[cfg(windows)]
    {
        win32_impl::setup_desktop_overlay(&window, always_on_bottom);
        if let Err(err) = win32_impl::reapply_window_transparency(app, &window, "startup") {
            diagnostics::log_warn(
                "startup",
                &format!("Initial transparency setup returned warning: {err}"),
            );
        }
        win32_impl::attach_webview_health_monitor(app, &window);
        win32_impl::start_system_event_listener(app.clone());
        if !crate::fs_ops::isolated_dev() {
            win32_impl::start_desktop_double_click_hook(app.clone());
        }
    }

    #[cfg(windows)]
    let rects = Arc::clone(&state.rects);
    let modal_open = Arc::clone(&state.modal_open);
    let enabled = Arc::clone(&state.click_through_enabled);
    let native_drag_active = Arc::clone(&state.native_drag_active);
    let rebuilding_overlay = Arc::clone(&state.rebuilding_overlay);
    let overlay_generation = Arc::clone(&state.overlay_generation);
    #[cfg(windows)]
    let bottom_flag = Arc::clone(&state.always_on_bottom);
    #[cfg(windows)]
    let elevated_modal = Arc::clone(&state.elevated_modal);
    let app_handle_for_loop = app.clone();

    std::thread::spawn(move || {
        let mut last_ignored: Option<bool> = None;
        let mut seen_generation = overlay_generation.load(Ordering::Acquire);
        #[cfg(windows)]
        let mut last_fg: isize = 0;
        #[cfg(windows)]
        let mut z_tick: u32 = 0;
        #[cfg(windows)]
        let mut last_layout: Option<win32_impl::VirtualDesktopLayout> =
            Some(win32_impl::get_virtual_desktop_layout());
        #[cfg(windows)]
        let initial_dwm_pid = win32_impl::find_current_session_dwm_pid();
        #[cfg(windows)]
        {
            diagnostics::log_info(
                "dwm",
                &format!("Initial session dwm.exe PID: {:?}", initial_dwm_pid),
            );
        }
        #[cfg(windows)]
        let mut dwm_tracker = DwmPidTracker::new(initial_dwm_pid);
        #[cfg(windows)]
        let z_pending = Arc::new(AtomicBool::new(false));
        #[cfg(windows)]
        let restore_pending = Arc::new(AtomicBool::new(false));

        loop {
            std::thread::sleep(Duration::from_millis(35));

            if rebuilding_overlay.load(Ordering::Acquire) {
                last_ignored = None;
                continue;
            }

            let cur_gen = overlay_generation.load(Ordering::Acquire);
            if cur_gen != seen_generation {
                seen_generation = cur_gen;
                last_ignored = None;
                #[cfg(windows)]
                {
                    last_fg = 0;
                }
            }

            let Some(window) = app_handle_for_loop.get_webview_window("main") else {
                continue;
            };

            #[cfg(windows)]
            {
                let is_bottom = *bottom_flag.lock().unwrap_or_else(|e| e.into_inner());
                if win32_impl::is_overlay_hidden_or_iconic(&window)
                    && !restore_pending.swap(true, Ordering::AcqRel)
                {
                    let app_clone = app_handle_for_loop.clone();
                    let win_clone = window.clone();
                    let pending_clone = Arc::clone(&restore_pending);
                    let res = app_handle_for_loop.run_on_main_thread(move || {
                        win32_impl::setup_desktop_overlay(&win_clone, is_bottom);
                        let _ = win32_impl::reapply_window_transparency(
                            &app_clone,
                            &win_clone,
                            "hidden_or_iconic",
                        );
                        pending_clone.store(false, Ordering::Release);
                    });
                    if res.is_err() {
                        restore_pending.store(false, Ordering::Release);
                    }
                }
                z_tick = z_tick.wrapping_add(1);
                if z_tick % 35 == 0 && win32_impl::check_layout_changed(&mut last_layout) {
                    diagnostics::log_info("display", "Virtual desktop monitor layout changed");
                    let app_clone = app_handle_for_loop.clone();
                    let win_clone = window.clone();
                    let _ = app_handle_for_loop.run_on_main_thread(move || {
                        win32_impl::setup_desktop_overlay(&win_clone, is_bottom);
                        if let Err(err) = win32_impl::reapply_window_transparency(
                            &app_clone,
                            &win_clone,
                            "layout_changed",
                        ) {
                            diagnostics::log_error(
                                "display",
                                &format!("Transparency reapply after layout change failed: {err}"),
                            );
                            rebuild_overlay_window(
                                app_clone.clone(),
                                format!("layout_changed transparency failed: {err}"),
                                false,
                            );
                        }
                        let bounds = get_overlay_bounds(&app_clone);
                        let _ = app_clone.emit("overlay-bounds-changed", &bounds);
                    });
                }
                // Poll current session's dwm.exe PID every ~2.45s to detect DWM crashes/restarts
                if z_tick % 70 == 0 {
                    if let Some((old_pid, new_pid)) =
                        dwm_tracker.observe(win32_impl::find_current_session_dwm_pid())
                    {
                        diagnostics::log_warn(
                            "dwm",
                            &format!(
                                "Detected dwm.exe restart in current session: PID {old_pid} -> {new_pid}"
                            ),
                        );
                        schedule_overlay_recovery(
                            &app_handle_for_loop,
                            RecoveryPlan {
                                reason: format!("dwm.exe PID changed ({old_pid}->{new_pid})"),
                                initial_delay_ms: 450,
                                follow_up_delay_ms: Some(1800),
                                refresh_layout: true,
                                restore_native_icons: false,
                                allow_rebuild_fallback: true,
                            },
                        );
                    }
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
    if crate::fs_ops::isolated_dev() {
        return Ok(());
    }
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
    *state
        .always_on_bottom
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = bottom;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_bottom(bottom);
        #[cfg(windows)]
        win32_impl::set_window_bottom(&window, bottom);
    }
}

pub fn restore_overlay(app: &AppHandle, bottom: bool) {
    diagnostics::log_info("manual", "User triggered overlay refresh");
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        {
            win32_impl::setup_desktop_overlay(&window, bottom);
            if let Err(err) =
                win32_impl::reapply_window_transparency(app, &window, "manual_refresh")
            {
                diagnostics::log_error(
                    "manual",
                    &format!("Manual overlay transparency refresh failed: {err}"),
                );
                rebuild_overlay_window(
                    app.clone(),
                    format!("manual refresh failed: {err}"),
                    true,
                );
                return;
            }
        }
        #[cfg(not(windows))]
        {
            let _ = bottom;
        }
        let _ = window.show();
        let bounds = get_overlay_bounds(app);
        let _ = app.emit("overlay-bounds-changed", &bounds);
    } else {
        rebuild_overlay_window(app.clone(), "manual refresh with missing main window".into(), true);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dwm_pid_tracker_detects_direct_and_interrupted_restart() {
        let mut tracker = DwmPidTracker::new(Some(1000));
        assert_eq!(tracker.observe(Some(1000)), None);
        // Temporary absence during crash should not lose previous PID
        assert_eq!(tracker.observe(None), None);
        assert_eq!(tracker.observe(Some(2048)), Some((1000, 2048)));
        assert_eq!(tracker.observe(Some(2048)), None);
        // Direct PID transition without None gap
        assert_eq!(tracker.observe(Some(4096)), Some((2048, 4096)));
    }

    #[test]
    fn dwm_pid_tracker_handles_late_initial_pid() {
        let mut tracker = DwmPidTracker::new(None);
        assert_eq!(tracker.observe(None), None);
        assert_eq!(tracker.observe(Some(500)), None);
        assert_eq!(tracker.observe(Some(600)), Some((500, 600)));
    }

    #[test]
    fn rebuild_rate_limiter_enforces_cooldown_and_window() {
        let start = Instant::now();
        let mut limiter =
            RebuildRateLimiter::new(Duration::from_secs(15), Duration::from_secs(300), 2);

        assert!(limiter.try_acquire(start, false).is_ok());
        // Within cooldown
        assert_eq!(
            limiter.try_acquire(start + Duration::from_secs(5), false),
            Err("cooldown")
        );
        // Manual rebuild bypasses cooldown
        assert!(limiter
            .try_acquire(start + Duration::from_secs(5), true)
            .is_ok());
        // Automatic rebuild now hits window limit (2 recorded within 300s)
        assert_eq!(
            limiter.try_acquire(start + Duration::from_secs(30), false),
            Err("rate_limited")
        );
        // After window expires, automatic rebuild is allowed again
        assert!(limiter
            .try_acquire(start + Duration::from_secs(310), false)
            .is_ok());
    }
}
