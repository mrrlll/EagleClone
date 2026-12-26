// The notification-area icon. Closing the main window (✕, Alt+F4) only
// hides it while the icon exists, so the app keeps receiving browser
// captures and watching folders; the icon's menu ends the app.
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, Runtime};

const ID: &str = "main";

pub fn setup<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "EagleClone を開く", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "終了", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut tray = TrayIconBuilder::with_id(ID)
        .tooltip("EagleClone")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show(app),
            "quit" => crate::shutdown::request(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

/// Brings the main window back from the tray, the taskbar or behind others.
pub fn show<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 環境設定 → ✕でタスクトレイに収納する.
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(true);
pub fn set_close_to_tray(value: bool) {
    CLOSE_TO_TRAY.store(value, Ordering::Relaxed);
}

/// ✕ on the main window: hide it instead of quitting. Without an icon to
/// bring it back (the tray could not be made), or when turned off in the
/// settings, the window closes and the app ends as before.
pub fn on_close<R: Runtime>(window: &tauri::Window<R>, api: &tauri::CloseRequestApi) {
    api.prevent_close();
    if CLOSE_TO_TRAY.load(Ordering::Relaxed) && window.app_handle().tray_by_id(ID).is_some() {
        let _ = window.hide();
    } else {
        crate::shutdown::request(window.app_handle());
    }
}
