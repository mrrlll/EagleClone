//! External rename history and explicit decisions about reused paths.
use crate::{normalized, search::asset_from_row, storage, Asset, Catalog};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::{Row, Sqlite, Transaction};
use std::{
    path::PathBuf,
    sync::atomic::Ordering,
    time::{SystemTime, UNIX_EPOCH},
};

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
        * 1000.
}
#[derive(Clone, Serialize, Deserialize, ts_rs::TS)]
pub struct LinkCandidate {
    pub asset: Asset,
    pub identity: Option<String>,
    pub modified: String,
}
#[derive(Clone, Serialize, Deserialize, ts_rs::TS)]
pub struct LinkReview {
    pub id: String,
    pub old_path: String,
    pub previous: LinkCandidate,
    pub replacement: LinkCandidate,
    pub created_ms: f64,
}
#[derive(Serialize, ts_rs::TS)]
pub struct LinkReviewPage {
    pub items: Vec<LinkReview>,
    pub total: u32,
}
#[derive(Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum LinkChoice {
    KeepRenamed,
    UseReplacement,
}

fn candidate(row: &sqlx::sqlite::SqliteRow) -> LinkCandidate {
    LinkCandidate {
        asset: asset_from_row(row),
        identity: row.get("identity"),
        modified: row.get("modified"),
    }
}
fn same(a: &LinkCandidate, b: &LinkCandidate) -> bool {
    (
        &a.asset.id,
        &a.asset.path,
        &a.asset.name,
        &a.asset.tags,
        &a.asset.note,
        a.asset.rating,
        a.asset.size,
        &a.identity,
        &a.modified,
    ) == (
        &b.asset.id,
        &b.asset.path,
        &b.asset.name,
        &b.asset.tags,
        &b.asset.note,
        b.asset.rating,
        b.asset.size,
        &b.identity,
        &b.modified,
    )
}
async fn fetch(tx: &mut Transaction<'_, Sqlite>, id: &str) -> Result<sqlx::sqlite::SqliteRow> {
    Ok(sqlx::query("SELECT * FROM assets WHERE id=?")
        .bind(id)
        .fetch_one(&mut **tx)
        .await?)
}
fn hold_file(expected: &LinkCandidate) -> Result<std::fs::File> {
    let path = PathBuf::from(&expected.asset.path);
    ensure!(
        !std::fs::symlink_metadata(&path)?.file_type().is_symlink(),
        "参照先が変更されています。再走査してください"
    );
    ensure!(
        path.canonicalize()? == path,
        "参照先フォルダが変更されています。再走査してください"
    );
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // deny replacement, writes and renames until the DB commit
    }
    let file = options.open(path)?;
    let meta = file.metadata()?;
    #[cfg(windows)]
    let identity = storage::identity_file(&file);
    #[cfg(not(windows))]
    let identity = storage::identity(&PathBuf::from(&expected.asset.path));
    ensure!(
        meta.is_file()
            && meta.len() as i64 == expected.asset.size
            && format!("{:?}", meta.modified()?) == expected.modified
            && identity == expected.identity,
        "確認中に画像が変更されました。再走査してから確認をやり直してください"
    );
    Ok(file)
}
impl Catalog {
    pub async fn link_review_count(&self) -> Result<u32> {
        if !self.has_location_history.load(Ordering::Relaxed) {
            return Ok(0);
        }
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM link_reviews r JOIN external_locations h ON h.id=r.history_id JOIN assets a ON a.id=h.asset_id JOIN assets n ON n.id=r.new_asset_id WHERE r.state='pending' AND h.retired=0 AND a.id<>n.id").fetch_one(&self.db).await?;
        Ok(count as u32)
    }
    pub(crate) async fn detect_path_reuse(&self, path: &str, id: &str) -> Result<()> {
        if !self.has_location_history.load(Ordering::Relaxed) {
            return Ok(());
        }
        let matches: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM external_locations WHERE old_path=? AND retired=0 AND asset_id<>?)").bind(path).bind(id).fetch_one(&self.db).await?;
        if !matches {
            return Ok(());
        }
        sqlx::query("INSERT OR IGNORE INTO link_reviews(id,history_id,new_asset_id,created_ms) SELECT lower(hex(randomblob(16))),h.id,?,? FROM external_locations h JOIN assets a ON a.id=h.asset_id WHERE h.old_path=? AND h.retired=0 AND h.asset_id<>? AND a.path<>h.old_path")
            .bind(id).bind(now()).bind(path).bind(id).execute(&self.db).await?;
        Ok(())
    }
    pub async fn link_reviews(&self, offset: i64) -> Result<LinkReviewPage> {
        let _guard = self.mutation_gate.read().await;
        let mut tx = self.db.begin().await?;
        let base = " FROM link_reviews r JOIN external_locations h ON h.id=r.history_id JOIN assets a ON a.id=h.asset_id JOIN assets n ON n.id=r.new_asset_id WHERE r.state='pending' AND h.retired=0 AND a.id<>n.id";
        let total: i64 = sqlx::query_scalar(&format!("SELECT count(*){base}"))
            .fetch_one(&mut *tx)
            .await?;
        let rows = sqlx::query(&format!("SELECT r.id,r.created_ms,h.old_path,h.asset_id,r.new_asset_id{base} ORDER BY r.created_ms,r.id LIMIT 32 OFFSET ?"))
            .bind(offset.max(0)).fetch_all(&mut *tx).await?;
        let mut items = vec![];
        for row in rows {
            let previous = candidate(&fetch(&mut tx, &row.get::<String, _>("asset_id")).await?);
            let replacement =
                candidate(&fetch(&mut tx, &row.get::<String, _>("new_asset_id")).await?);
            items.push(LinkReview {
                id: row.get("id"),
                old_path: row.get("old_path"),
                previous,
                replacement,
                created_ms: row.get("created_ms"),
            });
        }
        tx.commit().await?;
        Ok(LinkReviewPage {
            items,
            total: total as u32,
        })
    }
    pub async fn resolve_link_review(
        &self,
        expected: LinkReview,
        choice: LinkChoice,
    ) -> Result<Asset> {
        let _guard = self.mutation_gate.write().await;
        if matches!(choice, LinkChoice::UseReplacement) {
            storage::backup(&self.db, &self.directory, true).await?;
        }
        let mut tx = self.db.begin().await?;
        let review = sqlx::query("SELECT h.id AS history_id,h.asset_id,h.old_path,r.new_asset_id FROM link_reviews r JOIN external_locations h ON h.id=r.history_id WHERE r.id=? AND r.state='pending' AND h.retired=0")
            .bind(&expected.id).fetch_one(&mut *tx).await?;
        let old_id: String = review.get("asset_id");
        let new_id: String = review.get("new_asset_id");
        let old_path: String = review.get("old_path");
        let history_id: String = review.get("history_id");
        ensure!(
            old_id == expected.previous.asset.id
                && new_id == expected.replacement.asset.id
                && old_id != new_id
                && old_path == expected.old_path,
            "確認内容が変わっています。画面を更新してください"
        );
        let old_row = fetch(&mut tx, &old_id).await?;
        let new_row = fetch(&mut tx, &new_id).await?;
        let old = candidate(&old_row);
        let new = candidate(&new_row);
        ensure!(
            same(&old, &expected.previous) && same(&new, &expected.replacement),
            "確認中に登録情報が変わりました。画面を更新して確認し直してください"
        );
        let mut held = vec![];
        if matches!(choice, LinkChoice::UseReplacement) {
            ensure!(
                !PathBuf::from(&new.asset.path).starts_with(&self.directory),
                "アプリの管理フォルダは指定できません"
            );
            let new_snapshot = new.clone();
            held.push(tokio::task::spawn_blocking(move || hold_file(&new_snapshot)).await??);
            let previous_exists = PathBuf::from(&old.asset.path).try_exists()?;
            if previous_exists {
                ensure!(
                    !PathBuf::from(&old.asset.path).starts_with(&self.directory),
                    "アプリの管理フォルダは指定できません"
                );
                let old_snapshot = old.clone();
                held.push(tokio::task::spawn_blocking(move || hold_file(&old_snapshot)).await??);
            }
            let colors_old = sqlx::query("SELECT l,a,b FROM asset_colors WHERE asset_id=?")
                .bind(&old_id)
                .fetch_all(&mut *tx)
                .await?;
            let colors_new = sqlx::query("SELECT l,a,b FROM asset_colors WHERE asset_id=?")
                .bind(&new_id)
                .fetch_all(&mut *tx)
                .await?;
            let mut seen = std::collections::HashSet::new();
            let tags = format!("{},{}", old.asset.tags, new.asset.tags)
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty() && seen.insert((*s).to_owned()))
                .collect::<Vec<_>>()
                .join(",");
            let mut note = old.asset.note.clone();
            if !new.asset.note.is_empty() && new.asset.note != note {
                if !note.is_empty() {
                    note.push_str("\n\n--- 引き継ぎ先のメモ ---\n");
                }
                note.push_str(&new.asset.note);
            }
            let default_name = PathBuf::from(&new.asset.path)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            if new.asset.name != default_name && new.asset.name != old.asset.name {
                note.push_str(&format!("\n\n引き継ぎ先の表示名: {}", new.asset.name));
            }
            sqlx::query("INSERT OR IGNORE INTO collection_assets SELECT collection_id,? FROM collection_assets WHERE asset_id=?").bind(&old_id).bind(&new_id).execute(&mut *tx).await?;
            // Preserve other unresolved generations of the adopted item's
            // history when its temporary ID is merged into the stable ID.
            sqlx::query("UPDATE external_locations SET asset_id=? WHERE asset_id=?")
                .bind(&old_id)
                .bind(&new_id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE OR IGNORE link_reviews SET new_asset_id=? WHERE new_asset_id=? AND state='pending' AND id<>?").bind(&old_id).bind(&new_id).bind(&expected.id).execute(&mut *tx).await?;
            sqlx::query("UPDATE link_reviews SET state='superseded' WHERE new_asset_id=? AND state='pending' AND id<>?").bind(&new_id).bind(&expected.id).execute(&mut *tx).await?;
            sqlx::query("UPDATE link_reviews SET state='superseded' WHERE state='pending' AND id<>? AND EXISTS(SELECT 1 FROM external_locations h WHERE h.id=link_reviews.history_id AND h.asset_id=link_reviews.new_asset_id)").bind(&expected.id).execute(&mut *tx).await?;
            let previous_annotations: Vec<String> = if previous_exists {
                sqlx::query_scalar("SELECT id FROM annotations WHERE asset_id=?")
                    .bind(&old_id)
                    .fetch_all(&mut *tx)
                    .await?
            } else {
                vec![]
            };
            crate::annotations::transfer(&mut tx, &new_id, &old_id).await?;
            crate::pdf_bookmarks::transfer(&mut tx, &new_id, &old_id).await?;
            crate::pdf_readings::transfer(&mut tx, &new_id, &old_id).await?;
            let previous_captures: Vec<String> = if previous_exists {
                sqlx::query_scalar("SELECT id FROM collector_imports WHERE asset_id=?")
                    .bind(&old_id)
                    .fetch_all(&mut *tx)
                    .await?
            } else {
                vec![]
            };
            crate::collector::transfer(&mut tx, &new_id, &old_id).await?;
            sqlx::query("DELETE FROM assets WHERE id=?")
                .bind(&new_id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE assets SET path=?,name=?,tags=?,note=?,rating=?,width=?,height=?,size=?,missing=0,thumbnail=?,identity=?,modified=?,format=?,modified_ms=?,duration_ms=?,video_codec=?,search=? WHERE id=?")
                .bind(&new.asset.path).bind(&old.asset.name).bind(&tags).bind(&note).bind(old.asset.rating.max(new.asset.rating))
                .bind(new.asset.width).bind(new.asset.height).bind(new.asset.size).bind(&new.asset.thumbnail).bind(&new.identity).bind(&new.modified)
                .bind(new_row.get::<String,_>("format")).bind(new_row.get::<f64,_>("modified_ms"))
                .bind(new_row.get::<Option<f64>,_>("duration_ms")).bind(new_row.get::<Option<String>,_>("video_codec"))
                .bind(normalized(&format!("{} {} {tags} {note}", old.asset.name,new.asset.path))).bind(&old_id).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM asset_colors WHERE asset_id=?")
                .bind(&old_id)
                .execute(&mut *tx)
                .await?;
            if previous_exists {
                let separate = uuid::Uuid::new_v4().to_string();
                let name = PathBuf::from(&old.asset.path)
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                sqlx::query("INSERT INTO assets(id,path,name,width,height,size,thumbnail,identity,modified,format,modified_ms,indexed_ms,duration_ms,video_codec,search) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
                    .bind(&separate).bind(&old.asset.path).bind(&name).bind(old.asset.width).bind(old.asset.height).bind(old.asset.size).bind(&old.asset.thumbnail).bind(&old.identity).bind(&old.modified)
                    .bind(old_row.get::<String,_>("format")).bind(old_row.get::<f64,_>("modified_ms")).bind(now())
                    .bind(old_row.get::<Option<f64>,_>("duration_ms")).bind(old_row.get::<Option<String>,_>("video_codec"))
                    .bind(normalized(&format!("{name} {}",old.asset.path))).execute(&mut *tx).await?;
                for annotation_id in previous_annotations {
                    sqlx::query("UPDATE annotations SET asset_id=? WHERE id=? AND asset_id=?")
                        .bind(&separate)
                        .bind(annotation_id)
                        .bind(&old_id)
                        .execute(&mut *tx)
                        .await?;
                }
                for capture_id in previous_captures {
                    sqlx::query(
                        "UPDATE collector_imports SET asset_id=? WHERE id=? AND asset_id=?",
                    )
                    .bind(&separate)
                    .bind(&capture_id)
                    .bind(&old_id)
                    .execute(&mut *tx)
                    .await?;
                }
                for row in colors_old {
                    sqlx::query("INSERT INTO asset_colors VALUES(?,?,?,?)")
                        .bind(&separate)
                        .bind(row.get::<f64, _>("l"))
                        .bind(row.get::<f64, _>("a"))
                        .bind(row.get::<f64, _>("b"))
                        .execute(&mut *tx)
                        .await?;
                }
                sqlx::query("UPDATE cache_files SET asset_id=? WHERE asset_id=?")
                    .bind(separate)
                    .bind(&old_id)
                    .execute(&mut *tx)
                    .await?;
            }
            for row in colors_new {
                sqlx::query("INSERT INTO asset_colors VALUES(?,?,?,?)")
                    .bind(&old_id)
                    .bind(row.get::<f64, _>("l"))
                    .bind(row.get::<f64, _>("a"))
                    .bind(row.get::<f64, _>("b"))
                    .execute(&mut *tx)
                    .await?;
            }
            sqlx::query("UPDATE cache_files SET asset_id=? WHERE asset_id=?")
                .bind(&old_id)
                .bind(&new_id)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("UPDATE link_reviews SET state='resolved',choice=? WHERE id=?")
            .bind(if matches!(choice, LinkChoice::KeepRenamed) {
                "keep_renamed"
            } else {
                "use_replacement"
            })
            .bind(&expected.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "UPDATE link_reviews SET state='superseded' WHERE state='pending' AND history_id=?",
        )
        .bind(&history_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query("UPDATE external_locations SET retired=1 WHERE id=?")
            .bind(&history_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        drop(held);
        let active: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM external_locations WHERE retired=0)")
                .fetch_one(&self.db)
                .await?;
        self.has_location_history.store(active, Ordering::Relaxed);
        self.asset(&old_id).await
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    #[test]
    fn confirmed_files_cannot_be_changed_while_the_reference_is_committed() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let path = temp.path().join("image.png");
        image::RgbImage::new(20, 30).save(&path)?;
        let path = path.canonicalize()?;
        let metadata = std::fs::metadata(&path)?;
        let original = std::fs::read(&path)?;
        let candidate = LinkCandidate {
            asset: Asset {
                id: "test".into(),
                path: path.to_string_lossy().into(),
                name: "image.png".into(),
                tags: "".into(),
                note: "".into(),
                rating: 0,
                width: 20,
                height: 30,
                size: metadata.len() as i64,
                missing: false,
                thumbnail: None,
                kind: crate::MediaKind::Image,
                duration_ms: None,
                indexed_ms: 0.,
                modified_ms: 0.,
                used_ms: None,
                annotation_match: false,
            },
            identity: storage::identity(&path),
            modified: format!("{:?}", metadata.modified()?),
        };
        let held = hold_file(&candidate)?;
        assert!(std::fs::write(&path, b"changed").is_err());
        let target = path.with_file_name("moved.png");
        assert!(std::fs::rename(&path, &target).is_err());
        assert_eq!(std::fs::read(&path)?, original);
        drop(held);
        std::fs::rename(path, target)?;
        Ok(())
    }
}
