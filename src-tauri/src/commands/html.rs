use crate::*;
use serde_json::Value;

#[cfg(all(
    windows,
    any(feature = "html-viewer-test", feature = "html-viewer-candidate")
))]
#[path = "html/windows.rs"]
mod windows;

pub(crate) async fn recover_html_sessions(directory: std::path::PathBuf) {
    #[cfg(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    ))]
    windows::recover(directory).await;
    #[cfg(not(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    )))]
    let _ = directory;
}

pub(crate) fn close_html_window(label: &str) {
    #[cfg(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    ))]
    tauri::async_runtime::spawn(windows::stop_window(label.to_owned()));
    #[cfg(not(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    )))]
    let _ = label;
}

#[tauri::command]
pub(crate) fn html_preview_available() -> bool {
    #[cfg(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    ))]
    return windows::available();
    #[cfg(not(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    )))]
    false
}

#[tauri::command]
pub(crate) async fn html_preview(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    operation: String,
    session: Option<String>,
    options: Value,
) -> Result<Value, AppError> {
    #[cfg(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    ))]
    return windows::control(
        window,
        cat.inner().clone(),
        asset_id,
        operation,
        session,
        options,
    )
    .await
    .map_err(command_error);

    #[cfg(not(all(
        windows,
        any(feature = "html-viewer-test", feature = "html-viewer-candidate")
    )))]
    {
        let _ = (window, cat, asset_id, operation, session, options);
        Err(command_error(anyhow::anyhow!(
            "HTML ビューアーは隔離の公開前検証中です。"
        )))
    }
}
