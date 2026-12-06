use crate::*;
use catalog::pdf_bookmarks::{PdfBookmark, PdfTextAnchor};
use tauri::{AppHandle, Emitter};

#[tauri::command]
pub(crate) async fn pdf_bookmarks(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
) -> Result<Vec<PdfBookmark>, AppError> {
    Ok(cat.pdf_bookmarks(&asset_id).await?)
}

#[tauri::command]
pub(crate) async fn add_pdf_bookmark(
    app: AppHandle,
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    page: u32,
    name: String,
    anchors: Vec<PdfTextAnchor>,
) -> Result<PdfBookmark, AppError> {
    let bookmark = cat
        .add_pdf_bookmark(&asset_id, page, &name, anchors)
        .await?;
    let _ = app.emit("pdf-bookmarks-changed", &asset_id);
    Ok(bookmark)
}

#[tauri::command]
pub(crate) async fn rename_pdf_bookmark(
    app: AppHandle,
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    id: String,
    name: String,
) -> Result<(), AppError> {
    cat.rename_pdf_bookmark(&asset_id, &id, &name).await?;
    let _ = app.emit("pdf-bookmarks-changed", &asset_id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn delete_pdf_bookmark(
    app: AppHandle,
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    id: String,
) -> Result<(), AppError> {
    cat.delete_pdf_bookmark(&asset_id, &id).await?;
    let _ = app.emit("pdf-bookmarks-changed", &asset_id);
    Ok(())
}
