use crate::*;

#[tauri::command]
pub(crate) async fn collection_counts(
    cat: State<'_, SharedCatalog>,
) -> Result<Vec<CollectionCount>, AppError> {
    Ok(cat.collection_counts().await?)
}
#[tauri::command]
pub(crate) async fn count_assets(
    cat: State<'_, SharedCatalog>,
    filter: Filter,
) -> Result<i64, AppError> {
    Ok(cat.count(&filter).await?)
}
#[tauri::command]
pub(crate) async fn asset_collections(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
) -> Result<Vec<Collection>, AppError> {
    Ok(cat.asset_collections(&asset_id).await?)
}
#[tauri::command]
pub(crate) async fn save_collection(
    cat: State<'_, SharedCatalog>,
    collection: Collection,
    unique_name: Option<bool>,
) -> Result<Collection, AppError> {
    Ok(cat
        .save_collection_with_numbering(collection, unique_name.unwrap_or(false))
        .await?)
}
#[tauri::command]
pub(crate) async fn rename_collection(
    cat: State<'_, SharedCatalog>,
    id: String,
    name: String,
) -> Result<(), AppError> {
    Ok(cat.rename_collection(id, name).await?)
}
#[tauri::command]
pub(crate) async fn assign_collection(
    cat: State<'_, SharedCatalog>,
    id: String,
    asset_ids: Vec<String>,
    remove: bool,
) -> Result<(), AppError> {
    Ok(cat.assign_collection(id, asset_ids, remove).await?)
}
#[tauri::command]
pub(crate) async fn delete_collection(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<(), AppError> {
    Ok(cat.delete_collection(id).await?)
}
#[tauri::command]
pub(crate) fn find_duplicates(jobs: State<'_, Arc<JobManager>>) -> Result<String, AppError> {
    Ok(jobs.submit(JobRequest::Duplicates)?)
}
#[tauri::command]
pub(crate) async fn query_assets(
    cat: State<'_, SharedCatalog>,
    text: String,
    offset: i64,
    source: Option<String>,
) -> Result<Page, AppError> {
    Ok(cat.query(text, offset, source).await?)
}
#[tauri::command]
pub(crate) async fn sources(cat: State<'_, SharedCatalog>) -> Result<Vec<Source>, AppError> {
    Ok(cat.sources().await?)
}
