use crate::*;
use catalog::pdf_readings::{PdfReadingDictionary, PdfReadingEntry, PdfReadingToken};
use tauri::{AppHandle, Emitter};

#[tauri::command]
pub(crate) async fn pdf_reading_source(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
) -> Result<String, AppError> {
    Ok(cat.pdf_reading_source(&asset_id).await?)
}

#[tauri::command]
pub(crate) async fn pdf_reading_dictionary(
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    source: String,
) -> Result<PdfReadingDictionary, AppError> {
    Ok(cat.pdf_reading_dictionary(&asset_id, &source).await?)
}

#[tauri::command]
pub(crate) async fn save_pdf_reading_dictionary(
    app: AppHandle,
    cat: State<'_, SharedCatalog>,
    asset_id: String,
    source: String,
    version: Option<String>,
    revision: u32,
    entries: Vec<PdfReadingEntry>,
) -> Result<(), AppError> {
    cat.save_pdf_reading_dictionary(&asset_id, &source, version.as_deref(), revision, entries)
        .await?;
    let _ = app.emit("pdf-readings-changed", &asset_id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn analyse_pdf_readings(
    texts: Vec<String>,
) -> Result<Vec<Vec<PdfReadingToken>>, AppError> {
    Ok(catalog::pdf_readings::analyse(texts).await?)
}
