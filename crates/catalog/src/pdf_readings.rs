use crate::{
    documents,
    error::{AppError, ErrorCode},
    Catalog,
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, Transaction};
use std::{collections::HashSet, io::Read, sync::OnceLock};
use ts_rs::TS;
use unicode_normalization::UnicodeNormalization;

const MAX_ENTRIES: usize = 4096;
const MAX_TEXT: usize = 32768;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PdfReadingPosition {
    pub page: u32,
    pub start: u32,
    pub context: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct PdfReadingEntry {
    pub id: String,
    pub surface: String,
    pub reading: String,
    pub position: Option<PdfReadingPosition>,
    pub preferred: bool,
}

#[derive(Debug, Serialize, TS)]
pub struct PdfReadingDictionary {
    pub version: Option<String>,
    pub revision: u32,
    pub entries: Vec<PdfReadingEntry>,
    pub archived: Vec<PdfReadingEntry>,
}

#[derive(Debug, Serialize, TS)]
pub struct PdfReadingToken {
    pub start: u32,
    pub end: u32,
    pub reading: Option<String>,
    pub ambiguous: bool,
}

static TOKENIZER: OnceLock<Result<vibrato::Tokenizer, String>> = OnceLock::new();
static ANALYSIS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

pub async fn analyse(texts: Vec<String>) -> Result<Vec<Vec<PdfReadingToken>>> {
    ensure!(
        texts.len() <= 128 && texts.iter().map(String::len).sum::<usize>() <= MAX_TEXT,
        AppError::new(
            ErrorCode::ResourceLimit,
            "一度に解析できる文字数を超えています"
        )
    );
    let permit = ANALYSIS.acquire().await?;
    let result = tokio::task::spawn_blocking(move || analyse_sync(&texts)).await?;
    drop(permit);
    result
}

fn analyse_sync(texts: &[String]) -> Result<Vec<Vec<PdfReadingToken>>> {
    let tokenizer = TOKENIZER
        .get_or_init(|| {
            let bytes = include_bytes!("../pdf-readings/system.dic.zst");
            let decoder = ruzstd::decoding::StreamingDecoder::new(bytes.as_slice())
                .map_err(|error| error.to_string())?;
            vibrato::Dictionary::read(decoder)
                .map(vibrato::Tokenizer::new)
                .map_err(|error| error.to_string())
        })
        .as_ref()
        .map_err(|_| AppError::new(ErrorCode::CorruptData, "ローカルの読み辞書を開けません"))?;
    let mut worker = tokenizer.new_worker();
    Ok(texts
        .iter()
        .map(|text| {
            let mut offsets: Vec<u32> = vec![0];
            for ch in text.chars() {
                offsets.push(offsets.last().unwrap() + ch.len_utf16() as u32);
            }
            worker.reset_sentence(text);
            worker.tokenize();
            worker
                .token_iter()
                .map(|token| {
                    let span = token.range_char();
                    let fields: Vec<_> = token.feature().split(',').collect();
                    let reading = fields
                        .get(7)
                        .filter(|value| !value.is_empty() && *value != &"*")
                        .map(|value| {
                            value
                                .chars()
                                .map(|ch| match ch {
                                    'ァ'..='ヶ' => char::from_u32(ch as u32 - 0x60).unwrap_or(ch),
                                    _ => ch,
                                })
                                .collect()
                        });
                    PdfReadingToken {
                        start: offsets[span.start],
                        end: offsets[span.end],
                        reading,
                        ambiguous: fields.get(1) == Some(&"固有名詞"),
                    }
                })
                .collect()
        })
        .collect())
}

fn conflict() -> AppError {
    AppError::new(
        ErrorCode::Conflict,
        "PDFまたは辞書が更新されました。開き直して内容を確認してください",
    )
}

fn source_stamp(metadata: &std::fs::Metadata) -> String {
    format!(
        "{}:{:?}",
        documents::revision(metadata),
        metadata.created().ok()
    )
}

impl Catalog {
    pub async fn pdf_reading_source(&self, id: &str) -> Result<String> {
        let path = self.validated_source(id).await?;
        ensure!(
            path.extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf")),
            "PDFが見つかりません"
        );
        Ok(source_stamp(&tokio::fs::metadata(path).await?))
    }

    async fn pdf_reading_digest(&self, id: &str, source: &str) -> Result<String> {
        let path = self.validated_source(id).await?;
        let source = source.to_owned();
        tokio::task::spawn_blocking(move || -> Result<String> {
            let mut file = std::fs::File::open(&path)?;
            let metadata = file.metadata()?;
            ensure!(source_stamp(&metadata) == source, conflict());
            ensure!(metadata.len() <= 512 * 1024 * 1024, "PDFが大きすぎます");
            let mut buffer = vec![0; 128 * 1024];
            let mut hash = Sha256::new();
            let mut total = 0;
            loop {
                let count = file.read(&mut buffer)?;
                if count == 0 {
                    break;
                }
                total += count as u64;
                ensure!(total <= metadata.len(), conflict());
                hash.update(&buffer[..count]);
            }
            ensure!(
                total == metadata.len()
                    && source_stamp(&file.metadata()?) == source
                    && source_stamp(&std::fs::metadata(&path)?) == source,
                conflict()
            );
            Ok(format!("{:x}", hash.finalize()))
        })
        .await?
    }

    pub async fn pdf_reading_dictionary(
        &self,
        id: &str,
        source: &str,
    ) -> Result<PdfReadingDictionary> {
        let rows: Vec<(String, u32, String)> = sqlx::query_as(
            "SELECT version,revision,entries FROM pdf_readings WHERE asset_id=? ORDER BY rowid DESC")
            .bind(id).fetch_all(&self.db).await?;
        let mut dictionary = PdfReadingDictionary {
            version: None,
            revision: 0,
            entries: vec![],
            archived: vec![],
        };
        if rows.is_empty() {
            return Ok(dictionary);
        }
        let digest = self.pdf_reading_digest(id, source).await?;
        for (version, revision, json) in rows {
            let entries: Vec<PdfReadingEntry> = serde_json::from_str(&json)?;
            if version == digest {
                dictionary.revision = revision;
                dictionary.entries = entries;
            } else {
                dictionary
                    .archived
                    .extend(entries.into_iter().filter(|entry| entry.position.is_none()));
            }
        }
        dictionary.version = Some(digest);
        Ok(dictionary)
    }

    pub async fn save_pdf_reading_dictionary(
        &self,
        id: &str,
        source: &str,
        version: Option<&str>,
        revision: u32,
        mut entries: Vec<PdfReadingEntry>,
    ) -> Result<()> {
        let _guard = self.mutation_gate.read().await;
        let digest = self.pdf_reading_digest(id, source).await?;
        ensure!(version.is_none_or(|version| version == digest), conflict());
        validate(&mut entries)?;
        let result = sqlx::query(
            "INSERT INTO pdf_readings(asset_id,version,revision,entries)
             SELECT id,?,?+1,? FROM assets WHERE id=? AND format='pdf' AND purged=0
             AND (?=0 OR EXISTS (SELECT 1 FROM pdf_readings WHERE asset_id=? AND version=?))
             ON CONFLICT(asset_id,version) DO UPDATE SET revision=excluded.revision,entries=excluded.entries
             WHERE pdf_readings.revision=?")
            .bind(&digest).bind(revision).bind(serde_json::to_string(&entries)?).bind(id)
            .bind(revision).bind(id).bind(&digest).bind(revision).execute(&self.db).await?;
        ensure!(result.rows_affected() == 1, conflict());
        Ok(())
    }
}

fn validate(entries: &mut [PdfReadingEntry]) -> Result<()> {
    let invalid = || AppError::new(ErrorCode::InvalidInput, "読み辞書の入力が不正です");
    ensure!(entries.len() <= MAX_ENTRIES, invalid());
    let mut ids = HashSet::new();
    let mut defaults = HashSet::new();
    for entry in entries {
        entry.surface = entry.surface.trim().nfc().collect();
        entry.reading = entry.reading.trim().nfc().collect();
        ensure!(
            uuid::Uuid::parse_str(&entry.id).is_ok() && ids.insert(entry.id.clone()),
            invalid()
        );
        for value in [&entry.surface, &entry.reading] {
            ensure!(
                !value.is_empty()
                    && value.encode_utf16().count() <= 128
                    && !value.chars().any(char::is_control),
                invalid()
            );
        }
        if let Some(position) = &entry.position {
            ensure!(
                position.page > 0
                    && !entry.preferred
                    && position.context.len() == 64
                    && position.context.bytes().all(|b| b.is_ascii_hexdigit()),
                invalid()
            );
        } else if entry.preferred {
            ensure!(defaults.insert(entry.surface.clone()), invalid());
        }
    }
    Ok(())
}

pub(crate) async fn transfer(tx: &mut Transaction<'_, Sqlite>, from: &str, to: &str) -> Result<()> {
    let rows: Vec<(String, u32, String)> =
        sqlx::query_as("SELECT version,revision,entries FROM pdf_readings WHERE asset_id=?")
            .bind(from)
            .fetch_all(&mut **tx)
            .await?;
    for (version, revision, json) in rows {
        let other: Option<(u32, String)> = sqlx::query_as(
            "SELECT revision,entries FROM pdf_readings WHERE asset_id=? AND version=?",
        )
        .bind(to)
        .bind(&version)
        .fetch_optional(&mut **tx)
        .await?;
        let (revision, json) = if let Some((other_revision, other_json)) = other {
            let mut entries: Vec<PdfReadingEntry> = serde_json::from_str(&other_json)?;
            for entry in serde_json::from_str::<Vec<PdfReadingEntry>>(&json)? {
                if let Some(existing) = entries.iter_mut().find(|existing| {
                    existing.surface == entry.surface
                        && existing.reading == entry.reading
                        && existing.position == entry.position
                }) {
                    existing.preferred |= entry.preferred;
                } else {
                    entries.push(entry);
                }
            }
            let mut seen = HashSet::new();
            let conflicts: HashSet<_> = entries
                .iter()
                .filter(|entry| entry.preferred)
                .filter(|entry| !seen.insert(&entry.surface))
                .map(|entry| entry.surface.clone())
                .collect();
            for entry in &mut entries {
                if conflicts.contains(&entry.surface) {
                    entry.preferred = false;
                }
            }
            (
                revision.max(other_revision) + 1,
                serde_json::to_string(&entries)?,
            )
        } else {
            (revision, json)
        };
        sqlx::query("INSERT INTO pdf_readings(asset_id,version,revision,entries) VALUES(?,?,?,?)
            ON CONFLICT(asset_id,version) DO UPDATE SET revision=excluded.revision,entries=excluded.entries")
            .bind(to).bind(version).bind(revision).bind(json).execute(&mut **tx).await?;
    }
    sqlx::query("DELETE FROM pdf_readings WHERE asset_id=?")
        .bind(from)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn dictionary_is_revisioned_versioned_and_scoped_to_asset() -> Result<()> {
        let folder = tempfile::tempdir()?;
        let library = folder.path().join("library");
        let original = folder.path().join("original.pdf");
        let duplicate = folder.path().join("duplicate.pdf");
        let fixture = include_bytes!("../../../tests/fixtures/pdf-spacing.pdf");
        std::fs::write(&original, fixture)?;
        std::fs::copy(&original, &duplicate)?;
        let cat = Catalog::open(&library).await?;
        // Exercise schema 24 to 25 from a library that has no dictionary table.
        sqlx::raw_sql(
            "DROP TRIGGER pdf_readings_purge; DROP TABLE pdf_readings; PRAGMA user_version=24;",
        )
        .execute(&cat.db)
        .await?;
        cat.db.close().await;
        let cat = Catalog::open(&library).await?;
        cat.register(vec![
            original.to_string_lossy().into(),
            duplicate.to_string_lossy().into(),
        ])
        .await?;
        let assets = cat.query("".into(), 0, None).await?.items;
        let id = &assets
            .iter()
            .find(|asset| asset.name == "original.pdf")
            .unwrap()
            .id;
        let copy = &assets
            .iter()
            .find(|asset| asset.name == "duplicate.pdf")
            .unwrap()
            .id;
        let source = cat.pdf_reading_source(id).await?;
        let value = |reading: &str, preferred| PdfReadingEntry {
            id: uuid::Uuid::new_v4().to_string(),
            surface: "深淵".into(),
            reading: reading.into(),
            position: None,
            preferred,
        };
        let a = value("アビス", true);
        let b = value("しんえん", false);
        assert!(cat
            .save_pdf_reading_dictionary(
                id,
                &source,
                None,
                0,
                vec![a.clone(), value("しんえん", true)]
            )
            .await
            .is_err());
        cat.save_pdf_reading_dictionary(id, &source, None, 0, vec![a.clone(), b.clone()])
            .await?;
        assert!(cat
            .save_pdf_reading_dictionary(id, &source, None, 0, vec![])
            .await
            .is_err());
        let other_source = cat.pdf_reading_source(copy).await?;
        assert!(cat
            .pdf_reading_dictionary(copy, &other_source)
            .await?
            .entries
            .is_empty());
        cat.db.close().await;
        let cat = Catalog::open(&library).await?;
        let loaded = cat.pdf_reading_dictionary(id, &source).await?;
        assert_eq!(loaded.entries, [a.clone(), b.clone()]);
        cat.save_pdf_reading_dictionary(
            id,
            &source,
            loaded.version.as_deref(),
            loaded.revision,
            vec![a.clone()],
        )
        .await?;

        // A new PDF at this path cannot inherit even the global reading silently.
        let mut replaced = fixture.to_vec();
        replaced.extend_from_slice(b"\n% a different version\n");
        std::fs::write(&original, replaced)?;
        assert!(cat.pdf_reading_dictionary(id, &source).await.is_err());
        let new_source = cat.pdf_reading_source(id).await?;
        let archived = cat.pdf_reading_dictionary(id, &new_source).await?;
        assert_eq!(archived.revision, 0);
        assert!(archived.entries.is_empty());
        assert_eq!(archived.archived, [a]);
        Ok(())
    }

    #[test]
    fn bundled_ipadic_reads_in_utf16() {
        let text = "𠮷 深淵を覗く";
        let tokens = analyse_sync(&[text.into()]).unwrap();
        let text: Vec<_> = text.encode_utf16().collect();
        assert!(tokens[0]
            .iter()
            .any(|token| token.reading.as_deref() == Some("しんえん")
                && String::from_utf16(&text[token.start as usize..token.end as usize]).unwrap()
                    == "深淵"));
        assert!(tokens[0]
            .iter()
            .any(|token| token.reading.as_deref() == Some("のぞく")));
    }
}
