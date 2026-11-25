use crate::*;

#[tauri::command]
pub(crate) async fn prepare_screen_capture(
    cat: State<'_, SharedCatalog>,
    window: tauri::WebviewWindow,
) -> Result<catalog::screenshot::ScreenDraft, AppError> {
    Ok(screenshot_capture::prepare(&cat, window).await?)
}
/// 環境設定 → スクリーンショット → 自動的に「Screenshot」タグを追加.
/// The image is already saved and listed, so a failure here is only a warning.
pub(crate) async fn tag_capture(
    cat: &Catalog,
    jobs: &JobManager,
    saved: &catalog::capture::SavedCapture,
) {
    match cat.settings().await {
        Ok(settings) if settings.capture.auto_tag => {
            let patch = MetadataPatch {
                tags: Some(catalog::selection::TagChange::Add {
                    values: vec!["Screenshot".into()],
                }),
                ..Default::default()
            };
            let selection = Selection::Ids {
                ids: vec![saved.id.clone()],
            };
            if let Err(error) = cat.update_selection(selection, patch).await {
                jobs.warning(format!("「Screenshot」タグを付けられません: {error:#}"));
            }
        }
        Ok(_) => {}
        Err(error) => jobs.warning(format!("設定を読めません: {error:#}")),
    }
}
#[tauri::command]
pub(crate) async fn discard_screen_capture(id: String) {
    screenshot_capture::discard(&id).await;
}
#[tauri::command]
pub(crate) async fn save_screen_capture(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    rect: catalog::screenshot::CaptureRect,
    path: String,
) -> Result<catalog::capture::SavedCapture, AppError> {
    let saved = screenshot_capture::save(&cat, &id, rect, std::path::Path::new(&path)).await?;
    tag_capture(&cat, &jobs, &saved).await;
    if let Err(error) = jobs.submit(JobRequest::Changes {
        paths: vec![saved.path.clone()],
    }) {
        jobs.warning(format!("撮影画像の生成: {error}"));
    }
    Ok(saved)
}
#[tauri::command]
pub(crate) async fn pending_capture_records(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<catalog::capture::PendingCapture>, AppError> {
    Ok(cat.pending_capture_records().await?)
}
#[tauri::command]
pub(crate) async fn retry_capture_record(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    key: String,
    confirm_legacy: bool,
) -> Result<catalog::capture::SavedCapture, AppError> {
    let saved = cat.retry_capture_record(&key, confirm_legacy).await?;
    if let Err(error) = jobs.submit(JobRequest::Changes {
        paths: vec![saved.path.clone()],
    }) {
        jobs.warning(format!("収集画像の生成: {error}"));
    }
    Ok(saved)
}
#[tauri::command]
pub(crate) async fn forget_capture_record(
    cat: State<'_, SharedCatalog>,
    key: String,
) -> Result<(), AppError> {
    Ok(cat.forget_capture_record(&key).await?)
}
#[tauri::command]
pub(crate) async fn choose_capture_destination(
    app: tauri::AppHandle,
    filename: String,
) -> Result<Option<String>, AppError> {
    Ok(clipboard_capture::destination(app, filename).await?)
}
#[tauri::command]
pub(crate) async fn prepare_clipboard_capture(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::capture::ClipboardDraft, AppError> {
    Ok(clipboard_capture::prepare(&cat).await?)
}
#[tauri::command]
pub(crate) async fn discard_clipboard_capture(id: String) {
    clipboard_capture::discard(&id).await;
}
#[tauri::command]
pub(crate) async fn save_clipboard_capture(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    path: String,
) -> Result<catalog::capture::SavedCapture, AppError> {
    let saved = clipboard_capture::save(&cat, &id, std::path::Path::new(&path)).await?;
    tag_capture(&cat, &jobs, &saved).await;
    if let Err(error) = jobs.submit(JobRequest::Changes {
        paths: vec![saved.path.clone()],
    }) {
        jobs.warning(format!(
            "貼り付け画像は登録済みです。サムネイルは再走査で更新してください: {error}"
        ));
    }
    Ok(saved)
}
#[tauri::command]
pub(crate) async fn recover_capture_imports(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
) -> Result<catalog::capture::CaptureRecovery, AppError> {
    let report = cat.recover_captures().await?;
    if !report.paths.is_empty() {
        if let Err(error) = jobs.submit(JobRequest::Changes {
            paths: report.paths.clone(),
        }) {
            jobs.warning(format!("収集画像の生成: {error}"));
        }
    }
    Ok(report)
}
