use anyhow::Result;
use serde::{Deserialize, Serialize};
use sqlx::{sqlite::SqlitePoolOptions, Row, SqlitePool};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use unicode_normalization::UnicodeNormalization;
pub mod annotations;
pub mod audio;
pub mod cache;
pub mod capture;
pub mod collections;
pub mod collector;
pub mod colors;
pub mod documents;
pub mod duplicates;
pub mod error;
#[cfg(windows)]
pub mod file_clipboard;
pub mod fonts;
pub mod html;
mod formats;
mod inbox;
pub mod jobs;
pub mod linking;
pub mod links;
mod media;
mod media_tool;
mod naming;
pub mod navigation;
pub mod operations;
pub mod pdf_bookmarks;
pub mod pdf_readings;
pub mod plugin_files;
pub mod plugins;
pub mod preferences;
pub mod preview;
mod recovery;
mod render_queue;
pub mod screenshot;
pub mod search;
pub mod selection;
pub mod serial_relink;
pub mod sheets;
pub mod sources;
mod storage;
pub mod tag_groups;
pub mod tags;
mod text_backups;
pub mod text_files;
mod tracking;
pub mod trash;
mod used;
pub mod video;
pub mod watch;
#[derive(Clone, Serialize, Deserialize, Debug, Default, PartialEq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum MediaKind {
    #[default]
    Image,
    Video,
    Audio,
    Font,
    /// txt, md, json
    Document,
    /// csv, tsv, xlsx (plugin)
    Sheet,
    Html,
}
#[derive(Clone)]
pub struct Catalog {
    pub db: SqlitePool,
    pub cache: PathBuf,
    pub directory: PathBuf,
    pub(crate) mutation_gate: Arc<tokio::sync::RwLock<()>>,
    pub(crate) cache_gate: Arc<tokio::sync::RwLock<()>>,
    pub(crate) cache_bytes: Arc<std::sync::atomic::AtomicU64>,
    pub(crate) preview_gate: Arc<tokio::sync::Semaphore>,
    pub(crate) media_read_gate: Arc<tokio::sync::Semaphore>,
    pub(crate) has_location_history: Arc<std::sync::atomic::AtomicBool>,
    pub(crate) identity_gate: Arc<tokio::sync::Mutex<()>>,
    pub(crate) serial_relink_available: Arc<std::sync::atomic::AtomicBool>,
    pub(crate) collector_gate: Arc<tokio::sync::Mutex<()>>,
    pub(crate) capture_gate: Arc<tokio::sync::Mutex<()>>,
    pub(crate) render_queue: Arc<render_queue::RenderQueue>,
    pub(crate) plugin_formats: Arc<std::sync::RwLock<plugins::PluginFormats>>,
    thumbnail_updates: tokio::sync::broadcast::Sender<String>,
    pub(crate) sheet_sessions: Arc<sheets::Sessions>,
    index_locks: Arc<
        std::sync::Mutex<
            std::collections::HashMap<PathBuf, std::sync::Weak<tokio::sync::Mutex<()>>>,
        >,
    >,
}
#[derive(Clone, Serialize, Deserialize, Debug, ts_rs::TS)]
pub struct Asset {
    pub id: String,
    pub path: String,
    pub name: String,
    pub tags: String,
    pub note: String,
    pub rating: i64,
    pub width: i64,
    pub height: i64,
    pub size: i64,
    pub missing: bool,
    pub thumbnail: Option<String>,
    #[serde(default)]
    pub kind: MediaKind,
    #[serde(default)]
    pub duration_ms: Option<f64>,
    #[serde(default)]
    pub indexed_ms: f64,
    pub modified_ms: f64,
    pub used_ms: Option<f64>,
    #[serde(default)]
    pub annotation_match: bool,
}
#[derive(Serialize, ts_rs::TS)]
pub struct Page {
    pub items: Vec<Asset>,
    pub total: i64,
}
#[derive(Serialize, ts_rs::TS)]
pub struct Source {
    pub path: String,
    pub identity: Option<String>,
}
fn normalized(s: &str) -> String {
    s.nfkc().collect::<String>().to_lowercase()
}
impl Catalog {
    pub async fn open(dir: &Path) -> Result<Self> {
        tokio::fs::create_dir_all(dir).await?;
        let canonical_directory = dir.canonicalize()?;
        let dir = canonical_directory.as_path();
        let cache = dir.join("thumbnails");
        tokio::fs::create_dir_all(&cache).await?;
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(dir.join("catalog.sqlite"))
            .create_if_missing(true)
            .foreign_keys(true)
            .synchronous(sqlx::sqlite::SqliteSynchronous::Full)
            .journal_mode(sqlx::sqlite::SqliteJournalMode::Wal);
        let db = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(options)
            .await?;
        sqlx::raw_sql("CREATE TABLE IF NOT EXISTS sources(path TEXT PRIMARY KEY); CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,path TEXT UNIQUE NOT NULL,name TEXT NOT NULL,tags TEXT NOT NULL DEFAULT '',note TEXT NOT NULL DEFAULT '',rating INTEGER NOT NULL DEFAULT 0,width INTEGER NOT NULL DEFAULT 0,height INTEGER NOT NULL DEFAULT 0,size INTEGER NOT NULL DEFAULT 0,missing INTEGER NOT NULL DEFAULT 0,thumbnail TEXT,search TEXT NOT NULL DEFAULT ''); CREATE INDEX IF NOT EXISTS asset_name ON assets(name,id);").execute(&db).await?;
        storage::upgrade(&db, dir).await?;
        let has_location_history: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM external_locations WHERE retired=0)")
                .fetch_one(&db)
                .await?;
        // Until the app passes the plugins in, formats hidden last time stay hidden.
        let hidden: Vec<String> = sqlx::query_scalar("SELECT format FROM hidden_formats")
            .fetch_all(&db)
            .await?;
        let catalog = Self {
            db,
            cache,
            directory: dir.to_path_buf(),
            index_locks: Default::default(),
            mutation_gate: Default::default(),
            cache_gate: Default::default(),
            cache_bytes: Default::default(),
            preview_gate: Arc::new(tokio::sync::Semaphore::new(1)),
            media_read_gate: Arc::new(tokio::sync::Semaphore::new(2)),
            has_location_history: Arc::new(std::sync::atomic::AtomicBool::new(
                has_location_history,
            )),
            identity_gate: Default::default(),
            serial_relink_available: Default::default(),
            collector_gate: Default::default(),
            capture_gate: Default::default(),
            render_queue: Arc::new(render_queue::RenderQueue::new()),
            plugin_formats: Arc::new(std::sync::RwLock::new(plugins::PluginFormats {
                handlers: Default::default(),
                hidden: hidden.into_iter().collect(),
            })),
            thumbnail_updates: tokio::sync::broadcast::channel(4096).0,
            sheet_sessions: Default::default(),
        };
        catalog.recover_operations().await?;
        // Restore the accounted size cheaply. The job runner reconciles actual
        // files in the background before it starts generating more cache.
        let bytes: i64 = sqlx::query_scalar("SELECT COALESCE(SUM(bytes),0) FROM cache_files")
            .fetch_one(&catalog.db)
            .await?;
        catalog
            .cache_bytes
            .store(bytes.max(0) as u64, std::sync::atomic::Ordering::Relaxed);
        Ok(catalog)
    }
    pub fn subscribe_thumbnails(&self) -> tokio::sync::broadcast::Receiver<String> {
        self.thumbnail_updates.subscribe()
    }

    pub async fn sources(&self) -> Result<Vec<Source>> {
        Ok(
            sqlx::query("SELECT path,identity FROM sources ORDER BY path")
                .fetch_all(&self.db)
                .await?
                .iter()
                .map(|r| Source {
                    path: r.get(0),
                    identity: r.get(1),
                })
                .collect(),
        )
    }
    pub async fn register(&self, paths: Vec<String>) -> Result<usize> {
        let mut count = 0;
        for p in paths {
            let path = PathBuf::from(&p).canonicalize()?;
            if path.is_dir() {
                let root = self.register_source(Path::new(&p)).await?;
                let directory = self.directory.clone();
                let files = tokio::task::spawn_blocking(move || {
                    walkdir::WalkDir::new(root)
                        .follow_links(false)
                        .into_iter()
                        .filter_entry(|entry| {
                            !entry.path().starts_with(&directory)
                                && !storage::is_recycle_path(entry.path())
                        })
                        .filter_map(|e| e.ok())
                        .filter(|e| e.file_type().is_file())
                        .map(|e| e.into_path())
                        .collect::<Vec<_>>()
                })
                .await?;
                for f in files {
                    if self.index(f, true).await? {
                        count += 1;
                    }
                }
            } else {
                // A single file has no folder of its own, so it waits in 「インポート」.
                let since = inbox::now_ms();
                if self.index(path.clone(), true).await? {
                    count += 1;
                }
                self.enter_inbox(&path, since).await?;
            }
        }
        Ok(count)
    }
    pub(crate) async fn index(&self, path: PathBuf, render: bool) -> Result<bool> {
        self.index_job(path, render, false, None).await
    }
    pub(crate) async fn index_job(
        &self,
        path: PathBuf,
        render: bool,
        urgent: bool,
        cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
    ) -> Result<bool> {
        anyhow::ensure!(
            !path.starts_with(&self.directory),
            "アプリの管理フォルダ内のファイルは原本として登録できません"
        );
        anyhow::ensure!(
            !storage::is_recycle_path(&path),
            "ごみ箱内の画像は登録できません。先に復元してください"
        );
        let needs_thumbnail = documents::needs_thumbnail(&path);
        let render = render && needs_thumbnail;
        // Never wait for a decoder while holding metadata/file-operation locks.
        let decoder = if render {
            let Some(permit) = self
                .render_queue
                .acquire(path.clone(), urgent, cancel.as_deref())
                .await
            else {
                return Ok(false);
            };
            Some(permit)
        } else {
            None
        };
        let _mutation = self.mutation_gate.read().await;
        let lock = {
            let mut locks = self.index_locks.lock().unwrap_or_else(|e| e.into_inner());
            locks.retain(|_, weak| weak.strong_count() > 0);
            if let Some(lock) = locks.get(&path).and_then(std::sync::Weak::upgrade) {
                lock
            } else {
                let lock = Arc::new(tokio::sync::Mutex::new(()));
                locks.insert(path.clone(), Arc::downgrade(&lock));
                lock
            }
        };
        let _guard = lock.lock().await;
        let identity_guard = self.identity_gate.lock().await;
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_lowercase();
        if !self.supports(&path) {
            return Ok(false);
        }
        let metadata = tokio::fs::metadata(&path).await?;
        if !metadata.is_file() {
            return Ok(false);
        }
        let p = path.to_string_lossy().to_string();
        let identity = storage::identity(&path);
        let modified = format!("{:?}", metadata.modified()?);
        let modified_ms = metadata
            .modified()?
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs_f64()
            * 1000.0;
        if let Some(row) = sqlx::query(
            "SELECT id,modified,size,thumbnail,format,identity,missing FROM assets WHERE path=?",
        )
        .bind(&p)
        .fetch_optional(&self.db)
        .await?
        {
            let thumbnail: Option<String> = row.get("thumbnail");
            if row.get::<String, _>("modified") == modified
                && row.get::<Option<String>, _>("identity") == identity
                && !row.get::<String, _>("format").is_empty()
                && row.get::<i64, _>("size") == metadata.len() as i64
                && if needs_thumbnail {
                    thumbnail.is_some_and(|t| Path::new(&t).exists())
                } else {
                    thumbnail.is_none() && row.get::<String, _>("format") == ext
                }
            {
                if row.get::<bool, _>("missing") {
                    sqlx::query("UPDATE assets SET missing=0 WHERE path=?")
                        .bind(&p)
                        .execute(&self.db)
                        .await?;
                }
                self.detect_path_reuse(&p, &row.get::<String, _>("id"))
                    .await?;
                return Ok(true);
            }
        }
        #[cfg(windows)]
        if !self
            .recover_displaced_locked(&p, &identity, &metadata, &modified)
            .await?
        {
            return Ok(false);
        }
        #[cfg(windows)]
        if let Some(key) = &identity {
            let matches = sqlx::query("SELECT id,path FROM assets WHERE identity=? AND path<>?")
                .bind(key)
                .bind(&p)
                .fetch_all(&self.db)
                .await?;
            if matches.len() == 1 {
                let row = &matches[0];
                let id: String = row.get("id");
                let old: String = row.get("path");
                if let Some(found) = self.resolve_reference_locked(&id, &old, key).await? {
                    if found.path == path {
                        self.adopt_location_locked(&id, &old, key, &found).await?;
                    }
                }
            }
        }
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        let id = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO assets(id,path,name,size,search) VALUES(?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET size=excluded.size,missing=0").bind(&id).bind(&p).bind(&name).bind(metadata.len() as i64).bind(normalized(&format!("{name} {p}"))).execute(&self.db).await?;
        let actual_id: String = sqlx::query_scalar("SELECT id FROM assets WHERE path=?")
            .bind(&p)
            .fetch_one(&self.db)
            .await?;
        sqlx::query("UPDATE assets SET thumbnail=NULL,duration_ms=NULL,video_codec=NULL WHERE id=? AND (modified<>? OR coalesce(identity,'')<>coalesce(?,''))")
            .bind(&actual_id)
            .bind(&modified)
            .bind(&identity)
            .execute(&self.db)
            .await?;
        sqlx::query("UPDATE assets SET identity=?,modified=?,format=?,modified_ms=?,indexed_ms=CASE WHEN indexed_ms=0 THEN ? ELSE indexed_ms END WHERE id=?")
            .bind(&identity)
            .bind(&modified)
            .bind(ext.replace("jpeg","jpg").replace("tiff","tif"))
            .bind(modified_ms)
            .bind(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)?.as_secs_f64()*1000.0)
            .bind(&actual_id)
            .execute(&self.db)
            .await?;
        if !needs_thumbnail {
            let mut tx = self.db.begin().await?;
            sqlx::query("UPDATE assets SET thumbnail=NULL,width=0,height=0,duration_ms=NULL,video_codec=NULL WHERE id=?")
                .bind(&actual_id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM asset_colors WHERE asset_id=?")
                .bind(&actual_id)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
        }
        self.detect_path_reuse(&p, &actual_id).await?;
        drop(identity_guard);
        if !render {
            return Ok(true);
        }
        // Decode the opened object, allowing external rename/replace saves.
        // A changed snapshot or DB association must not publish a cache.
        let is_video = video::supported(&path);
        let is_audio = audio::supported(&path);
        let is_font = fonts::supported(&path);
        let is_text = documents::is_text(&path);
        let is_sheet = documents::is_sheet(&path);
        let plugin = self.format_handler(&path).filter(|h| !h.native);
        // Documents are often open in an editor: read them without blocking
        // its saves (the snapshot check below catches a change mid-render).
        let held = if is_text || is_sheet {
            std::fs::File::open(&path)?
        } else if is_video || is_audio || is_font || formats::external(&path) {
            video::open_source(&path)?
        } else {
            std::fs::File::open(&path)?
        };
        let snapshot_matches = |current: &std::fs::Metadata| {
            current.len() == metadata.len() && current.modified().ok() == metadata.modified().ok()
        };
        anyhow::ensure!(
            snapshot_matches(&held.metadata()?) && storage::identity(&path) == identity,
            "画像が生成前に変更されました。再試行してください"
        );
        let dest = self
            .cache
            .join(format!("{actual_id}-{}.png", uuid::Uuid::new_v4()));
        let cache_guard = self.cache_gate.clone().read_owned().await;
        let image_file = held.try_clone()?;
        let svg = ext == "svg";
        let target = dest.clone();
        let source_path = path.clone();
        let cancelled = cancel.clone();
        // Blocking tasks cannot be aborted. They own both permits so cancellation
        // of the async caller cannot admit extra decoders or cache maintenance.
        let (decoded, decoder, cache_guard) = tokio::task::spawn_blocking(move || {
            (
                if let Some(plugin) = &plugin {
                    plugins::run_thumbnail(plugin, &source_path, &target, cancelled.as_deref())
                        .map(|(w, h)| (i64::from(w), i64::from(h), None))
                } else if is_text {
                    documents::text_thumbnail(&source_path, image_file, &target)
                        .map(|(w, h)| (w, h, None))
                } else if is_sheet {
                    documents::sheet_thumbnail(&source_path, image_file, &target)
                        .map(|(w, h)| (w, h, None))
                } else if is_audio {
                    audio::thumbnail(&source_path, image_file, &target, cancelled.as_deref())
                        .map(|info| (info.width, info.height, Some(info)))
                } else if is_font {
                    fonts::thumbnail(image_file, &target).map(|(w, h)| (w, h, None))
                } else if is_video {
                    video::thumbnail(&source_path, image_file, &target, cancelled.as_deref())
                        .map(|info| (info.width, info.height, Some(info)))
                } else {
                    if formats::external(&source_path) {
                        formats::raster(
                            &source_path,
                            image_file,
                            &target,
                            512,
                            0,
                            cancelled.as_deref(),
                        )
                        .map(|info| (info.width, info.height, None))
                    } else {
                        media::thumbnail_file(image_file, svg, &target).map(|(w, h)| (w, h, None))
                    }
                },
                decoder,
                cache_guard,
            )
        })
        .await?;
        if cancel
            .as_ref()
            .is_some_and(|c| c.load(std::sync::atomic::Ordering::Relaxed))
        {
            let _ = tokio::fs::remove_file(&dest).await;
            return Ok(false);
        }
        if !snapshot_matches(&held.metadata()?) || storage::identity(&path) != identity {
            let _ = tokio::fs::remove_file(&dest).await;
            anyhow::bail!("画像が生成中に変更されました。再試行してください");
        }
        if let Ok((w, h, video)) = &decoded {
            let palette_path = dest.clone();
            let (palette, _decoder, _cache) = tokio::task::spawn_blocking(move || {
                (colors::dominant(&palette_path), decoder, cache_guard)
            })
            .await?;
            let palette = palette?;
            let _identity = self.identity_gate.lock().await;
            let mut tx = self.db.begin().await?;
            let changed = sqlx::query("UPDATE assets SET width=?,height=?,thumbnail=?,duration_ms=?,video_codec=? WHERE id=? AND path=? AND identity IS ? AND modified=?")
                .bind(*w)
                .bind(*h)
                .bind(dest.to_string_lossy().as_ref())
                .bind(video.as_ref().and_then(|info| info.duration_ms))
                .bind(video.as_ref().map(|info| &info.codec))
                .bind(&actual_id)
                .bind(&p).bind(&identity).bind(&modified)
                .execute(&mut *tx)
                .await?.rows_affected();
            if changed == 0 {
                let _ = tokio::fs::remove_file(&dest).await;
                anyhow::bail!("画像の参照先が生成中に変更されました。再試行してください");
            }
            sqlx::query("DELETE FROM asset_colors WHERE asset_id=?")
                .bind(&actual_id)
                .execute(&mut *tx)
                .await?;
            for [l, a, b] in palette {
                sqlx::query("INSERT INTO asset_colors VALUES(?,?,?,?)")
                    .bind(&actual_id)
                    .bind(l)
                    .bind(a)
                    .bind(b)
                    .execute(&mut *tx)
                    .await?;
            }
            tx.commit().await?;
            let _ = self.thumbnail_updates.send(actual_id.clone());
            self.record_cache(&dest, &actual_id, "thumbnail").await?;
        }
        decoded?;
        Ok(true)
    }
    pub async fn rescan(&self) -> Result<usize> {
        let mut n = 0;
        let mut report = self.recover_source_locations().await?;
        let recovered = self
            .recover_file_locations(&std::sync::atomic::AtomicBool::new(false))
            .await?;
        report.merge_failures(&recovered);
        let mut files: std::collections::HashSet<PathBuf> = recovered.paths.into_iter().collect();
        let known: Vec<String> = sqlx::query_scalar(
            "SELECT path FROM assets UNION SELECT old_path FROM external_locations WHERE retired=0",
        )
        .fetch_all(&self.db)
        .await?;
        files.extend(known.into_iter().map(PathBuf::from));
        let roots = self.active_source_paths().await?;
        let directory = self.directory.clone();
        let (scanned, failures) = tokio::task::spawn_blocking(move || {
            let mut files = vec![];
            let mut failures = vec![];
            for root in roots {
                for entry in walkdir::WalkDir::new(root)
                    .follow_links(false)
                    .into_iter()
                    .filter_entry(|entry| {
                        !entry.path().starts_with(&directory)
                            && !storage::is_recycle_path(entry.path())
                    })
                {
                    match entry {
                        Ok(entry) if entry.file_type().is_file() => files.push(entry.into_path()),
                        Ok(_) => {}
                        Err(error) => failures.push((
                            error
                                .path()
                                .map(|p| p.to_string_lossy().to_string())
                                .unwrap_or_default(),
                            error.to_string(),
                        )),
                    }
                }
            }
            (files, failures)
        })
        .await?;
        files.extend(scanned);
        let pending: std::collections::HashSet<_> =
            recovered.pending_serial_relinks.into_iter().collect();
        for (path, message) in failures {
            report.failure(path, message);
        }
        for path in files {
            if pending.contains(&path) || !self.supports(&path) {
                continue;
            }
            match path.try_exists() {
                Ok(false) => continue,
                Err(error) => {
                    report.failure(path.to_string_lossy().into(), error.to_string());
                    continue;
                }
                Ok(true) => {}
            }
            match self.index(path.clone(), true).await {
                Ok(true) => n += 1,
                Ok(false) => {}
                Err(error) => report.failure(path.to_string_lossy().into(), format!("{error:#}")),
            }
        }
        report.merge_failures(
            &self
                .reconcile_links(None, &std::sync::atomic::AtomicBool::new(false))
                .await?,
        );
        report.ensure_success()?;
        Ok(n)
    }
    pub async fn query(&self, text: String, offset: i64, source: Option<String>) -> Result<Page> {
        let pattern = normalized(&text);
        let prefix = source.map(|p| format!("{}\\", p)).unwrap_or_default();
        let total = sqlx::query_scalar(
            "SELECT count(*) FROM assets WHERE instr(search, ?) > 0 AND instr(path, ?) = 1",
        )
        .bind(&pattern)
        .bind(&prefix)
        .fetch_one(&self.db)
        .await?;
        let rows=sqlx::query("SELECT * FROM assets WHERE instr(search, ?) > 0 AND instr(path, ?) = 1 ORDER BY name,id LIMIT 256 OFFSET ?").bind(pattern).bind(prefix).bind(offset.max(0)).fetch_all(&self.db).await?;
        let items = rows.iter().map(search::asset_from_row).collect();
        Ok(Page { items, total })
    }
    pub async fn update(
        &self,
        id: String,
        name: String,
        tags: String,
        note: String,
        rating: i64,
    ) -> Result<()> {
        let _mutation = self.mutation_gate.write().await;
        self.update_inner(id, name, tags, note, rating).await
    }
    pub(crate) async fn update_inner(
        &self,
        id: String,
        name: String,
        tags: String,
        note: String,
        rating: i64,
    ) -> Result<()> {
        anyhow::ensure!(
            (0..=5).contains(&rating),
            crate::error::AppError::new(crate::error::ErrorCode::InvalidInput, "評価は0〜5です")
        );
        let mut seen = std::collections::HashSet::new();
        let tags = tags
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty() && seen.insert((*s).to_string()))
            .collect::<Vec<_>>()
            .join(",");
        let path: String = sqlx::query_scalar("SELECT path FROM assets WHERE id=?")
            .bind(&id)
            .fetch_one(&self.db)
            .await?;
        sqlx::query("UPDATE assets SET name=?,tags=?,note=?,rating=?,search=? WHERE id=?")
            .bind(&name)
            .bind(&tags)
            .bind(&note)
            .bind(rating)
            .bind(normalized(&format!("{name} {path} {tags} {note}")))
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
}
pub type SharedCatalog = Arc<Catalog>;
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn svg_and_backups() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let svg = dir.path().join("図.svg");
        std::fs::write(
            &svg,
            r##"<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#3399ff"/></svg>"##,
        )?;
        let data = dir.path().join("data");
        let cat = Catalog::open(&data).await?;
        cat.register(vec![svg.to_string_lossy().into()]).await?;
        let page = cat.query("図".into(), 0, None).await?;
        assert_eq!((page.items[0].width, page.items[0].height), (40, 20));
        assert!(page.items[0]
            .thumbnail
            .as_ref()
            .is_some_and(|p| Path::new(p).exists()));
        for _ in 0..9 {
            storage::backup(&cat.db, &data, true).await?;
        }
        assert_eq!(std::fs::read_dir(data.join("backups"))?.count(), 7);
        Ok(())
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn external_rename_preserves_id_after_reopen() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let images = dir.path().join("images");
        std::fs::create_dir(&images)?;
        let before = images.join("before.png");
        image::RgbaImage::new(20, 30).save(&before)?;
        let data = dir.path().join("data");
        let cat = Catalog::open(&data).await?;
        cat.register(vec![images.to_string_lossy().into()]).await?;
        let page = cat.query("".into(), 0, None).await?;
        let id = page.items[0].id.clone();
        cat.update(id.clone(), "表示名".into(), "タグ".into(), "保持".into(), 5)
            .await?;
        cat.db.close().await;
        std::fs::rename(&before, images.join("after.png"))?;
        let reopened = Catalog::open(&data).await?;
        reopened.rescan().await?;
        let page = reopened.query("保持".into(), 0, None).await?;
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].id, id);
        assert!(!page.items[0].missing);
        assert!(page.items[0].path.ends_with("after.png"));
        Ok(())
    }
    #[tokio::test]
    async fn unchanged_cached_rescan_does_not_write_the_database() -> Result<()> {
        use sqlx::Connection;
        let temp = tempfile::tempdir()?;
        let source = temp.path().join("未変更.png");
        image::RgbaImage::new(20, 30).save(&source)?;
        let cat = Catalog::open(&temp.path().join("data")).await?;
        cat.register(vec![source.to_string_lossy().into()]).await?;
        let id = cat.query("".into(), 0, None).await?.items[0].id.clone();
        let revision: i64 = sqlx::query_scalar("SELECT revision FROM watch_revision")
            .fetch_one(&cat.db)
            .await?;
        cat.update(
            id.clone(),
            "表示名".into(),
            "保持するタグ".into(),
            "保持するメモ".into(),
            3,
        )
        .await?;
        assert_eq!(
            sqlx::query_scalar::<_, i64>("SELECT revision FROM watch_revision")
                .fetch_one(&cat.db)
                .await?,
            revision,
            "metadata edits must not rebuild the watch topology"
        );
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(cat.directory.join("catalog.sqlite"))
            .read_only(true);
        let mut observer = sqlx::SqliteConnection::connect_with(&options).await?;
        let before: i64 = sqlx::query_scalar("PRAGMA data_version")
            .fetch_one(&mut observer)
            .await?;
        assert_eq!(cat.rescan().await?, 1);
        assert_eq!(
            sqlx::query_scalar::<_, i64>("PRAGMA data_version")
                .fetch_one(&mut observer)
                .await?,
            before,
            "an unchanged cached rescan must not commit no-op updates"
        );
        image::RgbaImage::new(39, 51).save(&source)?;
        cat.rescan().await?;
        assert_ne!(
            sqlx::query_scalar::<_, i64>("PRAGMA data_version")
                .fetch_one(&mut observer)
                .await?,
            before
        );
        let changed = cat.asset(&id).await?;
        assert_eq!((changed.width, changed.height), (39, 51));
        assert_eq!(changed.tags, "保持するタグ");
        Ok(())
    }

    #[tokio::test]
    async fn reference_and_metadata_survive_reindex() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let src = dir.path().join("猫.png");
        image::RgbaImage::new(20, 30).save(&src)?;
        let cat = Catalog::open(&dir.path().join("data")).await?;
        cat.register(vec![src.to_string_lossy().into()]).await?;
        let page = cat.query("猫".into(), 0, None).await?;
        assert_eq!(page.total, 1);
        let a = &page.items[0];
        cat.update(a.id.clone(), "作品".into(), "青".into(), "メモ".into(), 4)
            .await?;
        cat.register(vec![src.to_string_lossy().into()]).await?;
        let p = cat.query("メモ".into(), 0, None).await?;
        assert_eq!(p.items[0].rating, 4);
        assert_eq!(cat.query("%".into(), 0, None).await?.total, 0);
        assert_eq!(cat.query("_".into(), 0, None).await?.total, 0);
        assert!(src.exists());
        assert_eq!(image::image_dimensions(src)?, (20, 30));
        Ok(())
    }
}
