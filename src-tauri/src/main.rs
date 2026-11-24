#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use catalog::error::AppError;
fn bridge_job_events(app: &tauri::AppHandle, cat: &Catalog, jobs: &JobManager) {
    use tauri::Emitter;
    use tokio::sync::broadcast::error::{RecvError, TryRecvError};

    let mut changed = jobs.subscribe();
    let mut thumbnails = cat.subscribe_thumbnails();
    let app = app.clone();
    let job_app = app.clone();
    tauri::async_runtime::spawn(async move {
        while changed.changed().await.is_ok() {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            changed.borrow_and_update();
            let _ = job_app.emit("jobs-changed", ());
        }
    });
    tauri::async_runtime::spawn(async move {
        loop {
            let mut ids = std::collections::HashSet::new();
            let mut refresh = false;
            match thumbnails.recv().await {
                Ok(id) => { ids.insert(id); }
                Err(RecvError::Lagged(_)) => refresh = true,
                Err(RecvError::Closed) => break,
            }
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            for _ in 0..4096 {
                match thumbnails.try_recv() {
                    Ok(id) => { ids.insert(id); }
                    Err(TryRecvError::Lagged(_)) => refresh = true,
                    Err(TryRecvError::Empty | TryRecvError::Closed) => break,
                }
            }
            let ids: Vec<_> = ids.into_iter().collect();
            let _ = app.emit("assets-changed", serde_json::json!({ "ids": ids, "refresh": refresh }));
        }
    });
}

fn command_error(error: impl Into<anyhow::Error>) -> AppError {
    AppError::from(error.into())
}

mod clipboard_capture;
mod plugin_host;
mod plugin_runtime;
mod screenshot_capture;
mod tray;
mod autostart;
#[tauri::command]
async fn prepare_screen_capture(
    cat: State<'_, SharedCatalog>,
    window: tauri::WebviewWindow,
) -> Result<catalog::screenshot::ScreenDraft, AppError> {
    screenshot_capture::prepare(&cat, window)
        .await
        .map_err(command_error)
}
/// 環境設定 → スクリーンショット → 自動的に「Screenshot」タグを追加.
/// The image is already saved and listed, so a failure here is only a warning.
async fn tag_capture(cat: &Catalog, jobs: &JobManager, saved: &catalog::capture::SavedCapture) {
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
/// アプリメニューの「終了」。✕はトレイへ隠すだけなので、こちらで本当に終える。
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}
#[tauri::command]
async fn discard_screen_capture(id: String) {
    screenshot_capture::discard(&id).await;
}
#[tauri::command]
async fn save_screen_capture(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    rect: catalog::screenshot::CaptureRect,
    path: String,
) -> Result<catalog::capture::SavedCapture, AppError> {
    let saved = screenshot_capture::save(&cat, &id, rect, std::path::Path::new(&path))
        .await
        .map_err(command_error)?;
    tag_capture(&cat, &jobs, &saved).await;
    if let Err(error) = jobs.submit(JobRequest::Changes {
        paths: vec![saved.path.clone()],
    }) {
        jobs.warning(format!("撮影画像の生成: {error}"));
    }
    Ok(saved)
}
#[tauri::command]
async fn pending_capture_records(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<catalog::capture::PendingCapture>, AppError> {
    cat.pending_capture_records().await.map_err(command_error)
}
#[tauri::command]
async fn retry_capture_record(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    key: String,
    confirm_legacy: bool,
) -> Result<catalog::capture::SavedCapture, AppError> {
    let saved = cat
        .retry_capture_record(&key, confirm_legacy)
        .await
        .map_err(command_error)?;
    if let Err(error) = jobs.submit(JobRequest::Changes {
        paths: vec![saved.path.clone()],
    }) {
        jobs.warning(format!("収集画像の生成: {error}"));
    }
    Ok(saved)
}
#[tauri::command]
async fn forget_capture_record(cat: State<'_, SharedCatalog>, key: String) -> Result<(), AppError> {
    cat.forget_capture_record(&key).await.map_err(command_error)
}
#[tauri::command]
async fn choose_capture_destination(
    app: tauri::AppHandle,
    filename: String,
) -> Result<Option<String>, AppError> {
    clipboard_capture::destination(app, filename)
        .await
        .map_err(command_error)
}
mod collector_setup;

#[tauri::command]
async fn prepare_clipboard_capture(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::capture::ClipboardDraft, AppError> {
    clipboard_capture::prepare(&cat)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn discard_clipboard_capture(id: String) {
    clipboard_capture::discard(&id).await;
}
#[tauri::command]
async fn save_clipboard_capture(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    path: String,
) -> Result<catalog::capture::SavedCapture, AppError> {
    let saved = clipboard_capture::save(&cat, &id, std::path::Path::new(&path))
        .await
        .map_err(command_error)?;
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
async fn recover_capture_imports(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
) -> Result<catalog::capture::CaptureRecovery, AppError> {
    let report = cat.recover_captures().await.map_err(command_error)?;
    if !report.paths.is_empty() {
        if let Err(error) = jobs.submit(JobRequest::Changes {
            paths: report.paths.clone(),
        }) {
            jobs.warning(format!("収集画像の生成: {error}"));
        }
    }
    Ok(report)
}

#[tauri::command]
async fn collector_entries(
    cat: State<'_, SharedCatalog>,
    asset_id: Option<String>,
    offset: i64,
) -> Result<catalog::collector::CollectorPage, AppError> {
    cat.collector_entries(asset_id.as_deref(), offset)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn collector_folder(cat: State<'_, SharedCatalog>) -> Result<Option<String>, AppError> {
    Ok(cat
        .collector_folder()
        .await
        .map_err(command_error)?
        .map(|p| p.to_string_lossy().to_string()))
}
#[tauri::command]
async fn set_collector_folder(
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<String, AppError> {
    cat.set_collector_folder(&path).await.map_err(command_error)
}
#[tauri::command]
async fn retry_collector(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    cat.retry_collector(&id).await.map_err(command_error)
}
#[tauri::command]
async fn discard_collector(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    cat.discard_collector(&id).await.map_err(command_error)
}
#[tauri::command]
async fn open_collector_page(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let url = cat.collector_page_url(&id).await.map_err(command_error)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(command_error)
}
/// Opens a link from a Markdown document in the default browser.
#[tauri::command]
fn open_link(app: tauri::AppHandle, url: String) -> Result<(), AppError> {
    use tauri_plugin_opener::OpenerExt;
    let lower = url.to_ascii_lowercase();
    if !(lower.starts_with("https://")
        || lower.starts_with("http://")
        || lower.starts_with("mailto:"))
    {
        return Err(AppError::new(
            catalog::error::ErrorCode::InvalidInput,
            "http・https・mailto のリンクだけを開けます",
        ));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(command_error)
}
#[tauri::command]
async fn setup_browser_collector(
    cat: State<'_, SharedCatalog>,
    uninstall: bool,
) -> Result<String, AppError> {
    collector_setup::setup(&cat.directory, uninstall)
        .await
        .map_err(command_error)
}

use catalog::jobs::{JobInfo, JobManager, JobRequest};
use catalog::linking::{LinkChoice, LinkReview, LinkReviewPage};
use catalog::operations::{OperationPlan, OperationRequest};
#[tauri::command]
async fn annotation_layers(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    offset: i64,
) -> Result<catalog::annotations::AnnotationPage, AppError> {
    cat.annotation_layers(&asset_id, offset)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn annotation_layer(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    id: String,
) -> Result<catalog::annotations::AnnotationLayer, AppError> {
    cat.annotation_layer(&asset_id, &id)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn save_annotation_layer(
    cat: State<'_, SharedCatalog>,
    layer: catalog::annotations::AnnotationLayer,
    accept_source_change: bool,
) -> Result<catalog::annotations::AnnotationLayer, AppError> {
    cat.save_annotation_layer(layer, accept_source_change)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn delete_annotation_layer(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    id: String,
    revision: u32,
) -> Result<(), AppError> {
    cat.delete_annotation_layer(&asset_id, &id, revision)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn clear_preferences(cat: State<'_, SharedCatalog>) -> Result<(), AppError> {
    cat.clear_display_preferences().await.map_err(command_error)
}
#[tauri::command]
async fn ui_state(cat: State<'_, SharedCatalog>, key: String) -> Result<Option<String>, AppError> {
    cat.ui_state(&key).await.map_err(command_error)
}
#[tauri::command]
async fn save_ui_state(
    cat: State<'_, SharedCatalog>,
    key: String,
    value: String,
) -> Result<(), AppError> {
    cat.save_ui_state(&key, &value).await.map_err(command_error)
}
/// What the 環境設定 screen shows. ログイン時に起動 is read from Windows, so
/// it is right even when the Run value was changed elsewhere.
#[tauri::command]
async fn get_settings(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::preferences::AppSettings, AppError> {
    let mut settings = cat.settings().await.map_err(command_error)?;
    settings.general.autostart = autostart::enabled();
    Ok(settings)
}
#[tauri::command]
async fn save_settings(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    settings: catalog::preferences::AppSettings,
) -> Result<catalog::preferences::AppSettings, AppError> {
    // Windows first: when it refuses, nothing is saved.
    if settings.general.autostart != autostart::enabled() {
        autostart::set(settings.general.autostart).map_err(command_error)?;
    }
    let saved = cat.save_settings(settings).await.map_err(command_error)?;
    apply_settings(&app, &saved);
    use tauri::Emitter;
    let _ = app.emit("settings-changed", &saved);
    Ok(saved)
}
/// The settings that the Rust side carries out.
fn apply_settings(app: &tauri::AppHandle, settings: &catalog::preferences::AppSettings) {
    tray::set_close_to_tray(settings.general.close_to_tray);
    for (label, window) in app.webview_windows() {
        if label == "main" || label.starts_with("viewer-") {
            let _ = window.set_zoom(f64::from(settings.general.zoom) / 100.0);
        }
    }
}
#[tauri::command]
async fn get_preferences(
    cat: State<'_, SharedCatalog>,
) -> Result<Option<catalog::preferences::DisplayPreferences>, AppError> {
    cat.display_preferences().await.map_err(command_error)
}
#[tauri::command]
async fn save_preferences(
    cat: State<'_, SharedCatalog>,
    preferences: catalog::preferences::DisplayPreferences,
) -> Result<(), AppError> {
    cat.save_display_preferences(preferences)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn link_review_count(cat: State<'_, SharedCatalog>) -> Result<u32, AppError> {
    cat.link_review_count().await.map_err(command_error)
}
#[tauri::command]
async fn link_reviews(
    cat: State<'_, SharedCatalog>,
    offset: i64,
) -> Result<LinkReviewPage, AppError> {
    cat.link_reviews(offset).await.map_err(command_error)
}
#[tauri::command]
async fn resolve_link_review(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    expected: LinkReview,
    choice: LinkChoice,
) -> Result<catalog::Asset, AppError> {
    let previous_path = expected.previous.asset.path.clone();
    let asset = cat
        .resolve_link_review(expected, choice)
        .await
        .map_err(command_error)?;
    if let Err(error) = jobs.submit(JobRequest::Changes {
        paths: vec![previous_path, asset.path.clone()],
    }) {
        jobs.warning(format!(
            "参照の確認は反映しました。画像の再読込を再試行してください: {error}"
        ));
    }
    Ok(asset)
}
#[tauri::command]
async fn get_asset(cat: State<'_, SharedCatalog>, id: String) -> Result<catalog::Asset, AppError> {
    cat.asset(&id).await.map_err(command_error)
}
#[tauri::command]
async fn open_viewer_window(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    opening: State<'_, tokio::sync::Mutex<()>>,
    asset_id: String,
) -> Result<(), AppError> {
    // On Windows a webview must be built from an async command. Serialize
    // requests so repeated opens cannot race to create the same label.
    let _guard = opening.lock().await;
    let asset = cat.asset(&asset_id).await.map_err(command_error)?;
    if asset.missing
        || !(matches!(
            asset.kind,
            catalog::MediaKind::Font | catalog::MediaKind::Document | catalog::MediaKind::Sheet
        ) || asset.path.to_ascii_lowercase().ends_with(".pdf"))
    {
        return Err(command_error(anyhow::anyhow!("このファイルは別ウィンドウで開けません。")));
    }
    let safe_id = asset_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>();
    let label = format!("viewer-{safe_id}");
    if let Some(window) = app.get_webview_window(&label) {
        window.show().map_err(command_error)?;
        window.unminimize().map_err(command_error)?;
        return window.set_focus().map_err(command_error);
    }
    let query = tauri::Url::parse_with_params("http://localhost/", [("viewer", &asset_id)])
        .map_err(command_error)?;
    let page = format!("index.html?{}", query.query().unwrap_or_default());
    let mut builder = tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App(page.into()))
        .title(&asset.name)
        .inner_size(960.0, 800.0)
        .decorations(false)
        .shadow(true)
        .theme(Some(tauri::Theme::Dark))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    let runtime = app.state::<plugin_runtime::SharedRuntime>();
    if let Some(dir) = runtime.webview_data.lock().unwrap().clone() {
        builder = builder.data_directory(dir);
    }
    let window = builder.build().map_err(command_error)?;
    if let Ok(settings) = cat.settings().await {
        let _ = window.set_zoom(f64::from(settings.general.zoom) / 100.0);
    }
    Ok(())
}
#[tauri::command]
async fn asset_palette(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Vec<catalog::colors::PaletteColor>, AppError> {
    cat.asset_palette(&id).await.map_err(command_error)
}
#[tauri::command]
async fn plan_operation(
    cat: State<'_, SharedCatalog>,
    request: OperationRequest,
) -> Result<OperationPlan, AppError> {
    cat.plan_operation(request).await.map_err(command_error)
}
#[tauri::command]
async fn execute_operation(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
) -> Result<OperationPlan, AppError> {
    let plan = cat.execute_operation(&id).await.map_err(command_error)?;
    let paths = if plan.kind == "move" || plan.kind == "copy" {
        cat.move_change_paths(&id).await.map_err(command_error)?
    } else {
        plan.items.iter().filter_map(|i| i.target.clone()).collect()
    };
    jobs.submit(JobRequest::Changes { paths })
        .map_err(command_error)?;
    Ok(plan)
}
#[tauri::command]
async fn cancel_operation(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    cat.cancel_operation(&id).await.map_err(command_error)
}
#[tauri::command]
async fn pending_operations(cat: State<'_, SharedCatalog>) -> Result<Vec<OperationPlan>, AppError> {
    cat.pending_operations().await.map_err(command_error)
}
use catalog::selection::{MetadataPatch, Selection, SelectionSummary};
#[tauri::command]
async fn freeze_range(
    cat: State<'_, SharedCatalog>,
    request: SearchRequest,
    anchor_id: String,
    target_id: String,
    add_to: Option<Selection>,
) -> Result<Selection, AppError> {
    let result = cat
        .freeze_range(request, anchor_id, target_id, add_to)
        .await
        .map_err(command_error);
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some() {
        if let Some(delay) = std::env::var("EAGLECLONE_TEST_RANGE_DELAY_MS")
            .ok()
            .and_then(|s| s.parse::<u64>().ok())
        {
            tokio::time::sleep(std::time::Duration::from_millis(delay.min(2000))).await;
        }
    }
    result
}
use catalog::{
    collections::{Collection, CollectionCount},
    duplicates::DuplicateGroup,
    search::{Filter, SearchRequest},
    tag_groups::TagGroup,
};
use catalog::{Catalog, Page, SharedCatalog, Source};
use std::sync::Arc;
use tauri::{Manager, State};
#[tauri::command]
async fn selection_summary(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<SelectionSummary, AppError> {
    cat.selection_summary(&selection)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn selection_formats(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<String>, AppError> {
    cat.selection_formats(&selection)
        .await
        .map_err(command_error)
}

#[tauri::command]
async fn selection_info(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<catalog::selection::SelectionInfo, AppError> {
    cat.selection_info(&selection).await.map_err(command_error)
}

#[tauri::command]
async fn selection_format_ids(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    format: String,
) -> Result<Vec<String>, AppError> {
    cat.selection_format_ids(&selection, &format).await.map_err(command_error)
}

#[tauri::command]
async fn set_selection_tag(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    tag: String,
    add: bool,
) -> Result<Vec<String>, AppError> {
    cat.set_selection_tag(&selection, &tag, add).await.map_err(command_error)
}
#[tauri::command]
async fn selection_preview(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<catalog::Asset>, AppError> {
    cat.selection_preview(selection)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn rate_selection(
    cat: State<'_, SharedCatalog>, selection: Selection, rating: i32,
) -> Result<Vec<Vec<String>>, AppError> {
    cat.rate_selection(selection, rating).await.map_err(command_error)
}
#[tauri::command]
async fn undo_rating(
    cat: State<'_, SharedCatalog>, expected: i32, previous: Vec<Vec<String>>,
) -> Result<u32, AppError> {
    cat.undo_rating(expected, previous).await.map_err(command_error)
}
#[tauri::command]
async fn update_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    patch: MetadataPatch,
) -> Result<u32, AppError> {
    cat.update_selection(selection, patch)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn trash_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<Vec<String>, AppError> {
    cat.trash_selection(selection).await.map_err(command_error)
}
#[tauri::command]
async fn restore_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<u32, AppError> {
    cat.restore_selection(selection)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn purge_selection(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<u32, AppError> {
    cat.purge_selection(selection).await.map_err(command_error)
}
#[tauri::command]
async fn empty_trash(cat: State<'_, SharedCatalog>) -> Result<u32, AppError> {
    cat.empty_trash().await.map_err(command_error)
}
#[tauri::command]
async fn rename_tag(
    cat: State<'_, SharedCatalog>,
    from: String,
    to: String,
) -> Result<u32, AppError> {
    cat.rename_tag(from, to).await.map_err(command_error)
}
#[tauri::command]
async fn delete_tag(cat: State<'_, SharedCatalog>, name: String) -> Result<u32, AppError> {
    cat.delete_tag(name).await.map_err(command_error)
}
#[tauri::command]
async fn assign_selection(
    cat: State<'_, SharedCatalog>,
    id: String,
    selection: Selection,
    remove: bool,
) -> Result<u32, AppError> {
    cat.assign_selection(id, selection, remove)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn leave_inbox(cat: State<'_, SharedCatalog>, selection: Selection) -> Result<u32, AppError> {
    cat.leave_inbox(selection).await.map_err(command_error)
}
#[tauri::command]
async fn font_info(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::fonts::FontInfo, AppError> {
    cat.font_info(&id).await.map_err(command_error)
}
#[tauri::command]
async fn audio_info(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::audio::AudioInfo, AppError> {
    cat.audio_info(&id).await.map_err(command_error)
}
#[tauri::command]
async fn audio_waveform(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Vec<u8>, AppError> {
    cat.audio_waveform(&id).await.map_err(command_error)
}
#[tauri::command]
async fn create_subfolder(
    cat: State<'_, SharedCatalog>,
    parent: String,
    name: String,
    unique_name: Option<bool>,
) -> Result<catalog::navigation::FolderEntry, AppError> {
    cat.create_subfolder_with_numbering(parent, name, unique_name.unwrap_or(false))
        .await
        .map_err(command_error)
}
/// Renames a real folder, then lets the library follow it (as for a folder
/// renamed in Explorer) before returning, so the lists show the new paths.
#[tauri::command]
async fn rename_folder(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    path: String,
    name: String,
) -> Result<String, AppError> {
    let renamed = cat
        .rename_folder(path.clone(), name)
        .await
        .map_err(command_error)?;
    if renamed == path {
        return Ok(renamed);
    }
    let id = jobs
        .submit(JobRequest::Changes {
            paths: vec![path, renamed.clone()],
        })
        .map_err(command_error)?;
    // Large folders keep following in the background after this.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    while std::time::Instant::now() < deadline {
        let done = jobs
            .list()
            .into_iter()
            .find(|job| job.id == id)
            .is_none_or(|job| job.state.terminal());
        if done {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    Ok(renamed)
}
#[tauri::command]
async fn selection_paths(
    cat: State<'_, SharedCatalog>,
    selection: Selection,
) -> Result<String, AppError> {
    cat.selection_paths(selection).await.map_err(command_error)
}
#[tauri::command]
async fn write_file_clipboard(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    selection: Option<Selection>,
    folder: Option<String>,
    cut: bool,
) -> Result<catalog::file_clipboard::FileClipboard, AppError> {
    let paths = if let Some(folder) = folder {
        let folder = cat.validated_folder(folder).await.map_err(command_error)?;
        vec![folder.to_string_lossy().into_owned()]
    } else if let Some(selection) = selection {
        cat.selection_paths(selection).await.map_err(command_error)?
            .lines().filter(|path| !path.is_empty()).map(str::to_owned).collect()
    } else {
        Vec::new()
    };
    let shell: Vec<_> = paths.iter().map(|path| shell_path(path)).collect();
    let owner = window.hwnd().map_err(command_error)?.0 as usize;
    let sequence = tokio::task::spawn_blocking(move || catalog::file_clipboard::write(owner, &shell, cut))
        .await.map_err(command_error)?.map_err(command_error)?;
    Ok(catalog::file_clipboard::FileClipboard { paths, cut, image: false, sequence })
}
#[tauri::command]
async fn read_file_clipboard() -> Result<catalog::file_clipboard::FileClipboard, AppError> {
    tokio::task::spawn_blocking(catalog::file_clipboard::read)
        .await.map_err(command_error)?.map_err(command_error)
}
#[tauri::command]
fn file_clipboard_sequence() -> u32 {
    catalog::file_clipboard::sequence()
}
#[tauri::command]
async fn clear_file_cut(window: tauri::WebviewWindow, sequence: u32) -> Result<(), AppError> {
    let owner = window.hwnd().map_err(command_error)?.0 as usize;
    tokio::task::spawn_blocking(move || catalog::file_clipboard::clear_cut(owner, sequence))
        .await.map_err(command_error)?.map_err(command_error)
}
#[tauri::command]
async fn undo_file_paste(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
) -> Result<(), AppError> {
    let paths = cat.undo_paste(&id).await.map_err(command_error)?;
    jobs.submit(JobRequest::Changes { paths }).map_err(command_error)?;
    Ok(())
}
#[tauri::command]
async fn paste_registered_files(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    paths: Vec<String>,
    collection_id: Option<String>,
) -> Result<(), AppError> {
    let (asset_ids, paths) = cat.clipboard_membership(paths).await.map_err(command_error)?;
    if let Some(id) = collection_id.as_ref().filter(|_| !asset_ids.is_empty()) {
        cat.assign_collection(id.clone(), asset_ids, false).await.map_err(command_error)?;
    }
    if !paths.is_empty() {
        let request = match collection_id {
            Some(collection_id) => JobRequest::RegisterToCollection { paths, collection_id },
            None => JobRequest::Register { paths },
        };
        jobs.submit(request).map_err(command_error)?;
    }
    Ok(())
}
/// Paths as Explorer and other apps expect them (no `\?\` prefix).
fn shell_path(path: &str) -> std::path::PathBuf {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}").into();
    }
    path.strip_prefix(r"\\?\").unwrap_or(path).into()
}
/// Hands the selected files to the OS as a file drag, so they can be dropped
/// into Explorer, a browser, an editor and so on. Runs while the mouse button
/// is still held; the drop target decides whether it copies or links.
#[tauri::command]
async fn start_file_drag(
    window: tauri::WebviewWindow,
    cat: State<'_, SharedCatalog>,
    selection: Selection,
    primary: String,
) -> Result<usize, AppError> {
    let paths: Vec<std::path::PathBuf> = cat
        .selection_paths(selection)
        .await
        .map_err(command_error)?
        .split("\r\n")
        .filter(|p| !p.is_empty())
        .map(shell_path)
        .filter(|p| p.is_file())
        .collect();
    if paths.is_empty() {
        return Err(command_error(anyhow::anyhow!(
            "ドラッグできるファイルがありません（元のファイルが見つかりません）"
        )));
    }
    let count = paths.len();
    // Tests never start a real OS drag: it would drop wherever the actual
    // mouse cursor is. They read the paths that would have been dragged.
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if let Some(dir) = std::env::var_os("EAGLECLONE_TEST_DATA_DIR") {
        use std::io::Write;
        use tauri::Emitter;
        // One drag per line, paths separated by tabs.
        let line: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into()).collect();
        let mut log = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(std::path::Path::new(&dir).join("file-drags.log"))
            .map_err(command_error)?;
        writeln!(log, "{}", line.join("\t")).map_err(command_error)?;
        let _ = window.emit("file-drag-end", true);
        return Ok(count);
    }
    let thumbnail = cat
        .asset(&primary)
        .await
        .ok()
        .and_then(|a| a.thumbnail)
        .filter(|t| std::path::Path::new(t).is_file());
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            use tauri::Emitter;
            let image = match thumbnail {
                Some(t) => drag::Image::File(t.into()),
                None => drag::Image::Raw(vec![]),
            };
            let done = target.clone();
            let started = drag::start_drag(
                &target,
                drag::DragItem::Files(paths),
                image,
                move |result, _| {
                    let _ = done.emit("file-drag-end", matches!(result, drag::DragResult::Dropped));
                },
                drag::Options::default(),
            );
            if let Err(error) = started {
                let _ = target.emit("file-drag-end", false);
                eprintln!("ファイルのドラッグを開始できません: {error}");
            }
        })
        .map_err(command_error)?;
    Ok(count)
}
#[tauri::command]
async fn open_folder(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<(), AppError> {
    let path = cat.validated_folder(path).await.map_err(command_error)?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(command_error)
}
#[tauri::command]
async fn list_folders(
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<Vec<catalog::navigation::FolderEntry>, AppError> {
    cat.folders(path).await.map_err(command_error)
}
#[tauri::command]
async fn list_tags(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<catalog::navigation::TagEntry>, AppError> {
    cat.tags().await.map_err(command_error)
}
#[tauri::command]
async fn navigation_folders(cat: State<'_, SharedCatalog>) -> Result<Vec<String>, AppError> {
    cat.navigation_folders().await.map_err(command_error)
}
#[tauri::command]
async fn related_tags(
    cat: State<'_, SharedCatalog>,
    tags: Vec<String>,
) -> Result<Vec<String>, AppError> {
    cat.related_tags(tags, 12).await.map_err(command_error)
}
use tauri_plugin_opener::OpenerExt;
#[tauri::command]
async fn preview_info(
    cat: State<'_, SharedCatalog>,
    id: String,
    animate: bool,
    page: Option<u32>,
) -> Result<catalog::preview::PreviewInfo, AppError> {
    cat.preview_page_info(&id, animate, page.unwrap_or(0))
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn open_asset(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    id: String,
    reveal: bool,
) -> Result<(), AppError> {
    let path = cat.validated_source(&id).await.map_err(command_error)?;
    if reveal {
        app.opener().reveal_item_in_dir(path).map_err(command_error)
    } else {
        app.opener()
            .open_path(path.to_string_lossy().to_string(), None::<&str>)
            .map_err(command_error)?;
        cat.mark_used(&id).await.map_err(command_error)
    }
}
#[tauri::command]
async fn mark_used(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    cat.mark_used(&id).await.map_err(command_error)
}
#[tauri::command]
async fn tag_groups(cat: State<'_, SharedCatalog>) -> Result<Vec<TagGroup>, AppError> {
    cat.tag_groups().await.map_err(command_error)
}
#[tauri::command]
async fn save_tag_group(
    cat: State<'_, SharedCatalog>,
    group: TagGroup,
) -> Result<TagGroup, AppError> {
    cat.save_tag_group(group).await.map_err(command_error)
}
#[tauri::command]
async fn reorder_tag_groups(
    cat: State<'_, SharedCatalog>,
    ids: Vec<String>,
) -> Result<(), AppError> {
    cat.reorder_tag_groups(ids).await.map_err(command_error)
}
#[tauri::command]
async fn tag_favorites(cat: State<'_, SharedCatalog>) -> Result<Vec<String>, AppError> {
    cat.tag_favorites().await.map_err(command_error)
}
#[tauri::command]
async fn set_tag_favorite(
    cat: State<'_, SharedCatalog>,
    tags: Vec<String>,
    favorite: bool,
) -> Result<(), AppError> {
    cat.set_tag_favorite(tags, favorite)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn delete_tag_group(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    cat.delete_tag_group(id).await.map_err(command_error)
}
#[tauri::command]
async fn assign_tag_group(
    cat: State<'_, SharedCatalog>,
    id: String,
    tags: Vec<String>,
    remove: bool,
) -> Result<(), AppError> {
    cat.assign_tag_group(id, tags, remove)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn read_text_file(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::text_files::TextFile, AppError> {
    cat.read_text(&id).await.map_err(command_error)
}
#[tauri::command]
async fn list_document_backups(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Vec<catalog::text_files::DocumentBackup>, AppError> {
    cat.document_backups(&id).await.map_err(command_error)
}
#[tauri::command]
async fn restore_document_backup(
    cat: State<'_, SharedCatalog>,
    id: String,
    version: String,
    revision: String,
) -> Result<String, AppError> {
    cat.restore_document_backup(&id, &version, &revision).await.map_err(command_error)
}
#[tauri::command]
async fn write_text_file(
    cat: State<'_, SharedCatalog>,
    id: String,
    text: String,
    revision: Option<String>,
) -> Result<String, AppError> {
    cat.write_text(&id, text, revision)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn resolve_document_refs(
    cat: State<'_, SharedCatalog>,
    id: String,
    refs: Vec<catalog::links::DocumentRef>,
) -> Result<Vec<Option<catalog::links::LinkedAsset>>, AppError> {
    cat.resolve_document_refs(&id, refs)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn sheet_open(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::sheets::SheetBook, AppError> {
    cat.sheet_open(&id).await.map_err(command_error)
}
#[tauri::command]
async fn sheet_cells(
    cat: State<'_, SharedCatalog>,
    session: String,
    range: catalog::sheets::CellRange,
) -> Result<Vec<catalog::sheets::SheetCell>, AppError> {
    cat.sheet_cells(&session, range)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn sheet_set(
    cat: State<'_, SharedCatalog>,
    session: String,
    sheet: u32,
    edits: Vec<catalog::sheets::CellEdit>,
) -> Result<Vec<catalog::sheets::SheetInfo>, AppError> {
    cat.sheet_set(&session, sheet, edits)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn sheet_restructure(
    cat: State<'_, SharedCatalog>,
    session: String,
    change: catalog::sheets::Structure,
) -> Result<Vec<catalog::sheets::SheetInfo>, AppError> {
    cat.sheet_restructure(&session, change)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn sheet_save(
    cat: State<'_, SharedCatalog>,
    session: String,
    force: bool,
) -> Result<String, AppError> {
    cat.sheet_save(&session, force).await.map_err(command_error)
}
#[tauri::command]
fn sheet_close(cat: State<'_, SharedCatalog>, session: String) {
    cat.sheet_close(&session)
}
#[tauri::command]
async fn cache_stats(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::cache::CacheStats, AppError> {
    cat.cache_stats().await.map_err(command_error)
}
#[tauri::command]
async fn clear_cache(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::cache::CacheStats, AppError> {
    cat.maintain_cache(0).await.map_err(command_error)
}
#[tauri::command]
fn list_jobs(jobs: State<'_, Arc<JobManager>>) -> Vec<JobInfo> {
    jobs.list()
}
#[tauri::command]
fn reveal_job_failure(
    app: tauri::AppHandle, jobs: State<'_, Arc<JobManager>>, id: String, index: usize,
) -> Result<(), AppError> {
    let path = jobs.list().into_iter().find(|job| job.id == id)
        .and_then(|job| job.failures.into_iter().nth(index))
        .filter(|failure| !failure.path.is_empty())
        .map(|failure| std::path::PathBuf::from(failure.path))
        .ok_or_else(|| command_error(anyhow::anyhow!("処理に失敗したファイルが見つかりません")))?;
    if path.exists() {
        app.opener().reveal_item_in_dir(path).map_err(command_error)
    } else {
        let parent = path.ancestors().skip(1).find(|parent| parent.is_dir())
            .ok_or_else(|| command_error(anyhow::anyhow!("ファイルの場所が見つかりません")))?;
        app.opener().open_path(parent.to_string_lossy().to_string(), None::<&str>)
            .map_err(command_error)
    }
}
#[tauri::command]
fn cancel_job(jobs: State<'_, Arc<JobManager>>, id: String) -> Result<(), AppError> {
    jobs.cancel(&id).map_err(command_error)
}
#[tauri::command]
fn retry_job(jobs: State<'_, Arc<JobManager>>, id: String) -> Result<String, AppError> {
    jobs.retry(&id).map_err(command_error)
}
#[tauri::command]
fn retry_asset_thumbnail(jobs: State<'_, Arc<JobManager>>, id: String) -> Result<String, AppError> {
    jobs.submit(JobRequest::Refresh { ids: vec![id] }).map_err(command_error)
}
#[tauri::command]
async fn prioritize_assets(
    jobs: State<'_, Arc<JobManager>>,
    ids: Vec<String>,
) -> Result<(), AppError> {
    jobs.prioritize(ids).await.map_err(command_error)
}
#[tauri::command]
fn duplicate_result(
    jobs: State<'_, Arc<JobManager>>,
    id: String,
) -> Result<Vec<DuplicateGroup>, AppError> {
    jobs.duplicate_result(&id).map_err(command_error)
}
#[tauri::command]
fn recent_duplicates(jobs: State<'_, Arc<JobManager>>, id: String) -> Vec<catalog::Asset> {
    jobs.recent_duplicates(&id)
}
#[tauri::command]
fn duplicate_page(
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    offset: u32,
) -> Result<catalog::duplicates::DuplicatePage, AppError> {
    jobs.duplicate_page(&id, offset).map_err(command_error)
}
#[tauri::command]
async fn search_assets(
    cat: State<'_, SharedCatalog>,
    request: SearchRequest,
    known_total: Option<i64>,
) -> Result<Page, AppError> {
    cat.search_with_total(request, known_total).await.map_err(command_error)
}
#[tauri::command]
async fn thumbnail_updates(
    cat: State<'_, SharedCatalog>,
    ids: Vec<String>,
) -> Result<Vec<catalog::search::ThumbnailUpdate>, AppError> {
    cat.thumbnail_updates(ids).await.map_err(command_error)
}
#[tauri::command]
async fn collections(cat: State<'_, SharedCatalog>) -> Result<Vec<Collection>, AppError> {
    cat.collections().await.map_err(command_error)
}
#[tauri::command]
async fn collection_counts(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<CollectionCount>, AppError> {
    cat.collection_counts().await.map_err(command_error)
}
#[tauri::command]
async fn count_assets(cat: State<'_, SharedCatalog>, filter: Filter) -> Result<i64, AppError> {
    cat.count(&filter).await.map_err(command_error)
}
#[tauri::command]
async fn asset_collections(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
) -> Result<Vec<Collection>, AppError> {
    cat.asset_collections(&asset_id)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn save_collection(
    cat: State<'_, SharedCatalog>,
    collection: Collection,
    unique_name: Option<bool>,
) -> Result<Collection, AppError> {
    cat.save_collection_with_numbering(collection, unique_name.unwrap_or(false))
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn rename_collection(
    cat: State<'_, SharedCatalog>,
    id: String,
    name: String,
) -> Result<(), AppError> {
    cat.rename_collection(id, name).await.map_err(command_error)
}
#[tauri::command]
async fn assign_collection(
    cat: State<'_, SharedCatalog>,
    id: String,
    asset_ids: Vec<String>,
    remove: bool,
) -> Result<(), AppError> {
    cat.assign_collection(id, asset_ids, remove)
        .await
        .map_err(command_error)
}
#[tauri::command]
async fn delete_collection(cat: State<'_, SharedCatalog>, id: String) -> Result<(), AppError> {
    cat.delete_collection(id).await.map_err(command_error)
}
#[tauri::command]
fn find_duplicates(jobs: State<'_, Arc<JobManager>>) -> Result<String, AppError> {
    jobs.submit(JobRequest::Duplicates).map_err(command_error)
}
#[tauri::command]
async fn query_assets(
    cat: State<'_, SharedCatalog>,
    text: String,
    offset: i64,
    source: Option<String>,
) -> Result<Page, AppError> {
    cat.query(text, offset, source).await.map_err(command_error)
}
#[tauri::command]
async fn sources(cat: State<'_, SharedCatalog>) -> Result<Vec<Source>, AppError> {
    cat.sources().await.map_err(command_error)
}
#[tauri::command]
async fn register_sources(
    jobs: State<'_, Arc<JobManager>>,
    paths: Vec<String>,
    collection_id: Option<String>,
) -> Result<String, AppError> {
    let request = match collection_id {
        Some(collection_id) => JobRequest::RegisterToCollection { paths, collection_id },
        None => JobRequest::Register { paths },
    };
    jobs.submit(request).map_err(command_error)
}
#[tauri::command]
async fn source_removal(
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<catalog::sources::SourceRemoval, AppError> {
    cat.source_removal(&path).await.map_err(command_error)
}
#[tauri::command]
async fn remove_source(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    path: String,
) -> Result<u32, AppError> {
    // A scan in progress could register the folder's files again.
    let scanning = jobs.list().iter().any(|job| {
        !job.state.terminal()
            && matches!(
                job.kind,
                catalog::jobs::JobKind::Register
                    | catalog::jobs::JobKind::Rescan
                    | catalog::jobs::JobKind::Changes
            )
    });
    if scanning {
        return Err(AppError::new(
            catalog::error::ErrorCode::Busy,
            "フォルダの読み込み中は参照元を外せません。完了してからもう一度お試しください",
        ));
    }
    let removed = cat.remove_source(&path).await.map_err(command_error)?;
    use tauri::Emitter;
    let _ = app.emit("assets-changed", serde_json::json!({ "ids": [], "refresh": true }));
    Ok(removed)
}
#[tauri::command]
fn rescan(jobs: State<'_, Arc<JobManager>>) -> Result<String, AppError> {
    jobs.submit(JobRequest::Rescan).map_err(command_error)
}
#[tauri::command]
async fn update_metadata(
    cat: State<'_, SharedCatalog>,
    id: String,
    name: String,
    tags: String,
    note: String,
    rating: i64,
) -> Result<(), AppError> {
    cat.update(id, name, tags, note, rating)
        .await
        .map_err(command_error)
}
/// Plugin windows may call `plugin_call` and nothing else of the app.
fn guard_plugins(
    handler: impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    move |invoke| {
        if plugin_runtime::is_plugin_label(invoke.message.webview_ref().label())
            && invoke.message.command() != "plugin_call"
        {
            invoke
                .resolver
                .reject("プラグインはこの操作を呼び出せません");
            return true;
        }
        handler(invoke)
    }
}
fn main() {
    #[cfg(any(debug_assertions, feature = "test-support"))]
    let started_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut context = tauri::generate_context!();
    // The `devtools` feature is for plugins being developed (see
    // `open_plugin_devtools`); the app's own window keeps them to debug builds.
    // Started by Windows at sign-in (ログイン時に自動的に起動する): wait in the tray.
    let hidden = std::env::args().any(|arg| arg == autostart::HIDDEN_ARG);
    for window in &mut context.config_mut().app.windows {
        window.devtools = Some(cfg!(debug_assertions));
        if hidden {
            window.visible = false;
        }
    }
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some() {
        // The single-instance lock is named after the identifier: a test run
        // gets its own, so the user's app resting in the tray does not take
        // over its launches (and the WebView data stays apart too).
        context.config_mut().identifier = "local.eagleclone.desktop.test".into();
        for window in &mut context.config_mut().app.windows {
            window.create = false;
            if std::env::var_os("EAGLECLONE_CAPTURE_PERF").is_some() {
                window.width = std::env::var("EAGLECLONE_TEST_WIDTH")
                    .ok()
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|n| n.is_finite())
                    .unwrap_or(1920.)
                    .clamp(720., 8192.);
                window.height = std::env::var("EAGLECLONE_TEST_HEIGHT")
                    .ok()
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|n| n.is_finite())
                    .unwrap_or(1080.)
                    .clamp(480., 8192.);
            }
        }
    }
    tauri::Builder::default()
        // Starting the app again brings the window back, also from the tray.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| tray::show(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("plugin", |context, request| {
            plugin_runtime::serve(context.app_handle(), &request)
        })
        .on_window_event(|window, event| match event {
            // Plugin services run in hidden windows: the main window going away ends the app.
            tauri::WindowEvent::Destroyed if window.label() == "main" => window.app_handle().exit(0),
            // ✕ hides the main window to the tray; the tray menu quits.
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => tray::on_close(window, api),
            tauri::WindowEvent::CloseRequested { api, .. } => plugin_runtime::on_close(window, api),
            _ => {}
        })
        .register_asynchronous_uri_scheme_protocol("media", |context, request, responder| {
            let cat = context
                .app_handle()
                .state::<SharedCatalog>()
                .inner()
                .clone();
            tauri::async_runtime::spawn(async move {
                let id = request.uri().path().trim_start_matches('/');
                let animate = !request
                    .uri()
                    .query()
                    .unwrap_or("")
                    .split('&')
                    .any(|p| p == "animate=0");
                let page = request.uri().query().unwrap_or("").split('&')
                    .find_map(|p| p.strip_prefix("page="))
                    .map(|p| p.parse::<u32>()).transpose();
                let page = match page {
                    Ok(p) => p.unwrap_or(0),
                    Err(_) => {
                        responder.respond(tauri::http::Response::builder().status(400).body(vec![]).unwrap());
                        return;
                    }
                };
                let range = request
                    .headers()
                    .get("range")
                    .and_then(|h| h.to_str().ok())
                    .map(str::to_owned);
                let origin = request
                    .headers()
                    .get("origin")
                    .and_then(|h| h.to_str().ok())
                    .filter(|s| {
                        [
                            "http://tauri.localhost",
                            "https://tauri.localhost",
                            "http://127.0.0.1:1420",
                        ]
                        .contains(s)
                    })
                    .map(str::to_owned);
                if request.method() == tauri::http::Method::OPTIONS {
                    let mut response = tauri::http::Response::builder()
                        .status(if origin.is_some() { 204 } else { 403 })
                        .header("Allow", "GET, HEAD, OPTIONS")
                        .header("Vary", "Origin");
                    if let Some(origin) = origin {
                        response = response
                            .header("Access-Control-Allow-Origin", origin)
                            .header("Access-Control-Allow-Methods", "GET, HEAD")
                            .header("Access-Control-Allow-Headers", "Range")
                            .header("Access-Control-Max-Age", "600");
                    }
                    responder.respond(response.body(vec![]).unwrap());
                    return;
                }
                if request.method() != tauri::http::Method::GET
                    && request.method() != tauri::http::Method::HEAD
                {
                    responder.respond(
                        tauri::http::Response::builder()
                            .status(405)
                            .header("Allow", "GET, HEAD, OPTIONS")
                            .body(vec![])
                            .unwrap(),
                    );
                    return;
                }
                let original_pdf=request.uri().query().unwrap_or("").split('&').any(|p|p=="pdf=1");
                let result = if original_pdf { cat.read_pdf_request(id,range,request.method()==tauri::http::Method::HEAD).await } else { cat
                    .read_media_page_request(
                        id,
                        animate,
                        range,
                        request.method() == tauri::http::Method::HEAD,
                        page,
                    )
                    .await };
                let mut response = match result {
                    Ok(media) => {
                        let mut response = tauri::http::Response::builder()
                            .status(media.status)
                            .header("Content-Type", media.content_type)
                            .header("Content-Length", media.content_length.to_string())
                            .header("Accept-Ranges", "bytes")
                            .header(
                                "Access-Control-Expose-Headers",
                                "Content-Range, Content-Length, Accept-Ranges",
                            )
                            .header("Cache-Control", "no-store")
                            .header("X-Content-Type-Options", "nosniff");
                        if let Some(range) = media.content_range {
                            response = response.header("Content-Range", range);
                        }
                        response
                            .body(if request.method() == tauri::http::Method::HEAD {
                                vec![]
                            } else {
                                media.data
                            })
                            .unwrap()
                    }
                    Err(error) => tauri::http::Response::builder()
                        .status(404)
                        .header("Content-Type", "text/plain; charset=utf-8")
                        .header("X-Content-Type-Options", "nosniff")
                        .body(format!("画像を表示できません: {error:#}").into_bytes())
                        .unwrap(),
                };
                if let Some(origin) = origin {
                    response
                        .headers_mut()
                        .insert("Access-Control-Allow-Origin", origin.parse().unwrap());
                }
                responder.respond(response);
                if let Err(error) = cat.maybe_maintain_cache().await {
                    eprintln!("キャッシュ整理: {error:#}");
                }
            });
        })
        .on_page_load(|_webview, _| {
            if _webview.label() != "main" {
                return;
            }
            // WebView2 does not take the keyboard until it is clicked, so keys
            // such as Space did nothing right after start-up.
            let _ = _webview.set_focus();
            #[cfg(any(debug_assertions, feature = "test-support"))]
            if std::env::var_os("EAGLECLONE_CAPTURE_PERF").is_some() {
                let _ = _webview.window().set_focus();
            }
        })
        .setup(move |app| {
            if let Err(error) = tray::setup(app) {
                eprintln!("tray: {error:#}");
            }
            let dir = app.path().app_local_data_dir()?;
            // Keep GUI fixtures separate from a personal library in debug builds.
            #[cfg(any(debug_assertions, feature = "test-support"))]
            let dir = std::env::var_os("EAGLECLONE_TEST_DATA_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(dir);
            let (cat, jobs, watcher) = tauri::async_runtime::block_on(async {
                let cat = Arc::new(Catalog::open(&dir).await?);
                // Browser captures move out of Downloads into ピクチャ\EagleClone
                // (beside the library for isolated test runs) unless the user
                // chose another folder.
                if cat.collector_folder().await?.is_none() {
                    // Release builds must not contain the test override's name.
                    #[cfg(any(debug_assertions, feature = "test-support"))]
                    let isolated = std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some();
                    #[cfg(not(any(debug_assertions, feature = "test-support")))]
                    let isolated = false;
                    let default = if isolated {
                        dir.parent().unwrap_or(&dir).join("Collected")
                    } else {
                        app.path().picture_dir()?.join("EagleClone")
                    };
                    if let Err(error) = cat.set_collector_folder(&default.to_string_lossy()).await {
                        eprintln!("collector folder: {error:#}");
                    }
                }
                let jobs = JobManager::new(cat.clone());
                let watcher = catalog::watch::start(jobs.clone())?;
                Ok::<_, anyhow::Error>((cat, jobs, watcher))
            })?;
            bridge_job_events(app.handle(), &cat, &jobs);
            app.asset_protocol_scope()
                .allow_directory(&cat.cache, true)?;
            std::fs::create_dir_all(cat.directory.join("capture-previews"))?;
            app.asset_protocol_scope().allow_directory(cat.directory.join("capture-previews"), true)?;
            let receiver=cat.clone();
            let collector_jobs=jobs.clone();
            let collector_app=app.handle().clone();
            tauri::async_runtime::spawn(async move {
                match receiver.recover_captures().await {
                    Ok(report) => {
                        for warning in report.warnings { collector_jobs.warning(warning); }
                        if !report.paths.is_empty() {
                            use tauri::Emitter;
                            let _ = collector_app.emit("collector-updated", ());
                            if let Err(error) = collector_jobs.submit(JobRequest::Changes { paths: report.paths }) { collector_jobs.warning(format!("収集画像の生成: {error}")); }
                        }
                    }
                    Err(error) => collector_jobs.warning(format!("収集の復旧: {error:#}")),
                }
                let mut timer=tokio::time::interval(std::time::Duration::from_secs(1));
                loop {
                    timer.tick().await;
                    match receiver.process_collector().await {
                        Ok(batch)=>{
                            for warning in batch.warnings {collector_jobs.warning(warning);}
                            if !batch.paths.is_empty() {
                                use tauri::Emitter;
                                let _=collector_app.emit("collector-updated",batch.paths.len());
                                if let Err(error)=collector_jobs.submit(JobRequest::Changes {paths:batch.paths}) {
                                    collector_jobs.warning(format!("ブラウザー収集は登録済みです。サムネイルは再走査で更新してください: {error}"));
                                }
                            }
                        },
                        Err(error)=>collector_jobs.warning(format!("ブラウザーからの受信: {error:#}")),
                    }
                }
            });
            app.manage(plugin_runtime::Runtime::new(&dir));
            app.manage(plugin_host::load(&dir, &cat)?);
            app.manage(cat);
            app.manage(jobs);
            app.manage(watcher);
            app.manage(tokio::sync::Mutex::new(()));
            #[cfg(any(debug_assertions, feature = "test-support"))]
            if std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some() {
                for window in app.config().app.windows.clone() {
                    let mut builder = tauri::WebviewWindowBuilder::from_config(app, &window)?
                        .data_directory(dir.join("webview"));
                    *app.state::<plugin_runtime::SharedRuntime>().webview_data.lock().unwrap() =
                        Some(dir.join("webview"));
                    if std::env::var_os("EAGLECLONE_CAPTURE_PERF").is_some() {
                        builder = builder.initialization_script(format!(
                            "window.__EAGLE_START_MS={started_at_ms};\n{}",
                            include_str!("perf-init.js")
                        ));
                    }
                    builder.build()?;
                }
            }
            // Zoom and ✕ behaviour from 環境設定, once the main window exists.
            let shared = app.state::<SharedCatalog>().inner().clone();
            match tauri::async_runtime::block_on(shared.settings()) {
                Ok(settings) => apply_settings(app.handle(), &settings),
                Err(error) => eprintln!("settings: {error:#}"),
            }
            // Services start once the main window exists.
            plugin_runtime::sync_pages(app.handle());
            Ok(())
        })
        .invoke_handler(guard_plugins(tauri::generate_handler![
            quit_app,
            prepare_clipboard_capture,
            prepare_screen_capture,
            discard_screen_capture,
            save_screen_capture,
            pending_capture_records,
            retry_capture_record,
            forget_capture_record,
            choose_capture_destination,
            discard_clipboard_capture,
            save_clipboard_capture,
            recover_capture_imports,
            annotation_layers,
            collector_entries,
            collector_folder,
            set_collector_folder,
            retry_collector,
            discard_collector,
            open_collector_page,
            setup_browser_collector,
            annotation_layer,
            save_annotation_layer,
            delete_annotation_layer,
            get_preferences,
            ui_state,
            save_ui_state,
            get_settings,
            save_settings,
            clear_preferences,
            save_preferences,
            query_assets,
            search_assets,
            thumbnail_updates,
            collections,
            collection_counts,
            count_assets,
            asset_collections,
            save_collection,
            rename_collection,
            assign_collection,
            delete_collection,
            find_duplicates,
            sources,
            register_sources,
            source_removal,
            remove_source,
            rescan,
            update_metadata,
            list_jobs,
            cancel_job,
            reveal_job_failure,
            retry_job,
            prioritize_assets,
            retry_asset_thumbnail,
            duplicate_result,
            recent_duplicates,
            duplicate_page,
            get_asset,
            open_viewer_window,
            asset_palette,
            plan_operation,
            execute_operation,
            cancel_operation,
            pending_operations,
            preview_info,
            open_asset,
            mark_used,
            tag_groups,
            save_tag_group,
            delete_tag_group,
            assign_tag_group,
            reorder_tag_groups,
            tag_favorites,
            set_tag_favorite,
            plugin_host::list_plugins,
            plugin_host::set_plugin_enabled,
            plugin_host::set_plugin_pinned,
            plugin_host::install_plugin,
            plugin_host::remove_plugin,
            plugin_host::add_dev_plugin,
            plugin_host::reload_plugins,
            plugin_host::create_plugin_template,
            plugin_runtime::run_plugin,
            plugin_runtime::set_plugin_selection,
            plugin_runtime::set_plugin_location,
            plugin_runtime::plugin_library_changed,
            plugin_runtime::plugin_logs,
            plugin_runtime::open_plugin_devtools,
            plugin_runtime::plugin_call,
            open_link,
            read_text_file,
            write_text_file,
            list_document_backups,
            restore_document_backup,
            resolve_document_refs,
            sheet_open,
            sheet_cells,
            sheet_set,
            sheet_restructure,
            sheet_save,
            sheet_close,
            cache_stats,
            clear_cache,
            selection_summary,
            selection_formats,
            selection_info,
            selection_format_ids,
            set_selection_tag,
            selection_preview,
            update_selection,
            rate_selection,
            undo_rating,
            trash_selection,
            restore_selection,
            purge_selection,
            empty_trash,
            rename_tag,
            delete_tag,
            assign_selection,
            leave_inbox,
            list_folders,
            navigation_folders,
            create_subfolder,
            rename_folder,
            selection_paths,
            write_file_clipboard,
            read_file_clipboard,
            file_clipboard_sequence,
            clear_file_cut,
            undo_file_paste,
            paste_registered_files,
            start_file_drag,
            open_folder,
            font_info,
            audio_info,
            audio_waveform,
            list_tags,
            related_tags,
            freeze_range,
            link_review_count,
            link_reviews,
            resolve_link_review
        ]))
        .run(context)
        .expect("アプリを起動できません");
}
