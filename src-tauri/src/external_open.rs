use crate::{
    commands::assets::{create_viewer, open_viewer},
    AppError, SharedCatalog,
};
use catalog::Asset;
use std::{
    collections::VecDeque,
    ffi::OsString,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager, State};

#[derive(Default)]
pub struct ExternalWindows(pub Mutex<std::collections::HashMap<String, String>>);

struct PendingMove {
    request: String,
    send: tokio::sync::oneshot::Sender<bool>,
}

#[derive(Default)]
pub struct ViewerMoves {
    next: std::sync::atomic::AtomicU64,
    pending: Mutex<std::collections::HashMap<String, PendingMove>>,
}

impl ViewerMoves {
    fn begin(&self) -> (String, String, tokio::sync::oneshot::Receiver<bool>) {
        let request = self
            .next
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            .to_string();
        let label = format!("viewer-move-{request}");
        let (send, receive) = tokio::sync::oneshot::channel();
        crate::sync::lock(&self.pending).insert(
            label.clone(),
            PendingMove {
                request: request.clone(),
                send,
            },
        );
        (label, request, receive)
    }

    fn acknowledge(&self, label: &str, request: &str, loaded: bool) {
        let mut pending = crate::sync::lock(&self.pending);
        if pending
            .get(label)
            .is_some_and(|move_request| move_request.request == request)
        {
            if let Some(matched) = pending.remove(label) {
                let _ = matched.send.send(loaded);
            }
        }
    }

    pub fn cancel(&self, label: &str) {
        crate::sync::lock(&self.pending).remove(label);
    }
}

#[tauri::command]
pub async fn move_reader_to_window(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    moves: State<'_, ViewerMoves>,
    id: String,
) -> Result<(), AppError> {
    let source = cat.validated_view_source(&id).await?;
    if !catalog::documents::opens_in_viewer_window(&source) {
        return Err(crate::command_error(anyhow::anyhow!(
            "この形式は別ウィンドウで開けません"
        )));
    }
    let asset = cat.external_viewer_asset(&id).await?;
    let (label, receive) = {
        let opening = app.state::<tokio::sync::Mutex<()>>();
        let _guard = opening.lock().await;
        if app
            .state::<crate::shutdown::Shutdown>()
            .running
            .load(std::sync::atomic::Ordering::Acquire)
        {
            return Err(crate::command_error(anyhow::anyhow!(
                "終了のために保存を確認しています"
            )));
        }
        let (label, request, receive) = moves.begin();
        if let Err(error) = create_viewer(&app, &cat, &asset, &label, Some(&request)).await {
            moves.cancel(&label);
            return Err(error);
        }
        (label, receive)
    };
    let loaded = tokio::time::timeout(std::time::Duration::from_secs(90), receive).await;
    moves.cancel(&label);
    if let Some(window) = app.get_webview_window(&label) {
        if matches!(loaded, Ok(Ok(true))) {
            return Ok(());
        }
        let _ = window.destroy();
    }
    Err(crate::command_error(anyhow::anyhow!(
        "別ウィンドウでファイルを読み込めませんでした"
    )))
}

#[tauri::command]
pub fn ack_reader_window_move(
    window: tauri::WebviewWindow,
    moves: State<'_, ViewerMoves>,
    request: String,
    loaded: bool,
) {
    moves.acknowledge(window.label(), &request, loaded);
}

#[cfg(test)]
mod viewer_move_tests {
    use super::*;
    use tokio::sync::oneshot::error::TryRecvError;

    #[test]
    fn requires_the_matching_window_and_request() {
        let moves = ViewerMoves::default();
        let (first, request, mut receive) = moves.begin();
        let (second, wrong_request, mut other) = moves.begin();
        moves.acknowledge(&second, &request, true);
        moves.acknowledge(&first, &wrong_request, true);
        assert_eq!(receive.try_recv(), Err(TryRecvError::Empty));
        assert_eq!(other.try_recv(), Err(TryRecvError::Empty));
        moves.acknowledge(&first, &request, true);
        assert_eq!(receive.try_recv(), Ok(true));
        moves.cancel(&second);
        assert_eq!(other.try_recv(), Err(TryRecvError::Closed));
    }
}

#[derive(Default)]
pub struct OpenQueue(Mutex<VecDeque<PathBuf>>);

impl OpenQueue {
    pub fn enqueue(&self, args: impl IntoIterator<Item = OsString>, cwd: &Path) -> bool {
        let mut paths = crate::sync::lock(&self.0);
        let start = paths.len();
        for arg in args.into_iter().skip(1) {
            if arg.is_empty() || arg.to_string_lossy().starts_with("--") {
                continue;
            }
            paths.push_back(cwd.join(arg));
        }
        paths.len() != start
    }
}

#[tauri::command]
pub async fn take_external_opens(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    pending: State<'_, OpenQueue>,
) -> Result<Vec<catalog::external::OpenResult>, AppError> {
    if window.label() != "main" {
        return Ok(Vec::new());
    }
    let separate = cat.settings().await?.general.external_separate_window;
    let paths = std::mem::take(&mut *crate::sync::lock(&pending.0));
    use catalog::external::OpenResult;
    let mut opened = Vec::new();
    let requested = !paths.is_empty();
    let mut opened_window = false;
    for path in paths {
        match cat.open_external(&path).await {
            Ok(asset) if separate => match open_viewer(&app, &cat, asset).await {
                Ok(()) => opened_window = true,
                Err(error) => opened.push(OpenResult {
                    asset: None,
                    error: Some(error.message),
                }),
            },
            Ok(asset) => {
                cat.retain_external_view(&asset.id, window.label());
                opened.push(OpenResult {
                    asset: Some(asset),
                    error: None,
                });
            }
            Err(error) => opened.push(OpenResult {
                asset: None,
                error: Some(format!("{}：{error:#}", path.display())),
            }),
        }
    }
    if requested && !opened_window {
        crate::tray::show(&app);
    }
    if requested {
        let _ = app.emit("external-history-changed", ());
    }
    Ok(opened)
}

#[tauri::command]
pub async fn get_viewer_asset(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    windows: State<'_, ExternalWindows>,
    id: String,
) -> Result<Asset, AppError> {
    let current = if id.starts_with("external-") {
        crate::sync::lock(&windows.0).get(window.label()).cloned()
    } else {
        None
    };
    Ok(cat
        .external_viewer_asset(current.as_deref().unwrap_or(&id))
        .await?)
}

#[tauri::command]
pub async fn reopen_external(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    id: String,
    separate: Option<bool>,
) -> Result<Asset, AppError> {
    let asset = cat.reopen_external(&id).await?;
    if !separate.unwrap_or(false) {
        cat.retain_external_view(&asset.id, window.label());
    }
    Ok(asset)
}

#[tauri::command]
pub fn release_external_view(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    id: String,
) {
    cat.release_external_view(&id, window.label());
}

#[tauri::command]
pub async fn forget_external(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    Ok(cat.forget_external(&id).await?)
}

#[tauri::command]
pub async fn import_external(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Asset, AppError> {
    let configured = cat.settings().await?.general.external_import_directory;
    let folder = if configured.is_empty() {
        if crate::associations::isolated() {
            cat.directory
                .parent()
                .unwrap_or(&cat.directory)
                .join("Imported")
        } else {
            app.path()
                .document_dir()
                .map_err(crate::command_error)?
                .join("EagleClone")
                .join("インポート")
        }
    } else {
        let folder = PathBuf::from(configured);
        if !folder.is_absolute() {
            return Err(crate::command_error(anyhow::anyhow!(
                "インポート先には絶対パスを指定してください"
            )));
        }
        folder
    };
    // A history item opens its authorized current version before explicitly importing.
    let id = if id.starts_with("recent-") {
        let asset = cat.reopen_external(&id).await?;
        if !catalog::external::is_external_id(&asset.id) {
            return Ok(asset);
        }
        asset.id
    } else {
        id
    };
    let asset = cat.import_external(&id, &folder).await.map_err(|error| {
        crate::command_error(error.context(
            "インポートを完了できませんでした。原因を解消してから同じファイルで再試行してください",
        ))
    })?;
    let _ = app.emit("external-history-changed", ());
    if let Err(error) = app
        .state::<std::sync::Arc<catalog::jobs::JobManager>>()
        .submit(catalog::jobs::JobRequest::Changes {
            paths: vec![asset.path.clone()],
        })
    {
        eprintln!("インポートしたファイルのプレビュー: {error}");
    }
    Ok(asset)
}

#[tauri::command]
pub async fn external_file_action(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    id: String,
    reveal: bool,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    if !catalog::external::is_external_id(&id) {
        return Err(crate::command_error(anyhow::anyhow!(
            "未登録ファイルを指定してください"
        )));
    }
    let path = cat.validated_view_source(&id).await?;
    if reveal {
        return app
            .opener()
            .reveal_item_in_dir(path)
            .map_err(crate::command_error);
    }
    let owner = window.hwnd().map_err(crate::command_error)?.0 as usize;
    let paths = vec![crate::commands::files::shell_path(&path.to_string_lossy())];
    tokio::task::spawn_blocking(move || catalog::file_clipboard::write(owner, &paths, false))
        .await
        .map_err(crate::command_error)??;
    Ok(())
}
