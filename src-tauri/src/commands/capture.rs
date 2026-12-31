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
                filter: None,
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

fn decode_pdf_image(encoded: &str) -> anyhow::Result<Vec<u8>> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    anyhow::ensure!(
        encoded.len() <= (128 * 1024 * 1024_usize).div_ceil(3) * 4,
        "画像が大きすぎます"
    );
    Ok(STANDARD.decode(encoded)?)
}

#[tauri::command]
pub(crate) async fn copy_pdf_image(
    window: tauri::WebviewWindow,
    clipboard: State<'_, Arc<catalog::file_clipboard::PdfClipboard>>,
    request: u32,
    encoded: String,
) -> Result<bool, AppError> {
    let owner = window.hwnd().map_err(command_error)?.0 as usize;
    let clipboard = clipboard.inner().clone();
    Ok(tokio::task::spawn_blocking(move || {
        clipboard.write_image_if_current(owner, request, &decode_pdf_image(&encoded)?)
    })
    .await
    .map_err(command_error)??)
}

#[tauri::command]
pub(crate) async fn save_pdf_image(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    asset_id: String,
    page: u32,
    number: u32,
    encoded: String,
    jpeg: bool,
    register: bool,
    choose_folder: bool,
) -> Result<Option<catalog::capture::SavedCapture>, AppError> {
    use anyhow::Context;
    use tauri_plugin_dialog::DialogExt;

    let path = cat.validated_source(&asset_id).await?;
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        || page == 0
        || number == 0
    {
        return Err(AppError::new(
            catalog::error::ErrorCode::InvalidInput,
            "PDF画像の指定が不正です",
        ));
    }
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .context("PDFのファイル名が不正です")?;
    let stem = format!("{stem}_p{page}_{number}");
    let folder = if choose_folder {
        let picked = tokio::task::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_title("画像の保存先フォルダを選ぶ")
                .blocking_pick_folder()
        })
        .await
        .map_err(command_error)?;
        let Some(folder) = picked else {
            return Ok(None);
        };
        folder.into_path().map_err(command_error)?
    } else {
        path.parent()
            .context("PDFのフォルダが見つかりません")?
            .to_owned()
    };
    let bytes = tokio::task::spawn_blocking(move || decode_pdf_image(&encoded))
        .await
        .map_err(command_error)??;
    let saved = cat
        .save_pdf_image(folder, stem, bytes, jpeg, register)
        .await?;
    if register {
        if let Err(error) = jobs.submit(JobRequest::Changes {
            paths: vec![saved.path.clone()],
        }) {
            jobs.warning(format!("取り込み画像の生成: {error}"));
        }
    }
    Ok(Some(saved))
}

#[tauri::command]
pub(crate) async fn reveal_pdf_image(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<(), AppError> {
    let path = std::path::PathBuf::from(path);
    if !path.is_absolute()
        || !path.extension().is_some_and(|ext| {
            ["png", "jpg"]
                .iter()
                .any(|name| ext.eq_ignore_ascii_case(name))
        })
        || path.starts_with(&cat.directory)
        || tokio::fs::canonicalize(&path)
            .await
            .map_err(command_error)?
            != path
        || !tokio::fs::metadata(&path)
            .await
            .map_err(command_error)?
            .is_file()
    {
        return Err(AppError::new(
            catalog::error::ErrorCode::InvalidInput,
            "保存した画像の場所を確認できません",
        ));
    }
    app.opener().reveal_item_in_dir(path).map_err(command_error)
}
