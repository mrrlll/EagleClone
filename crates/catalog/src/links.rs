//! Finding the library files that a Markdown document points to: images and
//! links by relative path (`![](images/a.png)`, `[](other.md)`) and Obsidian
//! style wikilinks by name (`[[note]]`, `![[photo.png]]`).
//!
//! Only files registered in the library (and not in the trash or hidden by a
//! plugin) are returned, so the editor can show them through `media://`
//! without reading arbitrary paths.
use crate::{documents, Catalog, MediaKind};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::path::{Component, Path, PathBuf};

#[derive(Deserialize, Debug, Clone, ts_rs::TS)]
#[serde(tag = "kind", content = "target", rename_all = "snake_case")]
pub enum DocumentRef {
    /// A Markdown link or image target, relative to the document.
    Path(String),
    /// A wikilink: a file name, optionally with folders and without extension.
    Name(String),
}

#[derive(Serialize, Debug, Clone, PartialEq, ts_rs::TS)]
pub struct LinkedAsset {
    pub id: String,
    pub name: String,
    pub kind: MediaKind,
    pub width: i64,
    pub height: i64,
}

/// Extensions tried, in order, for a wikilink written without one.
const NOTE_EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];

const VISIBLE: &str = "deleted_ms IS NULL AND purged=0 AND missing=0 AND format NOT IN (SELECT format FROM hidden_formats)";

/// `%20` and other escapes in Markdown link targets.
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_string())
}

/// The file a relative Markdown target names, or `None` for web addresses.
pub(crate) fn target_path(document: &Path, target: &str) -> Option<PathBuf> {
    let target = target.trim().trim_start_matches('<').trim_end_matches('>');
    let target = target.split(['#', '?']).next()?.trim();
    if target.is_empty() {
        return None;
    }
    // "http:", "mailto:" and the like, but not a drive letter such as "C:".
    if let Some((scheme, _)) = target.split_once(':') {
        if scheme.len() > 1 && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
            if !target.starts_with("file:") {
                return None;
            }
        }
    }
    let target = percent_decode(target.trim_start_matches("file:///"));
    let target = Path::new(&target);
    let joined = if target.is_absolute() {
        target.to_path_buf()
    } else {
        document.parent()?.join(target)
    };
    // Resolve "." and ".." without touching the disk.
    let mut clean = PathBuf::new();
    for part in joined.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                clean.pop();
            }
            other => clean.push(other),
        }
    }
    Some(clean)
}

/// `note|alias` and `note#heading` both point at `note`.
fn wikilink_target(name: &str) -> &str {
    name.split(['|', '#', '^']).next().unwrap_or("").trim()
}

fn same_name(path: &str, wanted: &[&str]) -> bool {
    let parts: Vec<&str> = path.rsplit(['\\', '/']).take(wanted.len()).collect();
    parts.len() == wanted.len()
        && parts
            .iter()
            .zip(wanted.iter().rev())
            .all(|(a, b)| a.to_lowercase() == b.to_lowercase())
}

impl Catalog {
    pub async fn resolve_document_refs(
        &self,
        id: &str,
        refs: Vec<DocumentRef>,
    ) -> Result<Vec<Option<LinkedAsset>>> {
        let document = PathBuf::from(self.asset(id).await?.path);
        let mut found = Vec::with_capacity(refs.len());
        for item in refs.into_iter().take(500) {
            found.push(match item {
                DocumentRef::Path(target) => match target_path(&document, &target) {
                    Some(path) => self.linked_by_path(&path).await?,
                    None => None,
                },
                DocumentRef::Name(name) => self.linked_by_name(&document, wikilink_target(&name)).await?,
            });
        }
        Ok(found)
    }

    async fn linked_by_path(&self, path: &Path) -> Result<Option<LinkedAsset>> {
        let Ok(canonical) = tokio::fs::canonicalize(path).await else {
            return Ok(None);
        };
        let row = sqlx::query(&format!(
            "SELECT id,name,path,width,height FROM assets WHERE path=? AND {VISIBLE}"
        ))
        .bind(canonical.to_string_lossy().to_string())
        .fetch_optional(&self.db)
        .await?;
        Ok(row.map(|r| linked(&r)))
    }

    async fn linked_by_name(&self, document: &Path, name: &str) -> Result<Option<LinkedAsset>> {
        let parts: Vec<&str> = name
            .split(['/', '\\'])
            .filter(|p| !p.is_empty())
            .collect();
        let Some(last) = parts.last() else {
            return Ok(None);
        };
        let has_extension = Path::new(last)
            .extension()
            .is_some_and(|e| crate::jobs::supported(Path::new(&format!("x.{}", e.to_string_lossy()))));
        let file_names: Vec<String> = if has_extension {
            vec![last.to_string()]
        } else {
            NOTE_EXTENSIONS.iter().map(|e| format!("{last}.{e}")).collect()
        };
        let folder = document.parent().map(|p| p.to_string_lossy().to_lowercase());
        for file_name in file_names {
            let escaped = file_name.replace('^', "^^").replace('%', "^%").replace('_', "^_");
            let rows = sqlx::query(&format!(
                "SELECT id,name,path,width,height FROM assets WHERE (path LIKE ? ESCAPE '^' OR path LIKE ? ESCAPE '^') AND {VISIBLE} LIMIT 200"
            ))
            .bind(format!("%\\{escaped}"))
            .bind(format!("%/{escaped}"))
            .fetch_all(&self.db)
            .await?;
            let mut wanted = parts.clone();
            let last_index = wanted.len() - 1;
            wanted[last_index] = &file_name;
            // Obsidian prefers the note next to this one, then the nearest.
            let best = rows
                .iter()
                .filter(|r| same_name(&r.get::<String, _>("path"), &wanted))
                .min_by_key(|r| {
                    let path: String = r.get("path");
                    let parent = Path::new(&path)
                        .parent()
                        .map(|p| p.to_string_lossy().to_lowercase());
                    (parent != folder, path.len())
                });
            if let Some(row) = best {
                return Ok(Some(linked(row)));
            }
        }
        Ok(None)
    }
}

fn linked(r: &sqlx::sqlite::SqliteRow) -> LinkedAsset {
    let path: String = r.get("path");
    LinkedAsset {
        id: r.get("id"),
        name: r.get("name"),
        kind: documents::kind_of(Path::new(&path)),
        width: r.get("width"),
        height: r.get("height"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn targets_resolve_against_the_document() {
        let doc = Path::new(r"C:\Notes\day\memo.md");
        assert_eq!(target_path(doc, "img/a b.png"), Some(PathBuf::from(r"C:\Notes\day\img\a b.png")));
        assert_eq!(target_path(doc, "img/a%20b.png"), Some(PathBuf::from(r"C:\Notes\day\img\a b.png")));
        assert_eq!(target_path(doc, "../other.md#top"), Some(PathBuf::from(r"C:\Notes\other.md")));
        assert_eq!(target_path(doc, "<./x.png>"), Some(PathBuf::from(r"C:\Notes\day\x.png")));
        assert_eq!(target_path(doc, r"D:\pics\y.jpg"), Some(PathBuf::from(r"D:\pics\y.jpg")));
        assert_eq!(target_path(doc, "https://example.com/a.png"), None);
        assert_eq!(target_path(doc, "mailto:a@example.com"), None);
        assert_eq!(target_path(doc, "#heading"), None);
    }

    #[test]
    fn wikilinks_drop_alias_and_heading() {
        assert_eq!(wikilink_target("note|別名"), "note");
        assert_eq!(wikilink_target("note#見出し"), "note");
        assert!(same_name(r"\\?\C:\Notes\Day\Note.md", &["day", "note.md"]));
        assert!(!same_name(r"\\?\C:\Notes\Other\Note.md", &["day", "note.md"]));
    }
}
