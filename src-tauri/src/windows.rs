use crate::{plugin_runtime::Runtime as PluginRuntime, sync::lock};
use tauri::{Manager, WebviewWindowBuilder};

/// Every window of the app keeps its webview data in the same folder (the
/// test library's own when running isolated).
pub(crate) fn with_shared_webview_data<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
    runtime: &PluginRuntime,
) -> WebviewWindowBuilder<'a, R, M> {
    match lock(&runtime.webview_data).clone() {
        Some(dir) => builder.data_directory(dir),
        None => builder,
    }
}
