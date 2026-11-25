use crate::*;

#[tauri::command]
pub(crate) async fn list_document_backups(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<Vec<catalog::text_files::DocumentBackup>, AppError> {
    Ok(cat.document_backups(&id).await?)
}
#[tauri::command]
pub(crate) async fn restore_document_backup(
    cat: State<'_, SharedCatalog>,
    id: String,
    version: String,
    revision: String,
) -> Result<String, AppError> {
    Ok(cat
        .restore_document_backup(&id, &version, &revision)
        .await?)
}
#[tauri::command]
pub(crate) async fn write_text_file(
    cat: State<'_, SharedCatalog>,
    id: String,
    text: String,
    revision: Option<String>,
) -> Result<String, AppError> {
    Ok(cat.write_text(&id, text, revision).await?)
}
#[tauri::command]
pub(crate) async fn resolve_document_refs(
    cat: State<'_, SharedCatalog>,
    id: String,
    refs: Vec<catalog::links::DocumentRef>,
) -> Result<Vec<Option<catalog::links::LinkedAsset>>, AppError> {
    Ok(cat.resolve_document_refs(&id, refs).await?)
}
#[tauri::command]
pub(crate) async fn sheet_open(
    cat: State<'_, SharedCatalog>,
    id: String,
) -> Result<catalog::sheets::SheetBook, AppError> {
    Ok(cat.sheet_open(&id).await?)
}
#[tauri::command]
pub(crate) async fn sheet_cells(
    cat: State<'_, SharedCatalog>,
    session: String,
    range: catalog::sheets::CellRange,
) -> Result<Vec<catalog::sheets::SheetCell>, AppError> {
    Ok(cat.sheet_cells(&session, range).await?)
}
#[tauri::command]
pub(crate) async fn sheet_set(
    cat: State<'_, SharedCatalog>,
    session: String,
    sheet: u32,
    edits: Vec<catalog::sheets::CellEdit>,
) -> Result<Vec<catalog::sheets::SheetInfo>, AppError> {
    Ok(cat.sheet_set(&session, sheet, edits).await?)
}
#[tauri::command]
pub(crate) async fn sheet_restructure(
    cat: State<'_, SharedCatalog>,
    session: String,
    change: catalog::sheets::Structure,
) -> Result<Vec<catalog::sheets::SheetInfo>, AppError> {
    Ok(cat.sheet_restructure(&session, change).await?)
}
#[tauri::command]
pub(crate) async fn sheet_save(
    cat: State<'_, SharedCatalog>,
    session: String,
    force: bool,
) -> Result<String, AppError> {
    Ok(cat.sheet_save(&session, force).await?)
}
#[tauri::command]
pub(crate) fn sheet_close(cat: State<'_, SharedCatalog>, session: String) {
    cat.sheet_close(&session)
}
#[tauri::command]
pub(crate) async fn cache_stats(
    cat: State<'_, SharedCatalog>,
) -> Result<catalog::cache::CacheStats, AppError> {
    Ok(cat.cache_stats().await?)
}
