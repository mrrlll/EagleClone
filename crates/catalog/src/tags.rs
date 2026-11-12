//! Library-wide tag edits. Tags are stored as a comma-separated list on each
//! file, so renaming or deleting a tag rewrites every file that carries it.
use crate::{normalized, search::Filter, Catalog};
use anyhow::{ensure, Result};
use sqlx::Row;

fn valid(name: &str) -> Result<String> {
    let name = name.trim();
    ensure!(
        !name.is_empty() && !name.contains(',') && name.len() <= 256,
        "タグ名を入力してください（カンマは使えません）"
    );
    Ok(name.to_string())
}

/// Replaces a tag inside saved smart-folder rules. Returns whether anything changed.
fn rename_in_filter(filter: &mut Filter, from: &str, to: &str) -> bool {
    match filter {
        Filter::All { rules } | Filter::Any { rules } => rules
            .iter_mut()
            .fold(false, |changed, rule| rename_in_filter(rule, from, to) || changed),
        Filter::Not { rule } => rename_in_filter(rule, from, to),
        Filter::Tag { value } if value.trim() == from => {
            *value = to.to_string();
            true
        }
        Filter::Tags { values, .. } if values.iter().any(|v| v.trim() == from) => {
            let mut seen = std::collections::HashSet::new();
            *values = values
                .iter()
                .map(|v| if v.trim() == from { to.to_string() } else { v.clone() })
                .filter(|v| seen.insert(v.clone()))
                .collect();
            true
        }
        _ => false,
    }
}

impl Catalog {
    /// Renames a tag on every file. Renaming onto an existing tag merges the
    /// two. Smart folders that name the tag are updated too.
    pub async fn rename_tag(&self, from: String, to: String) -> Result<u32> {
        let from = valid(&from)?;
        let to = valid(&to)?;
        if from == to {
            return Ok(0);
        }
        self.rewrite_tag(&from, Some(&to)).await
    }
    /// Removes a tag from every file. Smart folders keep their rules.
    pub async fn delete_tag(&self, name: String) -> Result<u32> {
        let name = valid(&name)?;
        self.rewrite_tag(&name, None).await
    }
    async fn rewrite_tag(&self, from: &str, to: Option<&str>) -> Result<u32> {
        let _guard = self.mutation_gate.write().await;
        let mut tx = self.db.begin().await?;
        let rows = sqlx::query(
            "SELECT id,path,name,tags,note FROM assets WHERE purged=0 AND instr(',' || tags || ',', ?)>0",
        )
        .bind(format!(",{from},"))
        .fetch_all(&mut *tx)
        .await?;
        for row in &rows {
            let mut seen = std::collections::HashSet::new();
            let tags = row
                .get::<String, _>("tags")
                .split(',')
                .map(str::trim)
                .filter_map(|tag| if tag == from { to } else { Some(tag) })
                .filter(|tag| !tag.is_empty() && seen.insert(tag.to_string()))
                .collect::<Vec<_>>()
                .join(",");
            let (name, path, note): (String, String, String) =
                (row.get("name"), row.get("path"), row.get("note"));
            sqlx::query("UPDATE assets SET tags=?,search=? WHERE id=?")
                .bind(&tags)
                .bind(normalized(&format!("{name} {path} {tags} {note}")))
                .bind(row.get::<String, _>("id"))
                .execute(&mut *tx)
                .await?;
        }
        // Group membership follows the tag: renamed (merged) or removed.
        if let Some(to) = to {
            sqlx::query("INSERT OR IGNORE INTO tag_group_members(group_id,tag) SELECT group_id,? FROM tag_group_members WHERE tag=?")
                .bind(to)
                .bind(from)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("DELETE FROM tag_group_members WHERE tag=?")
            .bind(from)
            .execute(&mut *tx)
            .await?;
        // A favourite stays a favourite under its new name.
        if let Some(to) = to {
            sqlx::query("INSERT OR IGNORE INTO tag_favorites(tag) SELECT ? FROM tag_favorites WHERE tag=?")
                .bind(to)
                .bind(from)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("DELETE FROM tag_favorites WHERE tag=?")
            .bind(from)
            .execute(&mut *tx)
            .await?;
        if let Some(to) = to {
            let saved = sqlx::query("SELECT id,filter FROM collections WHERE filter IS NOT NULL")
                .fetch_all(&mut *tx)
                .await?;
            for row in saved {
                let mut filter: Filter = serde_json::from_str(row.get("filter"))?;
                if rename_in_filter(&mut filter, from, to) {
                    sqlx::query("UPDATE collections SET filter=? WHERE id=?")
                        .bind(serde_json::to_string(&filter)?)
                        .bind(row.get::<String, _>("id"))
                        .execute(&mut *tx)
                        .await?;
                }
            }
        }
        tx.commit().await?;
        Ok(rows.len() as u32)
    }
}
