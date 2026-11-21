//! Running plugins: pages served from `plugin://`, their windows, and the one
//! command they may call (`plugin_call`).
//!
//! Every plugin page runs in a sandboxed frame from the plugin's own origin,
//! so it cannot call the app, reach other plugins' files or share their
//! storage. In a plugin window (labelled `plugin-…`, which the invoke handler
//! in main.rs lets call `plugin_call` only) the frame is inside an outer page
//! of the app's (see `outer_page`) that passes requests to `plugin_call`;
//! inspector and viewer panels are frames in the main window, which relays
//! their requests, naming the plugin.
use crate::{
    command_error,
    plugin_host::{registry, SharedPlugins},
};
use anyhow::Context;
use catalog::{
    error::AppError,
    jobs::{JobManager, JobRequest},
    plugins::{PluginInfo, PluginLog, PluginPermission, PluginSource},
    selection::Selection,
    SharedCatalog,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// What the main window last told plugins (the selection), and which plugin
/// pages have loaded and can take events.
#[derive(Default)]
pub struct Runtime {
    selection: Mutex<Option<Selection>>,
    /// Where the user is browsing, as the main window describes it.
    location: Mutex<Value>,
    /// Per window label: `None` once its page asked for its events
    /// (`ready`), otherwise the events waiting for it.
    inbox: Mutex<HashMap<String, Option<Vec<Value>>>>,
    /// The last lines each plugin logged, for the developer options.
    logs: Mutex<HashMap<String, VecDeque<PluginLog>>>,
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

/// The app's own host for plugins (`plugin://` is spelt like this in
/// WebView2): the outer page of every plugin page (`/_host/<id>/<entry>`)
/// and plugin icons (`/_icon/<id>`). No plugin file is served here.
#[cfg(windows)]
pub const ORIGIN: &str = "http://plugin.localhost";
#[cfg(not(windows))]
pub const ORIGIN: &str = "plugin://localhost";

/// The host name part of a plugin's own origin: stable for its id, and a
/// single plain label whatever the id is spelt with.
fn host_label(id: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in id.bytes() {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    }
    format!("p{hash:016x}")
}

fn is_host_label(label: &str) -> bool {
    label.len() == 17
        && label.starts_with('p')
        && label[1..]
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

const FORGET: &str = r#"<!doctype html><meta charset="utf-8"><script>
try { localStorage.clear(); sessionStorage.clear(); } catch {}
try { indexedDB.databases().then((list) => list.forEach((db) => indexedDB.deleteDatabase(db.name))); } catch {}
try { caches.keys().then((names) => names.forEach((name) => caches.delete(name))); } catch {}
</script>"#;

/// Forgets what a removed plugin kept: its storage file, its log, and the
/// browser storage of its origin (so a plugin installed later with the same
/// id starts afresh).
pub async fn forget_plugin(app: &tauri::AppHandle, id: &str) {
    let runtime = app.state::<SharedRuntime>().inner().clone();
    let _ = std::fs::remove_file(runtime.data.join("plugin-data").join(format!("{id}.json")));
    lock(&runtime.logs).remove(id);
    // Browsers keep a framed page's storage apart for each top-level site,
    // so it is cleared from inside the app's plugin host, as plugin windows
    // show it.
    let Ok(url) = tauri::Url::parse(&format!("{ORIGIN}/_forget/{}", host_label(id))) else {
        return;
    };
    let (done, loaded) = tokio::sync::oneshot::channel();
    let done = Mutex::new(Some(done));
    let mut builder = WebviewWindowBuilder::new(
        app,
        format!("plugin-forget-{}", host_label(id)),
        WebviewUrl::CustomProtocol(url),
    )
    .visible(false)
    .devtools(false)
    .on_navigation(|url| url.path().starts_with("/_forget/"))
    .on_page_load(move |_, payload| {
        if payload.event() == tauri::webview::PageLoadEvent::Finished {
            if let Some(done) = lock(&done).take() {
                let _ = done.send(());
            }
        }
    });
    if let Some(dir) = lock(&runtime.webview_data).clone() {
        builder = builder.data_directory(dir);
    }
    if let Ok(window) = builder.build() {
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), loaded).await;
        // Storage clears as the page runs; give IndexedDB a moment.
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let _ = window.destroy();
    }
}

/// Where a plugin's own files are served: an origin of its own, so plugins
/// cannot read each other's files or share browser storage.
pub fn plugin_origin(id: &str) -> String {
    origin_of_label(&host_label(id))
}
fn origin_of_label(host: &str) -> String {
    if cfg!(windows) {
        format!("http://plugin.{host}.localhost")
    } else {
        format!("plugin://{host}.localhost")
    }
}

fn same_origin(url: &tauri::Url, origin: &str) -> bool {
    tauri::Url::parse(origin).is_ok_and(|origin| {
        url.scheme() == origin.scheme()
            && url.host_str() == origin.host_str()
            && url.port_or_known_default() == origin.port_or_known_default()
    })
}

/// The plugin whose outer page `url` is: the app's plugin host itself (not a
/// look-alike such as `plugin.localhost.example.com`), `/_host/<id>/…`.
pub fn plugin_page_of(url: &tauri::Url) -> Option<String> {
    if !same_origin(url, ORIGIN) {
        return None;
    }
    let mut parts = url.path().trim_start_matches('/').split('/');
    (parts.next() == Some("_host")).then_some(())?;
    parts.next().filter(|id| !id.is_empty()).and_then(decode)
}

/// The pages a plugin window or service shows (the only ones an outer page holds).
fn declares_page(plugin: &PluginInfo, entry: &str) -> bool {
    let m = &plugin.manifest;
    m.window.as_ref().is_some_and(|p| p.entry == entry)
        || m.service.as_ref().is_some_and(|p| p.entry == entry)
}

/// The outer page of a plugin window or service. It holds the plugin's page
/// in a sandboxed frame on the plugin's own origin and passes its requests
/// to `plugin_call` (the window says which plugin), and events to it. The
/// plugin's page cannot reach this page, the app, or anywhere but its own
/// origin, nor take the window elsewhere. (Panels in the main window are
/// frames of their own; WebView2 does not pass a nested frame's requests to
/// the app.)
fn outer_page(src: &str, origin: &str) -> String {
    // JSON strings, safe inside a script element.
    let js = |s: &str| {
        serde_json::to_string(s)
            .unwrap_or_default()
            .replace('<', "\\u003c")
    };
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><title></title><style>html,body{{margin:0;height:100%;overflow:hidden;background:#1f2023}}iframe{{display:block;border:0;width:100%;height:100%;color-scheme:dark}}</style></head><body><script>
(() => {{
  const src = {src}, origin = {origin};
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin allow-modals");
  frame.src = src;
  document.body.append(frame);
  const send = (message) => frame.contentWindow && frame.contentWindow.postMessage(message, origin);
  window.__eaglecloneReceive = (event) => send({{ eagleclone: "event", event }});
  window.addEventListener("message", (e) => {{
    const data = e.data;
    if (e.source !== frame.contentWindow || !data || data.eagleclone !== "call" || typeof data.call !== "string") return;
    window.__TAURI_INTERNALS__.invoke("plugin_call", {{ call: data.call, args: data.args ?? null }}).then(
      (value) => send({{ eagleclone: "result", id: data.id, value }}),
      (error) => send({{ eagleclone: "result", id: data.id, error: String((error && error.message) || error) }}),
    );
  }});
}})();
</script></body></html>"#,
        src = js(src),
        origin = js(origin),
    )
}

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

fn response(status: u16, kind: &str, csp: &str, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Content-Type", kind)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", csp)
        .body(body)
        .unwrap()
}
fn not_found() -> tauri::http::Response<Vec<u8>> {
    response(
        404,
        "text/plain",
        "default-src 'none'",
        b"not found".to_vec(),
    )
}

/// Serves plugins. On the app's host (`plugin.localhost`): outer pages and
/// icons. On a plugin's own host: its files, and the API script at
/// `/_api/eagleclone.js`. A plugin's pages may reach their own origin, the
/// library's files with `library.read` and other sites with `network`; no
/// other plugin can read them (no CORS headers).
pub fn serve(
    app: &tauri::AppHandle,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let mut response = serve_uri(app, request.uri());
    // Panels are frames with an opaque origin, and WebView2 checks their
    // scripts, styles and images as if read across origins. Those requests
    // carry no Origin and their contents stay hidden from the page; a request
    // whose contents a page could read (fetch, from another origin) carries
    // one, and gets no such header, so no plugin reads another's files.
    if !request.headers().contains_key("origin") {
        response.headers_mut().insert(
            "Access-Control-Allow-Origin",
            tauri::http::HeaderValue::from_static("*"),
        );
    }
    response
}
fn serve_uri(app: &tauri::AppHandle, uri: &tauri::http::Uri) -> tauri::http::Response<Vec<u8>> {
    let Some(path) = decode(uri.path().trim_start_matches('/')) else {
        return not_found();
    };
    let host = uri.host().unwrap_or_default();
    let plugins = app.state::<SharedPlugins>();
    let registry = registry(&plugins);
    if host == "localhost" {
        let mut parts = path.splitn(3, '/');
        return match (parts.next(), parts.next(), parts.next()) {
            (Some("_icon"), Some(id), None) => {
                let Some(file) = registry
                    .get(id)
                    .and_then(|p| p.manifest.icon.clone())
                    .and_then(|icon| registry.resolve(id, &icon))
                else {
                    return not_found();
                };
                match std::fs::read(&file) {
                    Ok(bytes) => response(
                        200,
                        content_type(&file),
                        "default-src 'none'; style-src 'unsafe-inline'",
                        bytes,
                    ),
                    Err(_) => not_found(),
                }
            }
            (Some("_forget"), Some(label), None) if is_host_label(label) => {
                let origin = origin_of_label(label);
                response(
                    200,
                    "text/html; charset=utf-8",
                    &format!("default-src 'none'; frame-src {origin}"),
                    format!(
                        r#"<!doctype html><meta charset="utf-8"><iframe sandbox="allow-scripts allow-same-origin" src="{origin}/_api/forget.html"></iframe>"#
                    )
                    .into_bytes(),
                )
            }
            (Some("_host"), Some(id), Some(entry)) => {
                let Some(plugin) = registry
                    .get(id)
                    .filter(|p| p.enabled && declares_page(p, entry))
                else {
                    return not_found();
                };
                let origin = plugin_origin(&plugin.manifest.id);
                let encoded: Vec<String> = entry.split('/').map(encode).collect();
                let query = uri.query().map(|q| format!("?{q}")).unwrap_or_default();
                let src = format!("{origin}/{}{query}", encoded.join("/"));
                response(
                    200,
                    "text/html; charset=utf-8",
                    &format!(
                        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
                         frame-src {origin}; connect-src ipc: http://ipc.localhost; \
                         form-action 'none'; base-uri 'none'"
                    ),
                    outer_page(&src, &origin).into_bytes(),
                )
            }
            _ => not_found(),
        };
    }
    // Clears a plugin's browser storage, on its origin, also once it is gone.
    if path == "_api/forget.html" && host.strip_suffix(".localhost").is_some_and(is_host_label) {
        return response(
            200,
            "text/html; charset=utf-8",
            "default-src 'none'; script-src 'unsafe-inline'",
            FORGET.as_bytes().to_vec(),
        );
    }
    let Some(plugin) = host.strip_suffix(".localhost").and_then(|label| {
        registry
            .list()
            .plugins
            .into_iter()
            .find(|p| p.enabled && host_label(&p.manifest.id) == label)
    }) else {
        return not_found();
    };
    let id = plugin.manifest.id.as_str();
    let own = plugin_origin(id);
    let can = |p| plugin.manifest.permissions.contains(&p);
    let media = if can(PluginPermission::LibraryRead) {
        " media: http://media.localhost"
    } else {
        ""
    };
    let other = if can(PluginPermission::Network) {
        " *"
    } else {
        ""
    };
    let csp = format!(
        "default-src {own}; script-src {own} 'unsafe-inline'; style-src {own} 'unsafe-inline'; \
         img-src {own} data: blob:{media}{other}; media-src {own}{media}{other}; font-src {own} data:; \
         connect-src {own}{media}{other}; frame-src 'none'; form-action 'none'; base-uri 'none'"
    );
    if path == "_api/eagleclone.js" {
        return response(
            200,
            "text/javascript; charset=utf-8",
            &csp,
            API.as_bytes().to_vec(),
        );
    }
    let Some(file) = registry.resolve(id, &path) else {
        return not_found();
    };
    match std::fs::read(&file) {
        Ok(bytes) => response(200, content_type(&file), &csp, bytes),
        Err(_) => not_found(),
    }
}

fn encode(segment: &str) -> String {
    let mut out = String::new();
    for byte in segment.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The outer page of one of a plugin's pages.
fn page_url(id: &str, entry: &str) -> anyhow::Result<tauri::Url> {
    let entry: Vec<String> = entry.split('/').map(encode).collect();
    Ok(tauri::Url::parse(&format!(
        "{ORIGIN}/_host/{}/{}",
        encode(id),
        entry.join("/")
    ))?)
}

/// Sends an event to a plugin window, or keeps it until the page is ready.
fn deliver(app: &tauri::AppHandle, label: &str, event: Value) {
    let runtime = app.state::<SharedRuntime>();
    let mut inbox = lock(&runtime.inbox);
    match inbox
        .entry(label.to_string())
        .or_insert_with(|| Some(vec![]))
    {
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
            let window = plugin
                .manifest
                .window
                .as_ref()
                .context("ウィンドウがありません")?;
            (window.entry.clone(), window.width, window.height)
        }
        Page::Service => {
            let service = plugin
                .manifest
                .service
                .as_ref()
                .context("サービスがありません")?;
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
            let state = inbox
                .entry(window.label().to_string())
                .or_insert_with(|| Some(vec![]));
            if state.is_none() {
                *state = Some(vec![]);
            }
        }
    })
    // Pages stay inside their plugin (its outer page, or its own origin should
    // a frame's navigation be reported too), and open no other windows (a
    // window the app does not make could go anywhere).
    .on_navigation({
        let id = plugin.manifest.id.clone();
        let own = plugin_origin(&id);
        move |url| {
            url.scheme() == "about"
                || plugin_page_of(url).as_deref() == Some(id.as_str())
                || same_origin(url, &own)
        }
    })
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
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
    for plugin in list
        .plugins
        .iter()
        .filter(|p| p.enabled && p.manifest.service.is_some())
    {
        if let Err(error) = open_page(app, plugin, Page::Service, false) {
            let _ = app.emit_to(
                "main",
                "plugin-notify",
                json!({"plugin": plugin.manifest.name, "text": format!("サービスを開始できません: {error:#}")}),
            );
        }
    }
}

/// After plugins were read again (reinstalled, edited): their open windows
/// and services load their current pages, and panels in the main window are
/// made again. `ids` limits this to those plugins.
pub fn reload_pages(app: &tauri::AppHandle, ids: Option<&[String]>) {
    let list = registry(&app.state::<SharedPlugins>()).list();
    for (label, window) in app.webview_windows() {
        let Some((page, id)) = from_label(&label) else {
            continue;
        };
        if ids.is_some_and(|ids| !ids.contains(&id)) {
            continue;
        }
        let Some(plugin) = list.plugins.iter().find(|p| p.manifest.id == id) else {
            continue;
        };
        let entry = match page {
            Page::Window => plugin.manifest.window.as_ref().map(|w| &w.entry),
            Page::Service => plugin.manifest.service.as_ref().map(|s| &s.entry),
        };
        if let Some(url) = entry.and_then(|entry| page_url(&id, entry).ok()) {
            let _ = window.navigate(url);
        }
    }
    let _ = app.emit_to("main", "plugin-reloaded", json!({ "ids": ids }));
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
        .ok_or_else(|| {
            command_error(anyhow::anyhow!(
                "プラグインが見つからないか、オフです: {id}"
            ))
        })?;
    if let Some(selection) = selection {
        *lock(&runtime.selection) = Some(selection);
    }
    // An item marked `background` runs in the service, out of sight.
    let background = menu
        .as_ref()
        .and_then(|menu| plugin.manifest.context_menu.iter().find(|m| &m.id == menu))
        .is_some_and(|m| m.background);
    let page = if plugin.manifest.window.is_some() && !background {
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
pub fn set_plugin_selection(
    app: tauri::AppHandle,
    runtime: State<'_, SharedRuntime>,
    selection: Selection,
) {
    *lock(&runtime.selection) = Some(selection);
    let labels: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|l| is_plugin_label(l))
        .collect();
    for label in labels {
        deliver(&app, &label, json!({"type": "selectionChanged"}));
    }
}

/// The main window tells plugins where the user is browsing:
/// `{ title, view, folder, includeSubfolders, collection, tag }`.
#[tauri::command]
pub fn set_plugin_location(
    app: tauri::AppHandle,
    runtime: State<'_, SharedRuntime>,
    location: Value,
) {
    if !location.is_object() || location.to_string().len() > 64 * 1024 {
        return;
    }
    *lock(&runtime.location) = location;
    let labels: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|l| is_plugin_label(l))
        .collect();
    for label in labels {
        deliver(&app, &label, json!({"type": "locationChanged"}));
    }
}

/// The main window tells plugins that files, tags or folders changed.
#[tauri::command]
pub fn plugin_library_changed(app: tauri::AppHandle) {
    let labels: Vec<String> = app
        .webview_windows()
        .into_keys()
        .filter(|l| is_plugin_label(l))
        .collect();
    for label in labels {
        deliver(&app, &label, json!({"type": "libraryChanged"}));
    }
}

/// What a plugin logged lately (oldest first).
#[tauri::command]
pub fn plugin_logs(runtime: State<'_, SharedRuntime>, id: String) -> Vec<PluginLog> {
    lock(&runtime.logs)
        .get(&id)
        .map(|l| l.iter().cloned().collect())
        .unwrap_or_default()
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
    Err(command_error(anyhow::anyhow!(
        "プラグインのウィンドウが開いていません"
    )))
}

fn arg<T: serde::de::DeserializeOwned>(args: &Value, key: &str) -> Result<T, AppError> {
    serde_json::from_value(args.get(key).cloned().unwrap_or(Value::Null))
        .with_context(|| format!("引数 {key} が正しくありません"))
        .map_err(command_error)
}

const MAX_ITEMS: usize = 1000;
const MAX_LOGS: usize = 300;

/// `items.search` takes the library's own search request, or a simple query:
/// `{ text, tags, formats, kinds, offset }` (all optional, tags all needed).
fn search_request(args: &Value) -> Result<catalog::search::SearchRequest, AppError> {
    if let Some(request) = args.get("request").filter(|r| !r.is_null()) {
        return serde_json::from_value(request.clone()).map_err(command_error);
    }
    let query = args.get("query").cloned().unwrap_or(Value::Null);
    let strings = |key: &str| -> Vec<String> {
        query
            .get(key)
            .and_then(Value::as_array)
            .map(|v| {
                v.iter()
                    .filter_map(|s| s.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    };
    let mut rules = vec![];
    if let Some(text) = query
        .get("text")
        .and_then(Value::as_str)
        .filter(|t| !t.trim().is_empty())
    {
        rules.push(json!({"kind": "text", "value": text}));
    }
    let tags = strings("tags");
    if !tags.is_empty() {
        rules.push(json!({"kind": "tags", "op": "all", "values": tags}));
    }
    let formats: Vec<String> = strings("formats")
        .iter()
        .map(|f| f.to_ascii_lowercase())
        .collect();
    if !formats.is_empty() {
        rules.push(json!({"kind": "formats", "op": "any", "values": formats}));
    }
    let kinds = strings("kinds");
    if !kinds.is_empty() {
        rules.push(json!({"kind": "kinds", "values": kinds}));
    }
    serde_json::from_value(json!({
        "filter": {"kind": "all", "rules": rules},
        "offset": query.get("offset").and_then(Value::as_i64).unwrap_or(0).max(0),
    }))
    .map_err(command_error)
}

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
    jobs: State<'_, Arc<JobManager>>,
    plugin: Option<String>,
    call: String,
    args: Option<Value>,
) -> Result<Value, AppError> {
    let caller = webview.label().to_string();
    let (page, id) = match from_label(&caller) {
        Some((page, id)) => (Some(page), id),
        None if caller == "main" => (
            None,
            plugin.ok_or_else(|| fail("plugin がありません".into()))?,
        ),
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
    // The first files of the selection only: it may be the whole library.
    let selected = || async {
        match &selection {
            Some(selection) => cat
                .selection_head(selection, MAX_ITEMS)
                .await
                .map_err(command_error),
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
            let count = match &selection {
                Some(selection) => {
                    cat.selection_summary(selection)
                        .await
                        .map_err(command_error)?
                        .count
                }
                None => 0,
            };
            json!({
                "plugin": info.manifest.id,
                // Up to MAX_ITEMS ids, and how many there are in all.
                "selection": ids,
                "count": count,
                // Folder paths, collections and tags are the library's.
                "location": if info.manifest.permissions.contains(&PluginPermission::LibraryRead) {
                    lock(&runtime.location).clone()
                } else {
                    Value::Null
                },
                // The app has one (dark) look; pages can follow this.
                "theme": "dark",
            })
        }
        "log" => {
            let level: String = arg(&args, "level")?;
            let text: String = arg(&args, "text")?;
            let level = match level.as_str() {
                "info" | "warn" | "error" => level,
                _ => "log".into(),
            };
            let page = match page {
                Some(Page::Window) => "window",
                Some(Page::Service) => "service",
                None => "panel",
            };
            let line = PluginLog {
                time_ms: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_or(0.0, |d| d.as_millis() as f64),
                level,
                page: page.into(),
                text: text.chars().take(2000).collect(),
            };
            let mut logs = lock(&runtime.logs);
            let lines = logs.entry(id.clone()).or_default();
            if lines.len() >= MAX_LOGS {
                lines.pop_front();
            }
            lines.push_back(line);
            Value::Null
        }
        "items.add" => {
            // Registers files where they are (as dropping them in would).
            need(PluginPermission::LibraryWrite)?;
            let paths: Vec<String> = arg(&args, "paths")?;
            if paths.is_empty() || paths.len() > MAX_ITEMS {
                return Err(fail(format!("追加できるのは 1〜{MAX_ITEMS} 件です")));
            }
            for path in &paths {
                let path = Path::new(path);
                if !path.is_absolute() || !path.is_file() || !cat.supports(path) {
                    return Err(fail(format!(
                        "追加できるのは扱える形式のファイルだけです（絶対パス）: {}",
                        path.display()
                    )));
                }
            }
            json!(jobs
                .submit(JobRequest::Register { paths })
                .map_err(command_error)?)
        }
        "items.selected" => {
            need(PluginPermission::LibraryRead)?;
            assets(selected().await?).await
        }
        "items.readText" => {
            // Text files and SVG: { text, revision, readOnly }.
            need(PluginPermission::LibraryRead)?;
            let id: String = arg(&args, "id")?;
            let file = cat.read_text(&id).await.map_err(command_error)?;
            json!({ "text": file.text, "revision": file.revision, "readOnly": file.read_only })
        }
        "items.writeText" => {
            // Over the original, after a backup copy; refused when the file
            // changed since `revision` was read. Returns the new revision.
            need(PluginPermission::FilesWrite)?;
            let id: String = arg(&args, "id")?;
            let text: String = arg(&args, "text")?;
            let revision: Option<String> = arg(&args, "revision")?;
            let saved = cat
                .write_text(&id, text, revision)
                .await
                .map_err(command_error)?;
            let _ = app.emit_to("main", "plugin-changed", json!({ "ids": [id] }));
            json!(saved)
        }
        "items.exportPng" => {
            // A PNG next to the SVG, registered in the library: { path, job }.
            need(PluginPermission::FilesWrite)?;
            let id: String = arg(&args, "id")?;
            let scale: f32 = arg::<Option<f32>>(&args, "scale")?.unwrap_or(1.0);
            let path = cat
                .export_svg_png(&id, scale)
                .await
                .map_err(command_error)?;
            let path = path.to_string_lossy().into_owned();
            let job = jobs
                .submit(JobRequest::Register {
                    paths: vec![path.clone()],
                })
                .map_err(command_error)?;
            json!({ "path": path, "job": job })
        }
        "clipboard.writeText" => {
            let text: String = arg(&args, "text")?;
            if text.len() > 16 * 1024 * 1024 {
                return Err(fail("コピーできるのは 16MB までです".into()));
            }
            tauri::async_runtime::spawn_blocking(move || {
                catalog::capture::set_clipboard_text(&text)
            })
            .await
            .map_err(command_error)?
            .map_err(command_error)?;
            Value::Null
        }
        "items.get" => {
            need(PluginPermission::LibraryRead)?;
            assets(arg(&args, "ids")?).await
        }
        "items.search" => {
            need(PluginPermission::LibraryRead)?;
            json!(cat
                .search(search_request(&args)?)
                .await
                .map_err(command_error)?)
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
            cat.update(
                id.clone(),
                text("name", &asset.name),
                tags,
                text("note", &asset.note),
                rating,
            )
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
            let _ = app.emit_to(
                "main",
                "plugin-notify",
                json!({"plugin": info.manifest.name, "text": text}),
            );
            Value::Null
        }
        "ui.open" => {
            need(PluginPermission::LibraryRead)?;
            let id: String = arg(&args, "id")?;
            let _ = app.emit_to("main", "plugin-open", json!({ "id": id }));
            Value::Null
        }
        "ui.closeViewer" => {
            // Back to the list from a format's viewer (as Escape in the app).
            let _ = app.emit_to("main", "plugin-close-viewer", Value::Null);
            Value::Null
        }
        "ui.select" => {
            need(PluginPermission::LibraryRead)?;
            let ids: Vec<String> = arg(&args, "ids")?;
            let ids: Vec<String> = ids.into_iter().take(MAX_ITEMS).collect();
            let _ = app.emit_to("main", "plugin-select", json!({ "ids": ids }));
            Value::Null
        }
        "inspector.setFields" => {
            need(PluginPermission::LibraryRead)?;
            let asset_id: String = arg(&args, "assetId")?;
            let Some(selection) = &selection else {
                return Ok(Value::Null);
            };
            let current = cat.selection_head(selection, 2).await.map_err(command_error)?;
            if current.len() != 1 || current[0] != asset_id {
                return Ok(Value::Null);
            }
            #[derive(serde::Deserialize, serde::Serialize)]
            struct Field {
                label: String,
                value: String,
                #[serde(default)]
                copy: bool,
                #[serde(default)]
                search: bool,
            }
            let mut fields: Vec<Field> = arg(&args, "fields")?;
            fields.truncate(16);
            for field in &mut fields {
                field.label = field.label.trim().chars().take(80).collect();
                field.value = field.value.chars().take(512).collect();
            }
            fields.retain(|field| !field.label.is_empty());
            let _ = app.emit_to("main", "plugin-inspector-fields", json!({
                "pluginId": id,
                "assetId": asset_id,
                "fields": fields,
            }));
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
                        .set_size(tauri::LogicalSize::new(
                            width.clamp(200, 4000),
                            height.clamp(150, 4000),
                        ))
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
