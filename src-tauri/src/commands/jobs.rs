use crate::*;

#[tauri::command]
pub(crate) async fn clear_cache(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::cache::CacheStats, AppError> {
    Ok(cat.maintain_cache(0).await?)
}
#[tauri::command]
pub(crate) fn list_jobs(jobs: State<'_, Arc<JobManager>>) -> Vec<JobInfo> {
    jobs.list()
}
#[tauri::command]
pub(crate) fn reveal_job_failure(
    app: tauri::AppHandle,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    index: usize,
) -> Result<(), AppError> {
    let path = jobs
        .list()
        .into_iter()
        .find(|job| job.id == id)
        .and_then(|job| job.failures.into_iter().nth(index))
        .filter(|failure| !failure.path.is_empty())
        .map(|failure| std::path::PathBuf::from(failure.path))
        .ok_or_else(|| command_error(anyhow::anyhow!("処理に失敗したファイルが見つかりません")))?;
    if path.exists() {
        app.opener().reveal_item_in_dir(path).map_err(command_error)
    } else {
        let parent = path
            .ancestors()
            .skip(1)
            .find(|parent| parent.is_dir())
            .ok_or_else(|| command_error(anyhow::anyhow!("ファイルの場所が見つかりません")))?;
        app.opener()
            .open_path(parent.to_string_lossy().to_string(), None::<&str>)
            .map_err(command_error)
    }
}
#[tauri::command]
pub(crate) fn cancel_job(jobs: State<'_, Arc<JobManager>>, id: String) -> Result<(), AppError> {
    Ok(jobs.cancel(&id)?)
}
#[tauri::command]
pub(crate) fn retry_job(jobs: State<'_, Arc<JobManager>>, id: String) -> Result<String, AppError> {
    Ok(jobs.retry(&id)?)
}
#[tauri::command]
pub(crate) async fn retry_asset_thumbnail(
    jobs: State<'_, Arc<JobManager>>,
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<String, AppError> {
    if cat.asset(&id).await?.kind == catalog::MediaKind::Html {
        return Err(command_error(anyhow::anyhow!("HTML のサムネイルは生成しません")));
    }
    Ok(jobs.submit(JobRequest::Refresh { ids: vec![id] })?)
}
#[tauri::command]
pub(crate) async fn prioritize_assets(
    jobs: State<'_, Arc<JobManager>>,
    ids: Vec<String>,
) -> Result<(), AppError> {
    Ok(jobs.prioritize(ids).await?)
}
#[tauri::command]
pub(crate) fn recent_duplicates(
    jobs: State<'_, Arc<JobManager>>,
    id: String,
) -> Vec<catalog::Asset> {
    jobs.recent_duplicates(&id)
}
#[tauri::command]
pub(crate) fn duplicate_page(
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    offset: u32,
) -> Result<catalog::duplicates::DuplicatePage, AppError> {
    Ok(jobs.duplicate_page(&id, offset)?)
}
#[tauri::command]
pub(crate) async fn search_assets(
    cat: State<'_, SharedCatalog>,
    request: SearchRequest,
    known_total: Option<i64>,
) -> Result<Page, AppError> {
    Ok(cat.search_with_total(request, known_total).await?)
}
#[tauri::command]
pub(crate) async fn thumbnail_updates(
    cat: State<'_, SharedCatalog>,
    ids: Vec<String>,
) -> Result<Vec<catalog::search::ThumbnailUpdate>, AppError> {
    Ok(cat.thumbnail_updates(ids).await?)
}
#[tauri::command]
pub(crate) async fn collections(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<Collection>, AppError> {
    Ok(cat.collections().await?)
}
