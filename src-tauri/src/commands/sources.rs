use crate::*;

#[tauri::command]
pub(crate) async fn register_sources(
    jobs: State<'_, Arc<JobManager>>,
    paths: Vec<String>,
    collection_id: Option<String>,
) -> Result<String, AppError> {
    let request = match collection_id {
        Some(collection_id) => JobRequest::RegisterToCollection {
            paths,
            collection_id,
        },
        None => JobRequest::Register { paths },
    };
    Ok(jobs.submit(request)?)
}
#[tauri::command]
pub(crate) async fn source_removal(
    cat: State<'_, SharedCatalog>,
    path: String,
) -> Result<catalog::sources::SourceRemoval, AppError> {
    Ok(cat.source_removal(&path).await?)
}
#[tauri::command]
pub(crate) async fn remove_source(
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
    let removed = cat.remove_source(&path).await?;
    use tauri::Emitter;
    let _ = app.emit(
        "assets-changed",
        serde_json::json!({ "ids": [], "refresh": true }),
    );
    Ok(removed)
}
#[tauri::command]
pub(crate) fn rescan(jobs: State<'_, Arc<JobManager>>) -> Result<String, AppError> {
    Ok(jobs.submit(JobRequest::Rescan)?)
}
#[tauri::command]
pub(crate) async fn update_metadata(
    cat: State<'_, SharedCatalog>,
    id: String,
    name: String,
    tags: String,
    note: String,
    rating: i64,
) -> Result<(), AppError> {
    Ok(cat.update(id, name, tags, note, rating).await?)
}
