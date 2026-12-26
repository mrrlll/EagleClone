use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Mutex,
};
use tauri::{Emitter, Manager, Runtime};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Shutdown {
    pub running: AtomicBool,
    pub allowed: AtomicBool,
    sequence: AtomicU32,
    replies: Mutex<HashMap<String, (u32, oneshot::Sender<bool>)>>,
}

pub fn request<R: Runtime>(app: &tauri::AppHandle<R>) {
    let state = app.state::<Shutdown>();
    if state.running.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Shutdown>();
        let token = state.sequence.fetch_add(1, Ordering::Relaxed);
        let opening = app.state::<tokio::sync::Mutex<()>>();
        let lock = opening.lock().await;
        let windows: Vec<_> = app
            .webview_windows()
            .into_iter()
            .filter(|(label, _)| label == "main" || label.starts_with("viewer-"))
            .collect();
        drop(lock);
        let mut replies = Vec::new();
        for (label, _) in &windows {
            let (send, receive) = oneshot::channel();
            crate::sync::lock(&state.replies).insert(label.clone(), (token, send));
            let _ = app.emit_to(label.as_str(), "flush-before-exit", token);
            replies.push((label, receive));
        }
        let mut failed = None;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
        for (label, reply) in replies {
            if !matches!(tokio::time::timeout_at(deadline, reply).await, Ok(Ok(true))) {
                failed.get_or_insert(label);
            }
        }
        crate::sync::lock(&state.replies).clear();
        if let Some(label) = failed {
            for (label, _) in &windows {
                let _ = app.emit_to(label.as_str(), "exit-cancelled", token);
            }
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = app.emit_to(label.as_str(), "exit-save-failed", ());
            }
            state.running.store(false, Ordering::Release);
        } else {
            state.allowed.store(true, Ordering::Release);
            app.exit(0);
        }
    });
}

#[tauri::command]
pub fn confirm_exit_save(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Shutdown>,
    token: u32,
    saved: bool,
) {
    let mut replies = crate::sync::lock(&state.replies);
    if replies
        .get(window.label())
        .is_some_and(|(current, _)| *current == token)
    {
        if let Some((_, reply)) = replies.remove(window.label()) {
            let _ = reply.send(saved);
        }
    }
}
