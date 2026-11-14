//! Running plugins: pages served from `plugin://`, their windows, and the one
//! command they may call (`plugin_call`).
//!
//! Plugin windows are labelled `plugin-…`, and the invoke handler in main.rs
//! lets those call `plugin_call` only. Inspector and viewer panels are
//! sandboxed frames in the main window that cannot call the app at all; the
//! main window relays their requests here, naming the plugin.
use crate::{
    command_error,
    plugin_host::{registry, SharedPlugins},
};
use anyhow::Context;
use catalog::{
    error::AppError,
    plugins::{PluginInfo, PluginPermission, PluginSource},
    selection::Selection,
    SharedCatalog,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// What the main window last told plugins (the selection), and which plugin
/// pages have loaded and can take events.
#[derive(Default)]
pub struct Runtime {
    selection: Mutex<Option<Selection>>,
    /// Per window label: `None` once its page asked for its events
    /// (`ready`), otherwise the events waiting for it.
    inbox: Mutex<HashMap<String, Option<Vec<Value>>>>,
    /// Where webviews keep their data; every window of the app must share it.
    pub webview_data: Mutex<Option<PathBuf>>,
    data: PathBuf,
}
pub type SharedRuntime = Arc<Runtime>;

impl Runtime {
    pub fn new(data: &Path) -> SharedRuntime {
        Arc::new(Self {
            data: data.to_path_buf(),
            ..Default::default()
        })
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Clone, Copy, PartialEq)]
enum Page {
    Window,
    Service,
}

/// Window labels allow letters, digits and `-_:/`, so the `.` of ids becomes `:`.
fn label(page: Page, id: &str) -> String {
    let kind = match page {
        Page::Window => "w",
        Page::Service => "s",
    };
    format!("plugin-{kind}-{}", id.replace('.', ":"))
}
fn from_label(label: &str) -> Option<(Page, String)> {
    let rest = label.strip_prefix("plugin-")?;
    let (kind, id) = rest.split_once('-')?;
    let page = match kind {
        "w" => Page::Window,
        "s" => Page::Service,
        _ => return None,
    };
    Some((page, id.replace(':', ".")))
}
pub fn is_plugin_label(label: &str) -> bool {
    label.starts_with("plugin-")
}

/// Where plugin pages are served from (`plugin://` is spelt like this in WebView2).
#[cfg(windows)]
pub const ORIGIN: &str = "http://plugin.localhost";
#[cfg(not(windows))]
pub const ORIGIN: &str = "plugin://localhost";

const API: &str = include_str!("plugin-api.js");

fn decode(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Serves `/<plugin id>/<file>` from the plugin's folder, and the API script
/// at `/_api/eagleclone.js`. Pages may reach their plugin's files, the
/// library's media and, with the `network` permission, other sites.
pub fn serve(app: &tauri::AppHandle, uri: &tauri::http::Uri) -> tauri::http::Response<Vec<u8>> {
    let respond = |status: u16, kind: &str, body: Vec<u8>, network: bool| {
        let other = if network { " *" } else { "" };
        tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", kind)
            // Panels are sandboxed frames with an opaque origin.
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store")
            .header(
                "Content-Security-Policy",
                format!(
                    "default-src {ORIGIN}; script-src {ORIGIN} 'unsafe-inline'; style-src {ORIGIN} 'unsafe-inline'; \
                     img-src {ORIGIN} data: blob: media: http://media.localhost{other}; \
                     media-src {ORIGIN} media: http://media.localhost{other}; font-src {ORIGIN} data:; \
                     connect-src {ORIGIN} ipc: http://ipc.localhost media: http://media.localhost{other}"
                ),
            )
            .body(body)
            .unwrap()
    };
    let not_found = || respond(404, "text/plain", b"not found".to_vec(), false);
    let Some(path) = decode(uri.path().trim_start_matches('/')) else {
        return not_found();
    };
    let Some((id, relative)) = path.split_once('/') else {
        return not_found();
    };
    if id == "_api" {
        return if relative == "eagleclone.js" {
            respond(200, "text/javascript; charset=utf-8", API.as_bytes().to_vec(), false)
        } else {
            not_found()
        };
    }
    let plugins = app.state::<SharedPlugins>();
    let registry = registry(&plugins);
    let (Some(plugin), Some(file)) = (registry.get(id), registry.resolve(id, relative)) else {
        return not_found();
    };
    let network = plugin.manifest.permissions.contains(&PluginPermission::Network);
    match std::fs::read(&file) {
        Ok(bytes) => respond(200, content_type(&file), bytes, network),
        Err(_) => not_found(),
    }
}

fn page_url(id: &str, entry: &str) -> anyhow::Result<tauri::Url> {
    Ok(tauri::Url::parse(&format!("{ORIGIN}/{id}/{entry}"))?)
}

/// Sends an event to a plugin window, or keeps it until the page is ready.
fn deliver(app: &tauri::AppHandle, label: &str, event: Value) {
    let runtime = app.state::<SharedRuntime>();
    let mut inbox = lock(&runtime.inbox);
    match inbox.entry(label.to_string()).or_insert_with(|| Some(vec![])) {
        Some(waiting) => {
            if waiting.len() < 100 {
                waiting.push(event);
            }
        }
        None => {
            if let Some(window) = app.get_webview_window(label) {
                let _ = window.eval(format!(
                    "window.__eaglecloneReceive && window.__eaglecloneReceive({event})"
                ));
            }
        }
    }
}

/// Opens (or brings forward) a plugin's window or service page.
fn open_page(
    app: &tauri::AppHandle,
    plugin: &PluginInfo,
    page: Page,
    visible: bool,
) -> anyhow::Result<tauri::WebviewWindow> {
    let label = label(page, &plugin.manifest.id);
    if let Some(window) = app.get_webview_window(&label) {
        if visible {
            window.show()?;
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        return Ok(window);
    }
    let (entry, width, height) = match page {
        Page::Window => {
            let window = plugin.manifest.window.as_ref().context("ウィンドウがありません")?;
            (window.entry.clone(), window.width, window.height)
        }
        Page::Service => {
            let service = plugin.manifest.service.as_ref().context("サービスがありません")?;
            (service.entry.clone(), 640, 480)
        }
    };
    let runtime = app.state::<SharedRuntime>().inner().clone();
    lock(&runtime.inbox).insert(label.clone(), Some(vec![]));
    let loading = runtime.clone();
    let mut builder = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::CustomProtocol(page_url(&plugin.manifest.id, &entry)?),
    )
    .title(&plugin.manifest.name)
    .inner_size(width.into(), height.into())
    .visible(visible)
    .devtools(plugin.source == PluginSource::Dev || cfg!(debug_assertions))
    // A page that loads again must ask for its events again.
    .on_page_load(move |window, payload| {
        if payload.event() == tauri::webview::PageLoadEvent::Started {
            let mut inbox = lock(&loading.inbox);
            let state = inbox.entry(window.label().to_string()).or_insert_with(|| Some(vec![]));
            if state.is_none() {
                *state = Some(vec![]);
            }
        }
    })
    // Pages stay inside their plugin.
    .on_navigation(|url| url.as_str().starts_with(ORIGIN) || url.scheme() == "about");
    if let Some(dir) = lock(&runtime.webview_data).clone() {
        builder = builder.data_directory(dir);
    }
    Ok(builder.build()?)
}

/// Starts the services of enabled plugins and closes the pages of plugins
/// that are off or gone.
pub fn sync_pages(app: &tauri::AppHandle) {
    let list = registry(&app.state::<SharedPlugins>()).list();
    for (label, window) in app.webview_windows() {
        let Some((page, id)) = from_label(&label) else {
            continue;
        };
        let keep = list.plugins.iter().any(|p| {
            p.manifest.id == id
                && p.enabled
                && match page {
                    Page::Window => p.manifest.window.is_some(),
                    Page::Service => p.manifest.service.is_some(),
                }
        });
        if !keep {
            let _ = window.destroy();
            lock(&app.state::<SharedRuntime>().inbox).remove(&label);
        }
    }
    for plugin in list.plugins.iter().filter(|p| p.enabled && p.manifest.service.is_some()) {
        if let Err(error) = open_page(app, plugin, Page::Service, false) {
            let _ = app.emit_to(
                "main",
                "plugin-notify",
                json!({"plugin": plugin.manifest.name, "text": format!("サービスを開始できません: {error:#}")}),
            );
        }
    }
}

/// A plugin window was closed by the user: forget its events. A service
/// window only hides, so the service keeps running.
pub fn on_close(window: &tauri::Window, api: &tauri::CloseRequestApi) {
    match from_label(window.label()) {
        Some((Page::Service, _)) => {
            api.prevent_close();
            let _ = window.hide();
        }
        Some((Page::Window, _)) => {
            lock(&window.state::<SharedRuntime>().inbox).remove(window.label());
        }
        None => {}
    }
}

/// Runs a plugin on the selection: its window opens (or its service is
/// told) with a `run` event naming the menu item chosen. Async, because a
/// window made in a synchronous command can hang on Windows.
#[tauri::command]
pub async fn run_plugin(
    app: tauri::AppHandle,
    plugins: State<'_, SharedPlugins>,
    runtime: State<'_, SharedRuntime>,
    id: String,
    menu: Option<String>,
    selection: Option<Selection>,
) -> Result<(), AppError> {
    let plugin = registry(&plugins)
        .get(&id)
        .cloned()
        .filter(|p| p.enabled)
        .ok_or_else(|| command_error(anyhow::anyhow!("プラグインが見つからないか、オフです: {id}")))?;
    if let Some(selection) = selection {
        *lock(&runtime.selection) = Some(selection);
    }
    let page = if plugin.manifest.window.is_some() {
        Page::Window
    } else {
        Page::Service
    };
    let window = open_page(&app, &plugin, page, page == Page::Window).map_err(command_error)?;
    deliver(&app, window.label(), json!({"type": "run", "menu": menu}));
    Ok(())
}

/// The main window tells plugins what is selected.
#[tauri::command]
pub fn set_plugin_selection(app: tauri::AppHandle, runtime: State<'_, SharedRuntime>, selection: Selection) {
    *lock(&runtime.selection) = Some(selection);
    let labels: Vec<String> = app.webview_windows().into_keys().filter(|l| is_plugin_label(l)).collect();
    for label in labels {
        deliver(&app, &label, json!({"type": "selectionChanged"}));
    }
}

/// Opens the developer tools of a plugin's window.
#[tauri::command]
pub fn open_plugin_devtools(app: tauri::AppHandle, id: String) -> Result<(), AppError> {
    for page in [Page::Window, Page::Service] {
        if let Some(window) = app.get_webview_window(&label(page, &id)) {
            let _ = window.show();
            window.open_devtools();
            return Ok(());
        }
    }
    Err(command_error(anyhow::anyhow!("プラグインのウィンドウが開いていません")))
}

fn arg<T: serde::de::DeserializeOwned>(args: &Value, key: &str) -> Result<T, AppError> {
    serde_json::from_value(args.get(key).cloned().unwrap_or(Value::Null))
        .with_context(|| format!("引数 {key} が正しくありません"))
        .map_err(command_error)
}

const MAX_ITEMS: usize = 1000;

fn fail(message: String) -> AppError {
    command_error(anyhow::anyhow!(message))
}

/// The single command plugin pages may call. The caller is its window, or,
/// for panels shown inside the main window, the `plugin` the main window
/// relays for. Each call checks the plugin's permissions.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn plugin_call(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    plugins: State<'_, SharedPlugins>,
    runtime: State<'_, SharedRuntime>,
    cat: State<'_, SharedCatalog>,
    plugin: Option<String>,
    call: String,
    args: Option<Value>,
) -> Result<Value, AppError> {
    let caller = webview.label().to_string();
    let (page, id) = match from_label(&caller) {
        Some((page, id)) => (Some(page), id),
        None if caller == "main" => (None, plugin.ok_or_else(|| fail("plugin がありません".into()))?),
        None => return Err(fail("プラグインからの呼び出しではありません".into())),
    };
    let info = registry(&plugins)
        .get(&id)
        .cloned()
        .filter(|p| p.enabled)
        .ok_or_else(|| fail(format!("プラグインが見つからないか、オフです: {id}")))?;
    let args = args.unwrap_or(Value::Null);
    let need = |permission: PluginPermission| -> Result<(), AppError> {
        if info.manifest.permissions.contains(&permission) {
            return Ok(());
        }
        let name = serde_json::to_value(permission)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_default();
        Err(fail(format!(
            "{} には {name} の権限がありません（plugin.json の permissions）",
            info.manifest.name
        )))
    };
    let cat: &catalog::Catalog = cat.inner();
    let selection = lock(&runtime.selection).clone();
    let selected = || async {
        match &selection {
            Some(selection) => cat.resolve_selection(selection).await.map_err(command_error),
            None => Ok(vec![]),
        }
    };
    let assets = |ids: Vec<String>| async move {
        let mut items = vec![];
        for id in ids.iter().take(MAX_ITEMS) {
            if let Ok(asset) = cat.asset(id).await {
                items.push(asset);
            }
        }
        json!(items)
    };
    let result = match call.as_str() {
        "ready" => {
            if page.is_none() {
                return Ok(json!([]));
            }
            let waiting = lock(&runtime.inbox).insert(caller.clone(), None).flatten();
            json!(waiting.unwrap_or_default())
        }
        "context" => {
            let ids = selected().await?;
            json!({
                "plugin": info.manifest.id,
                "selection": ids.into_iter().take(MAX_ITEMS).collect::<Vec<_>>(),
            })
        }
        "items.selected" => {
            need(PluginPermission::LibraryRead)?;
            assets(selected().await?).await
        }
        "items.get" => {
            need(PluginPermission::LibraryRead)?;
            assets(arg(&args, "ids")?).await
        }
        "items.search" => {
            need(PluginPermission::LibraryRead)?;
            json!(cat.search(arg(&args, "request")?).await.map_err(command_error)?)
        }
        "items.update" => {
            need(PluginPermission::LibraryWrite)?;
            let id: String = arg(&args, "id")?;
            let patch = args.get("patch").cloned().unwrap_or(Value::Null);
            let asset = cat.asset(&id).await.map_err(command_error)?;
            let text = |key: &str, current: &str| {
                patch
                    .get(key)
                    .and_then(|v| v.as_str())
                    .unwrap_or(current)
                    .to_string()
            };
            let tags = match patch.get("tags") {
                Some(Value::Array(tags)) => tags
                    .iter()
                    .filter_map(|t| t.as_str())
                    .collect::<Vec<_>>()
                    .join(","),
                _ => text("tags", &asset.tags),
            };
            let rating = patch
                .get("rating")
                .and_then(Value::as_i64)
                .map(|r| r.clamp(0, 5))
                .unwrap_or(asset.rating);
            cat.update(id.clone(), text("name", &asset.name), tags, text("note", &asset.note), rating)
                .await
                .map_err(command_error)?;
            let _ = app.emit_to("main", "plugin-changed", json!({ "ids": [id] }));
            json!(cat.asset(&id).await.map_err(command_error)?)
        }
        "tags.list" => {
            need(PluginPermission::LibraryRead)?;
            json!(cat.tags().await.map_err(command_error)?)
        }
        "collections.list" => {
            need(PluginPermission::LibraryRead)?;
            json!(cat.collections().await.map_err(command_error)?)
        }
        "ui.notify" => {
            let text: String = arg(&args, "text")?;
            let text: String = text.chars().take(300).collect();
            let _ = app.emit_to("main", "plugin-notify", json!({"plugin": info.manifest.name, "text": text}));
            Value::Null
        }
        "ui.open" => {
            need(PluginPermission::LibraryRead)?;
            let id: String = arg(&args, "id")?;
            let _ = app.emit_to("main", "plugin-open", json!({ "id": id }));
            Value::Null
        }
        "ui.select" => {
            need(PluginPermission::LibraryRead)?;
            let ids: Vec<String> = arg(&args, "ids")?;
            let ids: Vec<String> = ids.into_iter().take(MAX_ITEMS).collect();
            let _ = app.emit_to("main", "plugin-select", json!({ "ids": ids }));
            Value::Null
        }
        "window.show" | "window.hide" | "window.close" | "window.setSize" => {
            let window = page
                .and_then(|_| app.get_webview_window(&caller))
                .ok_or_else(|| fail("ウィンドウのページだけが使えます".into()))?;
            match call.as_str() {
                "window.show" => {
                    window.show().map_err(command_error)?;
                    let _ = window.set_focus();
                }
                "window.hide" => window.hide().map_err(command_error)?,
                "window.close" => window.destroy().map_err(command_error)?,
                _ => {
                    let width: u32 = arg(&args, "width")?;
                    let height: u32 = arg(&args, "height")?;
                    window
                        .set_size(tauri::LogicalSize::new(width.clamp(200, 4000), height.clamp(150, 4000)))
                        .map_err(command_error)?;
                }
            }
            Value::Null
        }
        "storage.get" | "storage.set" => {
            let dir = runtime.data.join("plugin-data");
            let file = dir.join(format!("{id}.json"));
            if call == "storage.get" {
                std::fs::read_to_string(&file)
                    .ok()
                    .and_then(|t| serde_json::from_str(&t).ok())
                    .unwrap_or(Value::Null)
            } else {
                let value = args.get("value").cloned().unwrap_or(Value::Null);
                let text = serde_json::to_string(&value).map_err(command_error)?;
                if text.len() > 1024 * 1024 {
                    return Err(fail("保存できるのは 1MB までです".into()));
                }
                std::fs::create_dir_all(&dir).map_err(command_error)?;
                std::fs::write(&file, text).map_err(command_error)?;
                Value::Null
            }
        }
        _ => return Err(fail(format!("知らない呼び出しです: {call}"))),
    };
    Ok(result)
}
