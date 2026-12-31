use crate::*;

#[tauri::command]
pub(crate) fn serial_relink_available(cat: State<'_, SharedCatalog>) -> bool {
    cat.serial_relink_available()
}

#[tauri::command]
pub(crate) async fn serial_relink_preview(
    cat: State<'_, SharedCatalog>,
) -> Result<SerialRelinkPreview, AppError> {
    Ok(cat.serial_relink_preview().await?)
}

#[tauri::command]
pub(crate) async fn apply_serial_relinks(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    revision: String,
) -> Result<SerialRelinkPreview, AppError> {
    let applied = cat.apply_serial_relinks(&revision).await?;
    if let Err(error) = jobs.submit(JobRequest::Rescan) {
        jobs.warning(format!(
            "再リンクは反映しました。再走査を再試行してください: {error}"
        ));
    }
    Ok(applied)
}

#[tauri::command]
pub(crate) async fn link_review_count(cat: State<'_, SharedCatalog>) -> Result<u32, AppError> {
    Ok(cat.link_review_count().await?)
}
#[tauri::command]
pub(crate) async fn link_reviews(
    cat: State<'_, SharedCatalog>,
    offset: i64,
) -> Result<LinkReviewPage, AppError> {
    Ok(cat.link_reviews(offset).await?)
}
#[tauri::command]
pub(crate) async fn resolve_link_review(
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    expected: LinkReview,
    choice: LinkChoice,
) -> Result<catalog::Asset, AppError> {
    let previous_path = expected.previous.asset.path.clone();
    let asset = cat.resolve_link_review(expected, choice).await?;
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
pub(crate) async fn get_asset(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::Asset, AppError> {
    Ok(cat.asset(&id).await?)
}
#[tauri::command]
pub(crate) async fn open_viewer_window(
    app: tauri::AppHandle,
    cat: State<'_, SharedCatalog>,
    asset_id: String,
) -> Result<(), AppError> {
    let asset = cat.external_viewer_asset(&asset_id).await?;
    open_viewer(&app, &cat, asset).await
}

pub(crate) async fn open_viewer(
    app: &tauri::AppHandle,
    cat: &Catalog,
    asset: catalog::Asset,
) -> Result<(), AppError> {
    let opening = app.state::<tokio::sync::Mutex<()>>();
    let _guard = opening.lock().await;
    if app.state::<crate::shutdown::Shutdown>().running.load(std::sync::atomic::Ordering::Acquire) {
        return Err(command_error(anyhow::anyhow!("終了のために保存を確認しています")));
    }
    let asset_id = asset.id.clone();
    if asset.missing {
        return Err(command_error(anyhow::anyhow!(
            "このファイルは別ウィンドウで開けません。"
        )));
    }
    let safe_id = asset_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>();
    let external = asset_id.starts_with("external-");
    let label = if external {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hash = DefaultHasher::new();
        asset.path.to_lowercase().hash(&mut hash);
        format!("viewer-external-{:x}", hash.finish())
    } else {
        format!("viewer-{safe_id}")
    };
    if let Some(window) = app.get_webview_window(&label) {
        if external {
            use tauri::Emitter;
            let windows = app.state::<crate::external_open::ExternalWindows>();
            let previous = crate::sync::lock(&windows.0).insert(label.clone(), asset_id.clone());
            cat.retain_external_view(&asset_id, &label);
            if previous.as_deref() != Some(&asset_id) {
                if let Some(previous) = previous { cat.release_external_view(&previous, &label); }
                app.emit_to(label.as_str(), "external-view-asset", &asset_id).map_err(command_error)?;
            }
        }
        window.show().map_err(command_error)?;
        window.unminimize().map_err(command_error)?;
        return window.set_focus().map_err(command_error);
    }
    create_viewer(app, cat, &asset, &label, None).await?;
    Ok(())
}

pub(crate) async fn create_viewer(
    app: &tauri::AppHandle,
    cat: &Catalog,
    asset: &catalog::Asset,
    label: &str,
    move_request: Option<&str>,
) -> Result<tauri::WebviewWindow, AppError> {
    let asset_id = &asset.id;
    let external = catalog::external::is_external_id(asset_id);
    let mut params = vec![("viewer", asset_id.as_str())];
    if let Some(request) = move_request {
        params.push(("viewerMove", request));
    }
    let query = tauri::Url::parse_with_params("http://localhost/", params).map_err(command_error)?;
    let page = format!("index.html?{}", query.query().unwrap_or_default());
    let mut builder =
        tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(page.into()))
            .title(&asset.name)
            .inner_size(960.0, 800.0)
            .decorations(false)
            .shadow(true)
            .theme(Some(tauri::Theme::Dark))
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
    let runtime = app.state::<plugin_runtime::SharedRuntime>();
    builder = crate::windows::with_shared_webview_data(builder, &runtime);
    if external {
        crate::sync::lock(&app.state::<crate::external_open::ExternalWindows>().0)
            .insert(label.to_owned(), asset_id.clone());
        cat.retain_external_view(asset_id, label);
    }
    let window = builder.build().map_err(|error| {
        crate::sync::lock(&app.state::<crate::external_open::ExternalWindows>().0).remove(label);
        cat.release_external_view(asset_id, label);
        command_error(error)
    })?;
    if let Ok(settings) = cat.settings().await {
        let _ = window.set_zoom(f64::from(settings.general.zoom) / 100.0);
    }
    Ok(window)
}
#[tauri::command]
pub(crate) async fn asset_palette(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Vec<catalog::colors::PaletteColor>, AppError> {
    Ok(cat.asset_palette(&id).await?)
}
#[tauri::command]
pub(crate) async fn plan_operation(
    cat: State<'_, SharedCatalog>,
    request: OperationRequest,
) -> Result<OperationPlan, AppError> {
    Ok(cat.plan_operation(request).await?)
}
