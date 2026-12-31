use ts_rs::{Config, TS};
#[path = "support/commands.rs"]
mod commands;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/generated");
    let cfg = Config::default()
        .with_out_dir(path)
        .with_large_int("number");
    catalog::Page::export_all(&cfg)?;
    catalog::fonts::FontInfo::export_all(&cfg)?;
    catalog::colors::PaletteColor::export_all(&cfg)?;
    catalog::audio::AudioInfo::export_all(&cfg)?;
    catalog::error::AppError::export_all(&cfg)?;
    catalog::capture::ClipboardDraft::export_all(&cfg)?;
    catalog::capture::SavedCapture::export_all(&cfg)?;
    catalog::capture::CaptureRecovery::export_all(&cfg)?;
    catalog::capture::PendingCapture::export_all(&cfg)?;
    catalog::screenshot::ScreenDraft::export_all(&cfg)?;
    catalog::screenshot::CaptureRect::export_all(&cfg)?;
    catalog::collector::CollectorMessage::export_all(&cfg)?;
    catalog::collector::CollectorReply::export_all(&cfg)?;
    catalog::collector::CollectorPage::export_all(&cfg)?;
    catalog::Source::export_all(&cfg)?;
    catalog::sources::SourceRemoval::export_all(&cfg)?;
    catalog::preferences::DisplayPreferences::export_all(&cfg)?;
    catalog::preferences::AppSettings::export_all(&cfg)?;
    catalog::annotations::AnnotationPage::export_all(&cfg)?;
    catalog::annotations::AnnotationLayer::export_all(&cfg)?;
    catalog::pdf_bookmarks::PdfBookmark::export_all(&cfg)?;
    catalog::pdf_readings::PdfReadingDictionary::export_all(&cfg)?;
    catalog::pdf_readings::PdfReadingToken::export_all(&cfg)?;
    catalog::search::SearchRequest::export_all(&cfg)?;
    catalog::search::ThumbnailUpdate::export_all(&cfg)?;
    catalog::collections::Collection::export_all(&cfg)?;
    catalog::collections::CollectionCount::export_all(&cfg)?;
    catalog::tag_groups::TagGroup::export_all(&cfg)?;
    catalog::duplicates::DuplicateGroup::export_all(&cfg)?;
    catalog::duplicates::DuplicatePage::export_all(&cfg)?;
    catalog::jobs::JobInfo::export_all(&cfg)?;
    catalog::operations::OperationPlan::export_all(&cfg)?;
    catalog::operations::OperationRequest::export_all(&cfg)?;
    #[cfg(windows)]
    catalog::file_clipboard::FileClipboard::export_all(&cfg)?;
    catalog::preview::PreviewInfo::export_all(&cfg)?;
    catalog::cache::CacheStats::export_all(&cfg)?;
    catalog::selection::SelectionSummary::export_all(&cfg)?;
    catalog::selection::SelectionInfo::export_all(&cfg)?;
    catalog::selection::MetadataPatch::export_all(&cfg)?;
    catalog::navigation::FolderEntry::export_all(&cfg)?;
    catalog::navigation::TagEntry::export_all(&cfg)?;
    catalog::linking::LinkReviewPage::export_all(&cfg)?;
    catalog::serial_relink::SerialRelinkPreview::export_all(&cfg)?;
    catalog::linking::LinkChoice::export_all(&cfg)?;
    catalog::plugins::PluginList::export_all(&cfg)?;
    catalog::plugins::PluginLog::export_all(&cfg)?;
    catalog::text_files::TextFile::export_all(&cfg)?;
    catalog::text_files::DocumentBackup::export_all(&cfg)?;
    catalog::links::DocumentRef::export_all(&cfg)?;
    catalog::links::LinkedAsset::export_all(&cfg)?;
    catalog::sheets::SheetBook::export_all(&cfg)?;
    catalog::sheets::SheetCell::export_all(&cfg)?;
    catalog::sheets::CellRange::export_all(&cfg)?;
    catalog::sheets::CellEdit::export_all(&cfg)?;
    catalog::sheets::Structure::export_all(&cfg)?;
    catalog::external::OpenResult::export_all(&cfg)?;
    catalog::tabs::TabScope::export_all(&cfg)?;
    catalog::tabs::TabFileLocation::export_all(&cfg)?;
    catalog::tabs::ReaderCandidate::export_all(&cfg)?;
    let workspace = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    // Commands live in main.rs and the modules beside it (and commands/);
    // read them as one.
    let mut source = String::new();
    let mut files = Vec::new();
    let mut folders = vec![workspace.join("src-tauri/src")];
    while let Some(folder) = folders.pop() {
        for path in std::fs::read_dir(folder)?.flatten().map(|e| e.path()) {
            if path.is_dir() {
                folders.push(path);
            } else if path.extension().is_some_and(|e| e == "rs") {
                files.push(path);
            }
        }
    }
    files.sort();
    for file in files {
        // Inner attributes and docs (`#![…]`, `//!`) may only open a file.
        for line in std::fs::read_to_string(file)?.lines() {
            let trimmed = line.trim_start();
            if !trimmed.starts_with("//!") && !trimmed.starts_with("#![") {
                source.push_str(line);
                source.push('\n');
            }
        }
    }
    commands::export(&source, &workspace.join("src/generated"))?;
    Ok(())
}
