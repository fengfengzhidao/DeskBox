use std::sync::mpsc;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

fn focus_search_window_on_main(app: &AppHandle, toggle_if_focused: bool) {
    let Some(win) = app.get_webview_window("search") else {
        return;
    };
    let is_visible = win.is_visible().unwrap_or(false);
    let is_focused = win.is_focused().unwrap_or(false);
    if toggle_if_focused && is_visible && is_focused {
        let _ = win.hide();
        return;
    }

    // Guard against Windows collapsing frameless resizable hidden windows to tiny size
    let scale = win.scale_factor().unwrap_or(1.0);
    if let Ok(size) = win.inner_size() {
        let logical_w = size.width as f64 / scale;
        let logical_h = size.height as f64 / scale;
        if logical_w < 480.0 || logical_h < 320.0 {
            let _ = win.set_size(tauri::LogicalSize::new(680.0, 520.0));
            let _ = win.center();
        }
    }

    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    #[cfg(windows)]
    {
        if let Ok(hwnd) = win.hwnd() {
            unsafe {
                use windows::Win32::Foundation::HWND;
                use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
                let _ = SetForegroundWindow(HWND(hwnd.0));
            }
        }
    }
    let _ = app.emit("search-window-opened", ());
}

pub fn toggle_search_window(app: &AppHandle) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        focus_search_window_on_main(&app_clone, true);
    });
}

pub fn show_search_window(app: &AppHandle) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        focus_search_window_on_main(&app_clone, false);
    });
}

pub fn hide_search_window(app: &AppHandle) {
    let app_clone = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_clone.get_webview_window("search") {
            let _ = win.hide();
        }
    });
}

struct HotkeyCommand {
    enabled: bool,
    shortcut: String,
    reply: mpsc::SyncSender<Result<(), String>>,
}

pub struct GlobalHotkeyState {
    #[cfg(windows)]
    tx: Mutex<Option<(mpsc::Sender<HotkeyCommand>, u32)>>,
    #[cfg(not(windows))]
    _phantom: Mutex<()>,
}

impl Default for GlobalHotkeyState {
    fn default() -> Self {
        Self {
            #[cfg(windows)]
            tx: Mutex::new(None),
            #[cfg(not(windows))]
            _phantom: Mutex::new(()),
        }
    }
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::Threading::GetCurrentThreadId;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
        MOD_SHIFT, MOD_WIN, VK_BACK, VK_DELETE, VK_DOWN, VK_END, VK_ESCAPE, VK_F1, VK_F10,
        VK_F11, VK_F12, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6, VK_F7, VK_F8, VK_F9, VK_HOME,
        VK_INSERT, VK_LEFT, VK_NEXT, VK_OEM_1, VK_OEM_2, VK_OEM_3, VK_OEM_4, VK_OEM_5, VK_OEM_6,
        VK_OEM_7, VK_OEM_COMMA, VK_OEM_MINUS, VK_OEM_PERIOD, VK_OEM_PLUS, VK_PRIOR, VK_RETURN,
        VK_RIGHT, VK_SPACE, VK_TAB, VK_UP,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY,
    };

    const HOTKEY_ID: i32 = 0x4442;
    const WM_UPDATE_HOTKEY: u32 = WM_APP + 101;

    pub fn parse_hotkey(shortcut: &str) -> Result<(HOT_KEY_MODIFIERS, u32), String> {
        let mut mods = MOD_NOREPEAT;
        let mut vk: Option<u32> = None;
        let mut has_modifier = false;

        for raw in shortcut.split('+') {
            let part = raw.trim();
            if part.is_empty() {
                continue;
            }
            match part.to_ascii_lowercase().as_str() {
                "ctrl" | "control" => {
                    mods |= MOD_CONTROL;
                    has_modifier = true;
                }
                "alt" | "option" => {
                    mods |= MOD_ALT;
                    has_modifier = true;
                }
                "shift" => {
                    mods |= MOD_SHIFT;
                    has_modifier = true;
                }
                "win" | "meta" | "super" | "cmd" => {
                    mods |= MOD_WIN;
                    has_modifier = true;
                }
                key => {
                    vk = Some(parse_vk(key)?);
                }
            }
        }

        let key_code = vk.ok_or_else(|| "请包含一个有效的主按键（如 Space、F、S 等）".to_string())?;
        let is_fn_key = key_code >= VK_F1.0 as u32 && key_code <= VK_F12.0 as u32;
        if !has_modifier && !is_fn_key {
            return Err("快捷键必须包含修饰键（Ctrl / Alt / Shift / Win）或使用 F1-F12".to_string());
        }
        Ok((mods, key_code))
    }

    fn parse_vk(key: &str) -> Result<u32, String> {
        if key.len() == 1 {
            let ch = key.chars().next().unwrap().to_ascii_uppercase();
            if ch.is_ascii_alphanumeric() {
                return Ok(ch as u32);
            }
        }
        let code = match key {
            "space" | "spacebar" => VK_SPACE.0 as u32,
            "enter" | "return" => VK_RETURN.0 as u32,
            "tab" => VK_TAB.0 as u32,
            "esc" | "escape" => VK_ESCAPE.0 as u32,
            "backspace" => VK_BACK.0 as u32,
            "delete" | "del" => VK_DELETE.0 as u32,
            "insert" | "ins" => VK_INSERT.0 as u32,
            "home" => VK_HOME.0 as u32,
            "end" => VK_END.0 as u32,
            "pageup" | "pgup" => VK_PRIOR.0 as u32,
            "pagedown" | "pgdn" => VK_NEXT.0 as u32,
            "up" | "arrowup" => VK_UP.0 as u32,
            "down" | "arrowdown" => VK_DOWN.0 as u32,
            "left" | "arrowleft" => VK_LEFT.0 as u32,
            "right" | "arrowright" => VK_RIGHT.0 as u32,
            "f1" => VK_F1.0 as u32,
            "f2" => VK_F2.0 as u32,
            "f3" => VK_F3.0 as u32,
            "f4" => VK_F4.0 as u32,
            "f5" => VK_F5.0 as u32,
            "f6" => VK_F6.0 as u32,
            "f7" => VK_F7.0 as u32,
            "f8" => VK_F8.0 as u32,
            "f9" => VK_F9.0 as u32,
            "f10" => VK_F10.0 as u32,
            "f11" => VK_F11.0 as u32,
            "f12" => VK_F12.0 as u32,
            "`" | "backquote" => VK_OEM_3.0 as u32,
            "-" | "minus" => VK_OEM_MINUS.0 as u32,
            "=" | "equal" => VK_OEM_PLUS.0 as u32,
            "[" | "bracketleft" => VK_OEM_4.0 as u32,
            "]" | "bracketright" => VK_OEM_6.0 as u32,
            "\\" | "backslash" => VK_OEM_5.0 as u32,
            ";" | "semicolon" => VK_OEM_1.0 as u32,
            "'" | "quote" => VK_OEM_7.0 as u32,
            "," | "comma" => VK_OEM_COMMA.0 as u32,
            "." | "period" => VK_OEM_PERIOD.0 as u32,
            "/" | "slash" => VK_OEM_2.0 as u32,
            _ => return Err(format!("不支持的按键: {}", key)),
        };
        Ok(code)
    }

    pub fn init(app: AppHandle, state: &GlobalHotkeyState, enabled: bool, shortcut: String) {
        let (tx, rx) = mpsc::channel::<HotkeyCommand>();
        let (tid_tx, tid_rx) = mpsc::sync_channel::<u32>(1);

        std::thread::spawn(move || unsafe {
            let mut msg = MSG::default();
            // Ensure message queue is created before sending thread id
            let _ = PeekMessageW(&mut msg, HWND(std::ptr::null_mut()), 0, 0, PM_NOREMOVE);
            let tid = GetCurrentThreadId();
            let _ = tid_tx.send(tid);

            let mut registered = false;
            let apply = |en: bool, sc: &str, is_reg: &mut bool| -> Result<(), String> {
                if *is_reg {
                    let _ = UnregisterHotKey(HWND(std::ptr::null_mut()), HOTKEY_ID);
                    *is_reg = false;
                }
                if !en || sc.trim().is_empty() {
                    return Ok(());
                }
                let (mods, vk) = parse_hotkey(sc)?;
                match RegisterHotKey(HWND(std::ptr::null_mut()), HOTKEY_ID, mods, vk) {
                    Ok(_) => {
                        *is_reg = true;
                        Ok(())
                    }
                    Err(_) => Err(format!(
                        "快捷键 {} 已被其他程序占用，请更换其他组合键",
                        sc
                    )),
                }
            };

            let _ = apply(enabled, &shortcut, &mut registered);

            while GetMessageW(&mut msg, HWND(std::ptr::null_mut()), 0, 0).as_bool() {
                if msg.message == WM_HOTKEY && msg.wParam.0 as i32 == HOTKEY_ID {
                    toggle_search_window(&app);
                } else if msg.message == WM_UPDATE_HOTKEY {
                    while let Ok(cmd) = rx.try_recv() {
                        let res = apply(cmd.enabled, &cmd.shortcut, &mut registered);
                        let _ = cmd.reply.send(res);
                    }
                }
            }
        });

        if let Ok(tid) = tid_rx.recv() {
            if let Ok(mut guard) = state.tx.lock() {
                *guard = Some((tx, tid));
            }
        }
    }

    pub fn update(
        state: &GlobalHotkeyState,
        enabled: bool,
        shortcut: String,
    ) -> Result<(), String> {
        let guard = state.tx.lock().map_err(|e| e.to_string())?;
        let Some((tx, tid)) = guard.as_ref() else {
            return Err("快捷键服务尚未初始化".to_string());
        };
        let (reply_tx, reply_rx) = mpsc::sync_channel(1);
        tx.send(HotkeyCommand {
            enabled,
            shortcut,
            reply: reply_tx,
        })
        .map_err(|e| e.to_string())?;
        unsafe {
            let _ = PostThreadMessageW(*tid, WM_UPDATE_HOTKEY, WPARAM(0), LPARAM(0));
        }
        reply_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .map_err(|_| "更新快捷键超时".to_string())?
    }
}

pub fn init_global_hotkey(
    app: AppHandle,
    state: &GlobalHotkeyState,
    enabled: bool,
    shortcut: String,
) {
    #[cfg(windows)]
    win_impl::init(app, state, enabled, shortcut);
    #[cfg(not(windows))]
    {
        let _ = (app, state, enabled, shortcut);
    }
}

pub fn update_global_hotkey(
    state: &GlobalHotkeyState,
    enabled: bool,
    shortcut: String,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        win_impl::update(state, enabled, shortcut)
    }
    #[cfg(not(windows))]
    {
        let _ = (state, enabled, shortcut);
        Ok(())
    }
}
