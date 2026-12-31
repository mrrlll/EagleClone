//! Files opened by Windows, and the explicit import of a copy.
use crate::{documents, storage, Asset, Catalog};
use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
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
    digest: Option<String>,
    file_version: Option<String>,
    owners: std::collections::HashSet<String>,
    idle_since: std::time::Instant,
}

pub fn is_external_id(id: &str) -> bool {
    id.starts_with("external-") || id.starts_with("recent-")
}

pub(crate) async fn initialize(db: &sqlx::SqlitePool) -> Result<()> {
    let mut tx = db.begin().await?;
    let prior: Option<String> = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='external_recent'",
    )
    .fetch_optional(&mut *tx)
    .await?;
    if prior
        .as_ref()
        .is_some_and(|sql| !sql.contains("UNIQUE(path, identity)"))
    {
        sqlx::raw_sql(
            "DROP TRIGGER IF EXISTS external_recent_register;
            ALTER TABLE external_recent RENAME TO external_recent_before_identity;",
        )
        .execute(&mut *tx)
        .await?;
    }
    let pending_path_key: Option<i64> = sqlx::query_scalar(
        "SELECT pk FROM pragma_table_info('external_copy_pending') WHERE name='path'",
    )
    .fetch_optional(&mut *tx)
    .await?;
    if pending_path_key == Some(0) {
        sqlx::query("ALTER TABLE external_copy_pending RENAME TO external_copy_pending_before_attempts")
            .execute(&mut *tx)
            .await?;
    }
    sqlx::raw_sql(
        "CREATE TABLE IF NOT EXISTS external_recent(
            id TEXT PRIMARY KEY, path TEXT NOT NULL COLLATE NOCASE,
            identity TEXT NOT NULL, opened_ms REAL NOT NULL, UNIQUE(path, identity)
        );
        CREATE TABLE IF NOT EXISTS external_copies(
            original TEXT PRIMARY KEY COLLATE NOCASE, asset_id TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS external_copy_pending(
            original TEXT NOT NULL COLLATE NOCASE, path TEXT NOT NULL, identity TEXT NOT NULL,
            PRIMARY KEY(original, path, identity)
        );
        CREATE INDEX IF NOT EXISTS external_pending_asset ON external_copy_pending(path, identity);
        CREATE TRIGGER IF NOT EXISTS external_recent_register
        AFTER UPDATE OF identity ON assets
        WHEN new.identity IS NOT NULL AND new.missing=0 AND new.deleted_ms IS NULL AND new.purged=0
        BEGIN
            UPDATE assets SET used_ms=MAX(COALESCE(used_ms,0), (
                SELECT opened_ms FROM external_recent WHERE path=new.path AND identity=new.identity
            )) WHERE id=new.id AND EXISTS (
                SELECT 1 FROM external_recent WHERE path=new.path AND identity=new.identity
            );
            DELETE FROM external_recent WHERE path=new.path AND identity=new.identity;
        END;
        UPDATE assets SET identity=identity WHERE identity IS NOT NULL AND EXISTS (
            SELECT 1 FROM external_recent r WHERE r.path=assets.path AND r.identity=assets.identity
        );",
    )
    .execute(&mut *tx)
    .await?;
    if prior
        .as_ref()
        .is_some_and(|sql| !sql.contains("UNIQUE(path, identity)"))
    {
        sqlx::raw_sql("INSERT INTO external_recent(id,path,identity,opened_ms)
            SELECT id,path,COALESCE(identity,''),opened_ms FROM external_recent_before_identity;
            DROP TABLE external_recent_before_identity;
            UPDATE assets SET identity=identity WHERE identity IS NOT NULL AND EXISTS (
                SELECT 1 FROM external_recent r WHERE r.path=assets.path AND r.identity=assets.identity
            );").execute(&mut *tx).await?;
    }
    if pending_path_key == Some(0) {
        sqlx::raw_sql(
            "INSERT INTO external_copy_pending(original,path,identity)
             SELECT original,path,identity FROM external_copy_pending_before_attempts;
             DROP TABLE external_copy_pending_before_attempts;",
        )
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

impl Catalog {
    pub async fn count_new_dropped_reader_files(&self, paths: Vec<String>, existing_ids: Vec<String>) -> Result<u32> {
        let mut existing = std::collections::HashSet::new();
        let mut references = std::collections::HashMap::<String, Vec<Option<String>>>::new();
        for key in existing_ids {
            match serde_json::from_str::<(String, Option<String>)>(&key) {
                Ok((id, _)) if is_external_id(&id) => { existing.insert(id); }
                Ok((id, identity)) => references.entry(id).or_default().push(identity),
                Err(_) => { existing.insert(key); }
            }
        }
        let mut seen = std::collections::HashSet::new();
        let mut count = 0;
        for path in paths {
            if !Path::new(&path).is_absolute() {
                continue;
            }
            let Ok(path) = tokio::fs::canonicalize(path).await else { continue };
            if !seen.insert(path.clone()) || self.check_external_path(&path).is_err() {
                continue;
            }
            let Ok(metadata) = path.metadata() else { continue };
            if !metadata.is_file() { continue }
            let version = crate::documents::revision(&metadata);
            if let Some(asset) = self.registered_at(&path).await? {
                if Path::new(&asset.path) == path {
                    let mut already_open = existing.contains(&asset.id);
                    if let Some(identities) = references.get(&asset.id) {
                        let current = storage::identity(&path);
                        for old in identities {
                            if self.reader_identity_matches(&asset.id, old.as_deref(), current.as_deref()).await? {
                                already_open = true;
                                break;
                            }
                        }
                    }
                    count += u32::from(!already_open);
                    continue;
                }
            }
            let identity = storage::identity(&path);
            let in_memory = self.external_sessions.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|(id, session)| {
                existing.contains(id) && session.path == path && session.identity == identity
                    && session.file_version.as_deref() == Some(version.as_str())
            });
            let saved: Vec<String> = sqlx::query_scalar("SELECT id FROM reader_external WHERE path=? AND identity=? AND file_version=?")
                .bind(path.to_string_lossy().as_ref()).bind(identity.as_deref().unwrap_or_default())
                .bind(version)
                .fetch_all(&self.db).await?;
            if !in_memory && !saved.iter().any(|id| existing.contains(id)) {
                count += 1;
            }
        }
        Ok(count)
    }

    /// Opens a Windows drop for viewing only. The normal external-open flow
    /// can index files, update recent history, or follow an imported copy.
    pub async fn open_dropped_reader_file(&self, original: &Path, owner: &str) -> Result<Asset> {
        ensure!(original.is_absolute(), "絶対パスでファイルを指定してください");
        let path = tokio::fs::canonicalize(original).await?;
        self.check_external_path(&path)?;
        ensure!(tokio::fs::metadata(&path).await?.is_file(), "ファイルを指定してください");
        let _guard = self.external_gate.lock().await;
        if let Some(asset) = self.registered_at(&path).await? {
            if Path::new(&asset.path) == path {
                return Ok(asset);
            }
        }
        let session = reader_session(path).await?;
        self.check_view_session(&session)?;
        let id = self.reader_session_id(&session).await?
            .unwrap_or_else(|| format!("external-{}", uuid::Uuid::new_v4()));
        Ok(self.activate_reader_session(&id, session, owner))
    }

    pub async fn remember_reader_file(&self, id: &str) -> Result<String> {
        if !is_external_id(id) {
            return Ok(id.to_owned());
        }
        let _guard = self.external_gate.lock().await;
        let mut session = self.authorized_session(id).await?;
        self.check_view_session(&session)?;
        self.check_external_path(&session.path)?;
        if session.digest.is_none() {
            session = reader_session(session.path).await?;
        }
        if let Some(saved) = self.reader_session_id(&session).await? {
            return Ok(saved);
        }
        if id.starts_with("external-") {
            return Ok(id.to_owned());
        }
        let id = format!("external-{}", uuid::Uuid::new_v4());
        self.external_sessions.lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), session);
        Ok(id)
    }

    async fn reader_session_id(&self, session: &ViewSession) -> Result<Option<String>> {
        let path = session.path.to_str().context("パスを文字列に変換できません")?;
        let digest = session.digest.as_deref().context("ファイルの内容を確認できません")?;
        let saved = sqlx::query_scalar(
            "SELECT id FROM reader_external WHERE path=? AND identity=? AND digest=?",
        )
        .bind(path)
        .bind(session.identity.as_deref().unwrap_or_default())
        .bind(digest)
        .fetch_optional(&self.db)
        .await?;
        Ok(saved.or_else(|| {
            self.external_sessions.lock().unwrap_or_else(|e| e.into_inner()).iter().find_map(|(id, existing)| {
                (existing.path == session.path && existing.identity == session.identity && existing.digest == session.digest).then(|| id.clone())
            })
        }))
    }

    pub(crate) async fn persist_reader_references(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
        state: &serde_json::Value,
    ) -> Result<()> {
        let ids: Vec<&str> = state.get("tabs").and_then(serde_json::Value::as_array)
            .into_iter().flatten()
            .filter_map(|tab| tab.get("fileId")?.as_str())
            .filter(|id| id.starts_with("external-"))
            .collect();
        let sessions: Vec<_> = {
            let sessions = self.external_sessions.lock().unwrap_or_else(|e| e.into_inner());
            ids.iter().filter_map(|id| sessions.get(*id).map(|session| (*id, session.clone()))).collect()
        };
        sqlx::query("DELETE FROM reader_external WHERE id NOT IN (SELECT value FROM json_each(?))")
            .bind(serde_json::to_string(&ids)?).execute(&mut **tx).await?;
        for (id, session) in sessions {
            if let Some(digest) = &session.digest {
                sqlx::query("INSERT OR IGNORE INTO reader_external(id,path,identity,digest,file_version) VALUES(?,?,?,?,?)
                             ON CONFLICT(id) DO UPDATE SET file_version=excluded.file_version")
                    .bind(id).bind(session.path.to_string_lossy().as_ref())
                    .bind(session.identity.as_deref().unwrap_or_default()).bind(digest).bind(&session.file_version)
                    .execute(&mut **tx).await?;
            }
        }
        Ok(())
    }

    pub async fn reader_file_identity(&self, id: &str) -> Result<Option<String>> {
        let _guard = self.mutation_gate.read().await;
        self.registered_reader_identity(id).await
    }

    async fn registered_reader_identity(&self, id: &str) -> Result<Option<String>> {
        let row: Option<(Option<String>,)> = sqlx::query_as(
            "SELECT identity FROM assets WHERE id=? AND deleted_ms IS NULL AND purged=0",
        )
        .bind(id).fetch_optional(&self.db).await?;
        let (identity,) = row.context("保存したファイルの登録情報が見つかりません")?;
        let path = self.validated_registered_file(id, true).await?;
        let actual = storage::identity(&path);
        ensure!(identity.is_none() || identity == actual, "保存したファイルの原本が差し替えられています");
        Ok(actual)
    }

    pub async fn restore_reader_file(&self, id: &str, owner: &str, identity: Option<&str>) -> Result<Asset> {
        if !is_external_id(id) {
            let _guard = self.mutation_gate.read().await;
            let actual = self.registered_reader_identity(id).await?;
            self.verify_tracked_identity(id, identity, actual.as_deref()).await?;
            return self.asset(id).await;
        }
        let _guard = self.external_gate.lock().await;
        let saved: Option<(String, String, String)> =
            sqlx::query_as("SELECT path,identity,digest FROM reader_external WHERE id=?")
                .bind(id)
                .fetch_optional(&self.db)
                .await?;
        let (path, expected_identity, expected_digest) = match saved {
            Some(saved) => saved,
            None => {
                let session = self.view_session(id)?;
                (session.path.to_string_lossy().into_owned(), session.identity.unwrap_or_default(), session.digest.context("ファイルの内容を確認できません")?)
            }
        };
        let path = PathBuf::from(path);
        self.check_external_path(&path)?;
        let canonical = tokio::fs::canonicalize(&path).await.context("保存したファイルがありません")?;
        ensure!(path == canonical, "保存したファイルの参照先が変わりました");
        let session = reader_session(path).await?;
        ensure!(
            session.identity.as_deref().unwrap_or_default() == expected_identity
                && session.digest.as_deref() == Some(expected_digest.as_str()),
            "保存したファイルが別の内容に差し替えられています"
        );
        self.check_view_session(&session)?;
        Ok(self.activate_reader_session(id, session, owner))
    }

    fn activate_reader_session(&self, id: &str, session: ViewSession, owner: &str) -> Asset {
        let asset = self.session_asset(id, session.clone());
        let mut sessions = self.external_sessions.lock().unwrap_or_else(|e| e.into_inner());
        sessions.retain(|_, session| {
            !session.owners.is_empty()
                || session.idle_since.elapsed() < std::time::Duration::from_secs(30)
        });
        let active = sessions.entry(id.to_owned()).or_insert(session);
        active.owners.insert(owner.to_owned());
        asset
    }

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

        let session = reader_session(path.clone()).await?;
        let opened_ms = session.opened_ms;
        sqlx::query(
            "INSERT INTO external_recent(id,path,identity,opened_ms) VALUES(?,?,?,?)
             ON CONFLICT(path,identity) DO UPDATE SET opened_ms=excluded.opened_ms",
        )
        .bind(format!("recent-{}", uuid::Uuid::new_v4()))
        .bind(raw)
        .bind(session.identity.as_deref().unwrap_or(""))
        .bind(opened_ms)
        .execute(&self.db)
        .await?;
        let id = {
            let mut sessions = self
                .external_sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            sessions.retain(|_, session| {
                !session.owners.is_empty()
                    || session.idle_since.elapsed() < std::time::Duration::from_secs(30)
            });
            let existing = sessions.iter().find(|(_, s)| {
                s.path == session.path
                    && s.identity == session.identity
                    && s.digest == session.digest
            });
            let id = existing
                .map(|(id, _)| id.clone())
                .unwrap_or_else(|| format!("external-{}", uuid::Uuid::new_v4()));
            if let Some(active) = sessions.get_mut(&id) {
                active.opened_ms = opened_ms;
            } else {
                sessions.insert(id.clone(), session);
            }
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
        sqlx::query("DELETE FROM external_recent WHERE path=? AND identity=?")
            .bind(original)
            .bind(storage::identity(Path::new(original)).unwrap_or_default())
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
        let session = self.recent_session(id).await?;
        self.check_view_session(&session)?;
        self.open_external(&session.path).await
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
        self.check_external_path(&session.path)?;
        Ok(session.path)
    }

    fn check_view_session(&self, session: &ViewSession) -> Result<()> {
        let path = &session.path;
        ensure!(
            !path.starts_with(&self.directory) && !storage::is_recycle_path(path),
            "この場所のファイルは開けません"
        );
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
        Ok(Self::history_session(&row))
    }

    fn history_session(row: &sqlx::sqlite::SqliteRow) -> ViewSession {
        ViewSession {
            path: PathBuf::from(row.get::<String, _>("path")),
            identity: Some(row.get::<String, _>("identity")).filter(|key| !key.is_empty()),
            opened_ms: row.get("opened_ms"),
            digest: None,
            file_version: None,
            owners: Default::default(),
            idle_since: std::time::Instant::now(),
        }
    }

    async fn authorized_session(&self, id: &str) -> Result<ViewSession> {
        if id.starts_with("recent-") {
            self.recent_session(id).await
        } else {
            self.view_session(id)
        }
    }

    pub(crate) async fn external_history(&self) -> Result<Vec<Asset>> {
        let rows = sqlx::query("SELECT id,path,identity,opened_ms FROM external_recent")
            .fetch_all(&self.db)
            .await?;
        let catalog = self.clone();
        Ok(tokio::task::spawn_blocking(move || {
            rows.iter()
                .filter_map(|row| {
                    let session = Self::history_session(row);
                    supports(&session.path, catalog.sheets_enabled())
                        .then(|| catalog.session_asset(row.get("id"), session))
                })
                .collect()
        })
        .await?)
    }

    pub fn retain_external_view(&self, id: &str, owner: &str) {
        let mut sessions = self
            .external_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(session) = sessions.get_mut(id) {
            session.owners.insert(owner.into());
        }
    }

    pub fn release_external_view(&self, id: &str, owner: &str) {
        let mut sessions = self
            .external_sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(session) = sessions.get_mut(id) {
            session.owners.remove(owner);
            if session.owners.is_empty() {
                // A related save or repeated open may already be in flight.
                session.idle_since = std::time::Instant::now();
            }
        }
    }

    pub fn release_reader_window(&self, label: &str) {
        let prefix = format!("{label}:reader:");
        let mut sessions = self.external_sessions.lock().unwrap_or_else(|e| e.into_inner());
        for session in sessions.values_mut() {
            let had_owners = !session.owners.is_empty();
            session.owners.retain(|owner| !owner.starts_with(&prefix));
            if had_owners && session.owners.is_empty() {
                session.idle_since = std::time::Instant::now();
            }
        }
    }

    pub(crate) fn verify_view_bytes(&self, id: &str, bytes: &[u8]) -> Result<()> {
        if id.starts_with("external-") {
            let session = self.view_session(id)?;
            ensure!(
                session.digest.as_deref() == Some(&format!("{:x}", Sha256::digest(bytes))),
                "表示するファイルが変更されました。開き直して内容を確認してください"
            );
        }
        Ok(())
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
        let expected = self.authorized_session(id).await?.digest;
        if let Some(expected) = expected {
            let mut content = original_handle.try_clone()?;
            let digest =
                tokio::task::spawn_blocking(move || external_digest(&mut content)).await??;
            ensure!(
                digest == expected,
                "原本が変更されました。開き直して内容を確認してからインポートしてください"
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
        // Keep other failed versions reserved and out of the catalog results.
        let pending: Vec<(String, String)> = sqlx::query_as(
            "SELECT path,identity FROM external_copy_pending WHERE original=? ORDER BY path,identity",
        )
        .bind(raw)
        .fetch_all(&self.db)
        .await?;
        let mut recovered = None;
        for (path, identity) in pending {
            let path = PathBuf::from(path);
            if storage::identity(&path).as_ref() == Some(&identity)
                && same_contents(original.clone(), path.clone()).await?
            {
                recovered = Some((path, identity));
                break;
            }
        }
        let (target, identity) = if let Some(recovered) = recovered {
            recovered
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
                    "INSERT INTO external_copy_pending(original,path,identity) VALUES(?,?,?)
                     ON CONFLICT(original,path,identity) DO NOTHING",
                )
                .bind(raw)
                .bind(target.to_string_lossy().as_ref())
                .bind(&identity)
                .execute(&self.db)
                .await?;
                match crate::operations::move_no_replace(&staged, &target) {
                    Ok(()) => break (target, identity),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => return Err(error.into()),
                }
            }
        };
        self.check_external_path(&target)?;
        let target_handle = crate::video::open_source(&target)?;
        ensure!(
            target.canonicalize()? == target
                && storage::identity_file(&target_handle).as_ref() == Some(&identity),
            "コピー先が変更されました"
        );
        ensure!(
            same_contents(original.clone(), target.clone()).await?,
            "原本が変更されました。コピーを確認してください"
        );
        self.index(target.clone(), false).await?;
        let id: String = sqlx::query_scalar(
            "SELECT id FROM assets WHERE path=? AND identity=? AND missing=0
             AND deleted_ms IS NULL AND purged=0",
        )
        .bind(target.to_string_lossy().as_ref())
        .bind(&identity)
        .fetch_one(&self.db)
        .await
        .context("コピーを登録できません")?;
        let mut asset = self.asset(&id).await?;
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
        sqlx::query("DELETE FROM external_copy_pending WHERE original=? AND path=? AND identity=?")
            .bind(raw)
            .bind(target.to_string_lossy().as_ref())
            .bind(&identity)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM external_recent WHERE path=? AND identity=?")
            .bind(raw)
            .bind(storage::identity(&original).unwrap_or_default())
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        asset.used_ms = Some(now);
        drop(target_handle);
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

fn external_digest(file: &mut std::fs::File) -> Result<String> {
    let mut hash = Sha256::new();
    std::io::copy(file, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

async fn reader_session(path: PathBuf) -> Result<ViewSession> {
    tokio::task::spawn_blocking(move || {
        let mut file = crate::video::open_source(&path)?;
        let metadata = file.metadata()?;
        ensure!(metadata.is_file(), "ファイルを指定してください");
        #[cfg(windows)]
        let identity = storage::identity_file(&file);
        #[cfg(not(windows))]
        let identity = storage::identity(&path);
        let digest = external_digest(&mut file)?;
        Ok(ViewSession {
            path,
            identity,
            digest: Some(digest),
            file_version: Some(crate::documents::revision(&metadata)),
            opened_ms: crate::inbox::now_ms(),
            owners: Default::default(),
            idle_since: std::time::Instant::now(),
        })
    })
    .await?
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
        catalog.index(target.clone(), false).await?;
        assert_eq!(
            catalog
                .search(crate::search::SearchRequest::default())
                .await?
                .total,
            0
        );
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
        catalog
            .register(vec![single.to_string_lossy().into_owned()])
            .await?;
        let before = catalog
            .registered_at(&single.canonicalize()?)
            .await?
            .unwrap();
        assert_eq!(catalog.open_external(&single).await?.id, before.id);
        let added = catalog.open_external(&child).await?;
        assert!(!is_external_id(&added.id));
        assert!(catalog.asset(&added.id).await?.used_ms.is_some());
        assert!(catalog
            .registered_at(&sibling.canonicalize()?)
            .await?
            .is_none());
        let history: i64 = sqlx::query_scalar("SELECT count(*) FROM external_recent")
            .fetch_one(&catalog.db)
            .await?;
        assert_eq!(history, 0);
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn registration_transfers_only_matching_history_and_filtered_pages_stay_complete(
    ) -> Result<()> {
        use crate::search::{Filter, SearchRequest, Sort};
        let root = tempfile::tempdir()?;
        let catalog = Catalog::open(&root.path().join("library")).await?;
        let originals = root.path().join("originals");
        std::fs::create_dir(&originals)?;
        let first = originals.join("study-a.txt");
        let second = originals.join("study-b.txt");
        let replaced = originals.join("study-replaced.txt");
        for path in [&first, &second, &replaced] {
            std::fs::write(path, "old")?;
        }
        for path in [&first, &second, &replaced] {
            catalog.open_external(path).await?;
        }

        catalog
            .register(vec![first.to_string_lossy().into_owned()])
            .await?;
        // The watcher takes this same index path.
        catalog.index(second.canonicalize()?, false).await?;
        assert!(catalog
            .registered_at(&first.canonicalize()?)
            .await?
            .unwrap()
            .used_ms
            .is_some());
        assert!(catalog
            .registered_at(&second.canonicalize()?)
            .await?
            .unwrap()
            .used_ms
            .is_some());
        std::fs::rename(&replaced, originals.join("moved.txt"))?;
        std::fs::write(&replaced, "new")?;
        catalog.index(replaced.canonicalize()?, false).await?;
        assert!(catalog
            .registered_at(&replaced.canonicalize()?)
            .await?
            .unwrap()
            .used_ms
            .is_none());
        let root = originals.canonicalize()?;
        for i in 0..260 {
            let path = root.join(format!("study-{i:03}.txt"));
            std::fs::write(&path, "fixture")?;
            sqlx::query("INSERT INTO external_recent(id,path,identity,opened_ms) VALUES(?,?,?,?)")
                .bind(format!("recent-test-{i}"))
                .bind(path.to_str().unwrap())
                .bind(storage::identity(&path))
                .bind(i as f64)
                .execute(&catalog.db)
                .await?;
        }
        let first_asset = catalog
            .registered_at(&first.canonicalize()?)
            .await?
            .unwrap();
        let second_asset = catalog
            .registered_at(&second.canonicalize()?)
            .await?
            .unwrap();
        for (id, used_ms) in [(&first_asset.id, 10000.0), (&second_asset.id, 0.5)] {
            sqlx::query("UPDATE assets SET used_ms=? WHERE id=?")
                .bind(used_ms)
                .bind(id)
                .execute(&catalog.db)
                .await?;
        }
        let filter = Filter::All {
            rules: vec![
                Filter::Used {},
                Filter::Text {
                    value: "study".into(),
                },
                Filter::Format {
                    value: "txt".into(),
                },
            ],
        };
        let mut query = SearchRequest {
            filter,
            sort: Sort::Used,
            descending: true,
            ..Default::default()
        };
        let first = catalog.search(query.clone()).await?;
        assert_eq!(first.total, 263);
        assert_eq!(first.items.len(), 256);
        assert_eq!(first.items[1].id, first_asset.id);
        assert_eq!(first.items.iter().filter(|asset| asset.missing).count(), 1);
        query.offset = 256;
        let last = catalog.search(query.clone()).await?;
        assert_eq!(last.items.len(), 7);
        assert!(last
            .items
            .iter()
            .all(|asset| first.items.iter().all(|other| other.id != asset.id)));
        assert!(last.items.iter().any(|asset| asset.id == second_asset.id));
        query.offset = 0;
        let selection = catalog
            .freeze_range(
                query.clone(),
                first_asset.id.clone(),
                second_asset.id.clone(),
                None,
            )
            .await?;
        assert_eq!(
            catalog.resolve_selection(&selection).await?,
            vec![first_asset.id, second_asset.id]
        );
        query.filter = Filter::Text {
            value: "study".into(),
        };
        assert_eq!(catalog.search(query).await?.total, 3);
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
