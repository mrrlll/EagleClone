//! Files opened by Windows, and the explicit import of a copy.
use crate::{documents, storage, Asset, Catalog};
use anyhow::{ensure, Result};
use sqlx::Row;
use std::{
    io::{BufReader, Read},
    path::{Path, PathBuf},
};

#[derive(serde::Serialize, ts_rs::TS)]
pub struct OpenResult {
    pub asset: Option<Asset>,
    pub error: Option<String>,
}

pub const STANDARD_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "apng", "webp", "gif", "bmp", "tif", "tiff", "svg", "ico", "psd", "avif",
    "pdf", "mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv", "mpg", "mpeg", "flv", "mp3", "wav",
    "flac", "m4a", "ogg", "opus", "aac", "aif", "aiff", "wma", "ttf", "otf", "txt", "md",
    "markdown", "json",
];

pub fn supports(path: &Path, sheets: bool) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            let ext = ext.to_ascii_lowercase();
            STANDARD_EXTENSIONS.contains(&ext.as_str())
                || (sheets && documents::SHEETS.contains(&ext.as_str()))
        })
}

#[derive(Clone)]
pub(crate) struct ViewSession {
    path: PathBuf,
    identity: Option<String>,
    opened_ms: f64,
}

pub fn is_external_id(id: &str) -> bool {
    id.starts_with("external-") || id.starts_with("recent-")
}

pub(crate) async fn initialize(db: &sqlx::SqlitePool) -> Result<()> {
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS external_recent(
            id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE COLLATE NOCASE,
            identity TEXT, opened_ms REAL NOT NULL
        );
        CREATE TABLE IF NOT EXISTS external_copies(
            original TEXT PRIMARY KEY COLLATE NOCASE, asset_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS external_copy_pending(
            original TEXT PRIMARY KEY COLLATE NOCASE, path TEXT NOT NULL, identity TEXT NOT NULL
        );",
    )
    .execute(db)
    .await?;
    Ok(())
}

impl Catalog {
    fn check_external_path(&self, path: &Path) -> Result<()> {
        ensure!(
            supports(path, self.sheets_enabled()),
            "この形式は外部から開けません"
        );
        ensure!(
            !path.starts_with(&self.directory) && !storage::is_recycle_path(path),
            "この場所のファイルは開けません"
        );
        Ok(())
    }

    async fn registered_at(&self, path: &Path) -> Result<Option<Asset>> {
        let identity = storage::identity(path);
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM assets WHERE deleted_ms IS NULL AND purged=0 AND missing=0
             AND (path=? OR identity=?) ORDER BY path=? DESC",
        )
        .bind(path.to_string_lossy().as_ref())
        .bind(identity)
        .bind(path.to_string_lossy().as_ref())
        .fetch_all(&self.db)
        .await?;
        for id in ids {
            if self.validated_source(&id).await.is_ok() {
                return Ok(Some(self.asset(&id).await?));
            }
        }
        Ok(None)
    }

    pub async fn open_external(&self, original: &Path) -> Result<Asset> {
        let path = tokio::fs::canonicalize(original).await?;
        self.check_external_path(&path)?;
        ensure!(
            tokio::fs::metadata(&path).await?.is_file(),
            "ファイルを指定してください"
        );
        let _guard = self.external_gate.lock().await;
        let raw = path
            .to_str()
            .ok_or_else(|| anyhow::anyhow!("パスを文字列に変換できません"))?;
        if let Some(asset) = self.registered_at(&path).await? {
            return self.finish_external_open(raw, asset).await;
        }

        let copied: Option<String> =
            sqlx::query_scalar("SELECT asset_id FROM external_copies WHERE original=?")
                .bind(raw)
                .fetch_optional(&self.db)
                .await?;
        if let Some(id) = copied {
            if let Ok(copy) = self.validated_source(&id).await {
                if self
                    .registered_at(&copy)
                    .await?
                    .is_some_and(|asset| asset.id == id)
                    && same_contents(path.clone(), copy).await.unwrap_or(false)
                {
                    return self.finish_external_open(raw, self.asset(&id).await?).await;
                }
            }
        }

        if self
            .active_source_paths()
            .await?
            .iter()
            .any(|root| path.starts_with(root))
        {
            self.index(path.clone(), false).await?;
            if let Some(asset) = self.registered_at(&path).await? {
                return self.finish_external_open(raw, asset).await;
            }
        }

        let identity = storage::identity(&path);
        let opened_ms = crate::inbox::now_ms();
        sqlx::query(
            "INSERT INTO external_recent(id,path,identity,opened_ms) VALUES(?,?,?,?)
             ON CONFLICT(path) DO UPDATE SET identity=excluded.identity,opened_ms=excluded.opened_ms",
        )
        .bind(format!("recent-{}", uuid::Uuid::new_v4()))
        .bind(raw)
        .bind(&identity)
        .bind(opened_ms)
        .execute(&self.db)
        .await?;
        let session = ViewSession {
            path,
            identity,
            opened_ms,
        };
        let id = {
            let mut sessions = self
                .external_sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let existing = sessions
                .iter()
                .find(|(_, s)| s.path == session.path && s.identity == session.identity);
            let id = existing
                .map(|(id, _)| id.clone())
                .unwrap_or_else(|| format!("external-{}", uuid::Uuid::new_v4()));
            sessions.insert(id.clone(), session);
            id
        };
        self.external_viewer_asset(&id).await
    }

    async fn finish_external_open(&self, original: &str, mut asset: Asset) -> Result<Asset> {
        let now = crate::inbox::now_ms();
        let mut tx = self.db.begin().await?;
        sqlx::query("UPDATE assets SET used_ms=? WHERE id=?")
            .bind(now)
            .bind(&asset.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM external_recent WHERE path=?")
            .bind(original)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        asset.used_ms = Some(now);
        Ok(asset)
    }

    pub async fn forget_external(&self, id: &str) -> Result<()> {
        sqlx::query("DELETE FROM external_recent WHERE id=?")
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    pub async fn reopen_external(&self, id: &str) -> Result<Asset> {
        let path: String = sqlx::query_scalar("SELECT path FROM external_recent WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        self.open_external(Path::new(&path)).await
    }

    pub(crate) async fn external_identity(&self, id: &str) -> Result<(PathBuf, Option<String>)> {
        let session = self.authorized_session(id).await?;
        Ok((session.path, session.identity))
    }

    pub async fn validated_view_source(&self, id: &str) -> Result<PathBuf> {
        if !is_external_id(id) {
            return self.validated_source(id).await;
        }
        let session = self.authorized_session(id).await?;
        self.check_view_session(&session)?;
        Ok(session.path)
    }

    fn check_view_session(&self, session: &ViewSession) -> Result<()> {
        let path = &session.path;
        self.check_external_path(path)?;
        ensure!(
            path.canonicalize()? == *path
                && path.is_file()
                && session
                    .identity
                    .as_ref()
                    .is_none_or(|key| storage::identity(path).as_ref() == Some(key)),
            "参照先を確認できません"
        );
        Ok(())
    }

    fn view_session(&self, id: &str) -> Result<ViewSession> {
        self.external_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("閲覧セッションがありません"))
    }

    async fn recent_session(&self, id: &str) -> Result<ViewSession> {
        let row = sqlx::query("SELECT path,identity,opened_ms FROM external_recent WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        Ok(ViewSession {
            path: PathBuf::from(row.get::<String, _>("path")),
            identity: row.get("identity"),
            opened_ms: row.get("opened_ms"),
        })
    }

    async fn authorized_session(&self, id: &str) -> Result<ViewSession> {
        if id.starts_with("recent-") {
            self.recent_session(id).await
        } else {
            self.view_session(id)
        }
    }

    pub(crate) async fn external_recent_asset(&self, id: &str) -> Result<Asset> {
        Ok(self.session_asset(id, self.recent_session(id).await?))
    }

    pub async fn external_viewer_asset(&self, id: &str) -> Result<Asset> {
        if !is_external_id(id) {
            return self.asset(id).await;
        }
        Ok(self.session_asset(id, self.view_session(id)?))
    }

    fn session_asset(&self, id: &str, session: ViewSession) -> Asset {
        let path = session.path.to_string_lossy().into_owned();
        let name = Path::new(&path)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let metadata = self
            .check_view_session(&session)
            .ok()
            .and_then(|()| session.path.metadata().ok());
        Asset {
            id: id.into(),
            kind: documents::kind_of(Path::new(&path)),
            path,
            name,
            missing: metadata.is_none(),
            size: metadata.map_or(0, |m| m.len() as i64),
            used_ms: Some(session.opened_ms),
            tags: String::new(),
            note: String::new(),
            rating: 0,
            width: 0,
            height: 0,
            indexed_ms: 0.0,
            modified_ms: 0.0,
            duration_ms: None,
            thumbnail: None,
            annotation_match: false,
        }
    }

    pub async fn import_external(&self, id: &str, folder: &Path) -> Result<Asset> {
        let _guard = self.external_gate.lock().await;
        ensure!(is_external_id(id), "未登録ファイルを指定してください");
        let original = self.validated_view_source(id).await?;
        let original_handle = crate::video::open_source(&original)?;
        #[cfg(windows)]
        {
            let expected = self.external_identity(id).await?.1;
            ensure!(
                expected.is_none_or(
                    |key| storage::identity_file(&original_handle).as_ref() == Some(&key)
                ),
                "原本のファイル ID が変わりました"
            );
        }
        let raw = original
            .to_str()
            .ok_or_else(|| anyhow::anyhow!("無効なパスです"))?;
        let copied: Option<String> =
            sqlx::query_scalar("SELECT asset_id FROM external_copies WHERE original=?")
                .bind(raw)
                .fetch_optional(&self.db)
                .await?;
        if let Some(existing) = copied {
            if let Ok(path) = self.validated_source(&existing).await {
                if self
                    .registered_at(&path)
                    .await?
                    .is_some_and(|asset| asset.id == existing)
                    && same_contents(original.clone(), path).await.unwrap_or(false)
                {
                    return self
                        .finish_external_open(raw, self.asset(&existing).await?)
                        .await;
                }
            }
        }
        let pending: Option<(String, String)> =
            sqlx::query_as("SELECT path,identity FROM external_copy_pending WHERE original=?")
                .bind(raw)
                .fetch_optional(&self.db)
                .await?;
        let mut recovered = None;
        if let Some((path, expected)) = pending {
            let path = PathBuf::from(path);
            if storage::identity(&path).as_ref() == Some(&expected)
                && same_contents(original.clone(), path.clone()).await?
            {
                recovered = Some(path);
            }
        }
        let target = if let Some(path) = recovered {
            path
        } else {
            tokio::fs::create_dir_all(folder).await?;
            let folder = tokio::fs::canonicalize(folder).await?;
            self.check_import_folder(&folder)?;
            let _folder_handle = storage::hold_location(&folder)?;
            let input = original.clone();
            let stage_folder = folder.clone();
            let staged = tokio::task::spawn_blocking(move || -> Result<_> {
                let mut input = crate::video::open_source(&input)?;
                let mut staged = tempfile::Builder::new()
                    .prefix(".eagleclone-")
                    .tempfile_in(stage_folder)?;
                std::io::copy(&mut input, staged.as_file_mut())?;
                staged.as_file().sync_all()?;
                Ok(staged)
            })
            .await??;
            let identity = storage::identity(staged.path())
                .ok_or_else(|| anyhow::anyhow!("コピーのファイル ID を確認できません"))?;
            let stem = original.file_stem().unwrap_or_default().to_string_lossy();
            let ext = format!(
                ".{}",
                original.extension().unwrap_or_default().to_string_lossy()
            );
            let staged = staged.into_temp_path();
            let mut number = 1;
            loop {
                let name = crate::naming::bounded_filename(&stem, &ext, number);
                let target = folder.join(name);
                number += 1;
                if target.try_exists()? {
                    continue;
                }
                sqlx::query(
                    "INSERT OR REPLACE INTO external_copy_pending(original,path,identity) VALUES(?,?,?)",
                ).bind(raw).bind(target.to_string_lossy().as_ref()).bind(&identity)
                    .execute(&self.db).await?;
                match crate::operations::move_no_replace(&staged, &target) {
                    Ok(()) => break target,
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => return Err(error.into()),
                }
            }
        };
        self.check_external_path(&target)?;
        ensure!(target.canonicalize()? == target, "コピー先が変更されました");
        ensure!(
            same_contents(original.clone(), target.clone()).await?,
            "原本が変更されました。コピーを確認してください"
        );
        self.index(target.clone(), false).await?;
        let mut asset = self
            .registered_at(&target)
            .await?
            .ok_or_else(|| anyhow::anyhow!("コピーを登録できません"))?;
        let now = crate::inbox::now_ms();
        let mut tx = self.db.begin().await?;
        sqlx::query("INSERT OR REPLACE INTO external_copies(original,asset_id) VALUES(?,?)")
            .bind(raw)
            .bind(&asset.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE assets SET used_ms=?,inbox_ms=coalesce(inbox_ms,?) WHERE id=?")
            .bind(now)
            .bind(now)
            .bind(&asset.id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM external_copy_pending WHERE original=?")
            .bind(raw)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM external_recent WHERE path=?")
            .bind(raw)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        asset.used_ms = Some(now);
        drop(original_handle);
        Ok(asset)
    }

    fn check_import_folder(&self, folder: &Path) -> Result<()> {
        ensure!(
            !folder.starts_with(&self.directory) && !storage::is_recycle_path(folder),
            "この場所にはインポートできません"
        );
        Ok(())
    }
}

async fn same_contents(a: PathBuf, b: PathBuf) -> Result<bool> {
    tokio::task::spawn_blocking(move || -> Result<bool> {
        let a = crate::video::open_source(&a)?;
        let b = crate::video::open_source(&b)?;
        let mut remaining = a.metadata()?.len();
        if remaining != b.metadata()?.len() {
            return Ok(false);
        }
        let mut a = BufReader::new(a);
        let mut b = BufReader::new(b);
        let mut left = vec![0; 64 * 1024];
        let mut right = vec![0; left.len()];
        while remaining > 0 {
            let n = remaining.min(left.len() as u64) as usize;
            a.read_exact(&mut left[..n])?;
            b.read_exact(&mut right[..n])?;
            if left[..n] != right[..n] {
                return Ok(false);
            }
            remaining -= n as u64;
        }
        Ok(true)
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    async fn resumes_a_published_copy_without_overwrite_and_keeps_changed_originals() -> Result<()>
    {
        let root = tempfile::tempdir()?;
        let data = root.path().join("library");
        let original = root.path().join("書類 原本.TXT");
        let invalid_destination = root.path().join("file.txt");
        let destination = root.path().join("import");
        std::fs::write(&original, "first version")?;
        std::fs::write(&invalid_destination, "keep me")?;
        std::fs::create_dir(&destination)?;
        let target = destination.join("書類 原本.TXT");
        let occupied = destination.join("書類 原本 (2).TXT");
        std::fs::write(&target, "first version")?;
        std::fs::write(&occupied, "other file")?;

        let catalog = Catalog::open(&data).await?;
        let outside = catalog.open_external(&original).await?;
        assert!(outside.id.starts_with("external-"));
        assert!(catalog.read_text(&outside.id).await?.read_only);
        assert!(catalog
            .write_text(&outside.id, "denied".into(), None)
            .await
            .is_err());
        assert!(catalog
            .import_external(&outside.id, &invalid_destination)
            .await
            .is_err());
        assert_eq!(std::fs::read_to_string(&invalid_destination)?, "keep me");

        // The file was published and the process stopped before catalog registration.
        let original = original.canonicalize()?;
        let target = target.canonicalize()?;
        sqlx::query("INSERT INTO external_copy_pending(original,path,identity) VALUES(?,?,?)")
            .bind(original.to_str().unwrap())
            .bind(target.to_str().unwrap())
            .bind(storage::identity(&target))
            .execute(&catalog.db)
            .await?;
        drop(catalog);
        let catalog = Catalog::open(&data).await?;
        assert!(catalog.external_viewer_asset(&outside.id).await.is_err());
        let outside = catalog.open_external(&original).await?;
        let imported = catalog.import_external(&outside.id, &destination).await?;
        assert_eq!(Path::new(&imported.path), target);
        assert_eq!(catalog.open_external(&original).await?.id, imported.id);
        assert_eq!(std::fs::read_dir(&destination)?.count(), 2);

        std::fs::write(&original, "other version")?;
        let outside = catalog.open_external(&original).await?;
        assert!(outside.id.starts_with("external-"));
        let second = catalog.import_external(&outside.id, &destination).await?;
        assert_eq!(second.name, "書類 原本 (3).TXT");
        assert_eq!(std::fs::read_to_string(original)?, "other version");
        assert_eq!(std::fs::read_to_string(target)?, "first version");
        assert_eq!(std::fs::read_to_string(occupied)?, "other file");
        Ok(())
    }

    #[tokio::test]
    async fn registered_files_and_unscanned_source_children_enter_normal_history() -> Result<()> {
        let root = tempfile::tempdir()?;
        let catalog = Catalog::open(&root.path().join("library")).await?;
        let source = root.path().join("source");
        std::fs::create_dir(&source)?;
        catalog.register_source(&source).await?;
        let child = source.join("new.TXT");
        let sibling = source.join("later.txt");
        std::fs::write(&child, "first")?;
        std::fs::write(&sibling, "second")?;
        let single = root.path().join("single.txt");
        std::fs::write(&single, "third")?;
        catalog.register(vec![single.to_string_lossy().into_owned()]).await?;
        let before = catalog.registered_at(&single.canonicalize()?).await?.unwrap();
        assert_eq!(catalog.open_external(&single).await?.id, before.id);
        let added = catalog.open_external(&child).await?;
        assert!(!is_external_id(&added.id));
        assert!(catalog.asset(&added.id).await?.used_ms.is_some());
        assert!(catalog.registered_at(&sibling.canonicalize()?).await?.is_none());
        let history: i64 = sqlx::query_scalar("SELECT count(*) FROM external_recent")
            .fetch_one(&catalog.db).await?;
        assert_eq!(history, 0);
        Ok(())
    }

    #[test]
    fn explorer_formats_match_standard_catalog_formats() {
        assert_eq!(STANDARD_EXTENSIONS.len(), 40);
        for ext in STANDARD_EXTENSIONS {
            let filename = format!("sample.{}", ext.to_ascii_uppercase());
            assert!(supports(Path::new(&filename), false));
            assert!(crate::jobs::supported(Path::new(&filename)));
        }
        for ext in documents::SHEETS {
            let filename = format!("sample.{ext}");
            assert!(!supports(Path::new(&filename), false));
            assert!(supports(Path::new(&filename), true));
        }
        assert!(!supports(Path::new("sample.html"), true));
    }
}
