//! Reading text documents and writing edits back to the original file.
//!
//! Writes only go ahead when the file is still the version the editor loaded
//! (its revision), keep the file's encoding and line endings, and keep its
//! identity: the content is written in place after a backup copy is made, so
//! the reference tracking still recognises the file.
use crate::{
    documents,
    error::{AppError, ErrorCode},
    text_backups, Catalog,
};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::{
    io::{Read, Seek, Write},
    path::Path,
};

pub use text_backups::DocumentBackup;

const MAX_TEXT: u64 = 20 * 1024 * 1024;

/// SVG is an image to the library, but its markup is text that plugins may
/// read and change.
fn is_svg(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("svg"))
}

#[derive(Serialize, Debug, ts_rs::TS)]
pub struct TextFile {
    pub text: String,
    pub encoding: documents::TextEncoding,
    pub crlf: bool,
    /// Changes when the file changes on disk; sent back with each save.
    pub revision: String,
    /// Some bytes could not be decoded, so the file is shown read-only.
    pub read_only: bool,
}

impl Catalog {
    pub async fn read_text(&self, id: &str) -> Result<TextFile> {
        let path = {
            let _guard = self.mutation_gate.read().await;
            self.validated_view_source(id).await?
        };
        ensure!(
            documents::is_text(&path) || is_svg(&path),
            "テキストファイルではありません"
        );
        // Shared for writing, so an editor elsewhere can keep saving.
        let mut file = std::fs::File::open(&path)?;
        let metadata = file.metadata()?;
        ensure!(
            metadata.len() <= MAX_TEXT,
            "テキストファイルは20MBまで開けます"
        );
        let revision = documents::revision(&metadata);
        let bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
            let mut bytes = vec![];
            file.read_to_end(&mut bytes)?;
            Ok(bytes)
        })
        .await??;
        self.verify_view_bytes(id, &bytes)?;
        let decoded = documents::decode(&bytes);
        Ok(TextFile {
            text: decoded.text,
            encoding: decoded.layout.encoding,
            crlf: decoded.layout.crlf,
            revision,
            read_only: decoded.lossy || crate::external::is_external_id(id),
        })
    }
    /// Saves `text` over the file. `base` is the revision the editor loaded;
    /// `None` overwrites whatever is on disk (after the user chose to).
    pub async fn write_text(&self, id: &str, text: String, base: Option<String>) -> Result<String> {
        let path = {
            let _guard = self.mutation_gate.read().await;
            self.validated_source(id).await?
        };
        ensure!(
            documents::is_text(&path) || is_svg(&path),
            "テキストファイルではありません"
        );
        // Keep the encoding and line endings the file has now.
        let current = tokio::fs::read(&path).await?;
        let decoded = documents::decode(&current);
        ensure!(!decoded.lossy, "文字コードを判定できないため保存できません");
        let bytes = documents::encode(&text, decoded.layout)?;
        self.write_original(id, &path, bytes, base.as_deref()).await
    }
    pub async fn document_backups(&self, id: &str) -> Result<Vec<DocumentBackup>> {
        let _guard = text_backups::GATE.lock().await;
        let folder = self.directory.join("backups").join("documents");
        let id = id.to_owned();
        tokio::task::spawn_blocking(move || text_backups::list(&folder, &id)).await?
    }

    pub async fn restore_document_backup(
        &self,
        id: &str,
        version: &str,
        base: &str,
    ) -> Result<String> {
        let path = {
            let _guard = self.mutation_gate.read().await;
            self.validated_source(id).await?
        };
        ensure!(
            documents::is_text(&path) || is_svg(&path),
            "テキストファイルではありません"
        );
        let bytes = {
            let _guard = text_backups::GATE.lock().await;
            let folder = self.directory.join("backups").join("documents");
            let id = id.to_owned();
            let version = version.to_owned();
            tokio::task::spawn_blocking(move || text_backups::read(&folder, &id, &version))
                .await??
        };
        self.write_original(id, &path, bytes, Some(base)).await
    }

    pub(crate) async fn write_original(
        &self,
        id: &str,
        path: &Path,
        bytes: Vec<u8>,
        base: Option<&str>,
    ) -> Result<String> {
        // The revision of our own write, taken before anything else can touch
        // the file: another app saving during the reindex below must still be
        // seen as a change by the next save.
        let revision = {
            let _guard = self.mutation_gate.read().await;
            let _backup_guard = text_backups::GATE.lock().await;
            let backups = self.directory.join("backups").join("documents");
            let id = id.to_owned();
            let target = path.to_path_buf();
            let expected = base.map(str::to_string);
            tokio::task::spawn_blocking(move || -> Result<String> {
                let mut file = std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(&target)
                    .context("ファイルを書き込み用に開けません")?;
                let metadata = file.metadata()?;
                if let Some(expected) = expected {
                    if documents::revision(&metadata) != expected {
                        return Err(AppError::new(
                            ErrorCode::Conflict,
                            "ファイルが外部で変更されています",
                        )
                        .into());
                    }
                }
                // Keep the previous content until the new one is on disk.
                let mut previous = vec![];
                file.read_to_end(&mut previous)?;
                if bytes == previous {
                    return Ok(documents::revision(&metadata));
                }
                text_backups::publish(&backups, &id, &previous)?;
                let written = (|| -> std::io::Result<()> {
                    file.rewind()?;
                    file.set_len(0)?;
                    file.write_all(&bytes)?;
                    file.sync_all()
                })();
                if let Err(error) = written {
                    let _ = file.rewind();
                    let _ = file.set_len(0);
                    let _ = file.write_all(&previous);
                    let _ = file.sync_all();
                    return Err(anyhow::Error::new(error).context("保存できませんでした"));
                }
                drop(file);
                Ok(documents::revision(&std::fs::metadata(&target)?))
            })
            .await??
        };
        // Size, thumbnail and modified time follow the new content. The file is
        // saved either way: when the next save lands while the thumbnail is
        // drawn, that render gives up and the next index (or the watcher)
        // draws it again.
        let _ = self.index(path.to_path_buf(), true).await;
        Ok(revision)
    }
}
