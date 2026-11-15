//! Browser transport is a small, durable inbox; catalog work stays in the app.
use crate::{normalized, storage, Catalog};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::{
    fs::{File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use ts_rs::TS;

pub const HOST_NAME: &str = "local.eagleclone.collector";
pub const MAX_MESSAGE: usize = 128 * 1024;
const MAX_PENDING: usize = 512;
const DISCARDED: &str = "\u{1}collector-discarded";
pub fn extension_origin() -> String {
    let identity: serde_json::Value =
        serde_json::from_str(include_str!("../../../browser-extension/identity.json"))
            .expect("collector identity");
    format!(
        "chrome-extension://{}/",
        identity["extensionId"].as_str().expect("extension ID")
    )
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum CaptureKind {
    Image,
    Screenshot,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CollectorRequest {
    pub id: String,
    pub file_path: String,
    pub display_name: String,
    pub image_url: Option<String>,
    pub page_url: Option<String>,
    pub page_title: String,
    pub kind: CaptureKind,
    /// Folders (collection ids) to put the file in. None: 「インポート」.
    #[serde(default)]
    pub folders: Vec<String>,
    /// Tags added to the file.
    #[serde(default)]
    pub tags: Vec<String>,
}
#[derive(Serialize, Deserialize, TS)]
#[serde(tag = "command", rename_all = "snake_case")]
#[serde(deny_unknown_fields)]
pub enum CollectorMessage {
    Status {},
    Collect {
        request: CollectorRequest,
    },
    /// The folders and tags to choose from when saving.
    Catalog {},
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
pub struct CollectorFolder {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, TS, PartialEq)]
pub struct CollectorCatalog {
    /// Ordinary folders (smart folders choose their files by rule).
    pub folders: Vec<CollectorFolder>,
    /// Tags in use, most used first.
    pub tags: Vec<String>,
}
#[derive(Serialize, Deserialize, TS)]
pub struct CollectorReply {
    pub ok: bool,
    pub id: Option<String>,
    pub error: Option<String>,
    pub version: String,
    pub isolated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub catalog: Option<CollectorCatalog>,
}
impl CollectorReply {
    pub fn success(id: Option<String>) -> Self {
        Self {
            ok: true,
            id,
            error: None,
            version: env!("CARGO_PKG_VERSION").into(),
            isolated: false,
            catalog: None,
        }
    }
    pub fn error(error: String) -> Self {
        Self {
            ok: false,
            id: None,
            error: Some(error.chars().take(2000).collect()),
            version: env!("CARGO_PKG_VERSION").into(),
            isolated: false,
            catalog: None,
        }
    }
}
/// `ui_state` key of the folder browser captures are moved to.
pub const FOLDER_KEY: &str = "collector-folder";
/// A name in `folder` that is not taken: "name.png", "name (2).png", ...
fn free_name(folder: &Path, name: &str) -> PathBuf {
    let name: String = name
        .chars()
        .map(|c| {
            if r#"<>:"/\|?*"#.contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let path = Path::new(&name);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "image".into());
    let extension = path
        .extension()
        .map(|s| format!(".{}", s.to_string_lossy()))
        .unwrap_or_default();
    let mut candidate = folder.join(format!("{stem}{extension}"));
    let mut n = 2;
    while candidate.exists() {
        candidate = folder.join(format!("{stem} ({n}){extension}"));
        n += 1;
    }
    candidate
}
/// Moves without replacing anything; across drives it copies, flushes, and
/// only then removes the original.
fn move_capture(from: &Path, to: &Path) -> Result<()> {
    match crate::operations::move_no_replace(from, to) {
        Ok(()) => return Ok(()),
        Err(error) if !crate::operations::same_volume_error(&error) => {
            return Err(error).context("保存先のフォルダへ移せません")
        }
        Err(_) => {}
    }
    let parent = to.parent().context("保存先がありません")?;
    let partial = parent.join(format!(".{}.part", uuid::Uuid::new_v4()));
    let result = (|| -> Result<()> {
        let mut input = File::open(from)?;
        let mut output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial)?;
        let copied = std::io::copy(&mut input, &mut output)?;
        output.sync_all()?;
        drop(output);
        ensure!(
            copied == std::fs::metadata(from)?.len(),
            "コピーが途中で終わりました"
        );
        crate::operations::move_no_replace(&partial, to)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    result?;
    std::fs::remove_file(from)?;
    Ok(())
}
const MAX_FOLDERS: usize = 20;
const MAX_TAGS: usize = 64;
/// Reads the folders and tags straight from the library file, so the browser
/// can offer them while the app is closed. Nothing is written.
pub fn read_catalog(directory: &Path) -> Result<CollectorCatalog> {
    let file = directory.join("catalog.sqlite");
    if !file.exists() {
        return Ok(CollectorCatalog::default());
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        let options = sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&file)
            .read_only(true)
            .busy_timeout(std::time::Duration::from_secs(2));
        let db = sqlx::SqlitePool::connect_with(options).await?;
        let folders = sqlx::query(
            "SELECT id,name,parent_id FROM collections WHERE filter IS NULL ORDER BY name COLLATE NOCASE LIMIT 5000",
        )
        .fetch_all(&db)
        .await?
        .iter()
        .map(|r| CollectorFolder {
            id: r.get("id"),
            name: r.get("name"),
            parent_id: r.get("parent_id"),
        })
        .collect();
        let mut counts = std::collections::HashMap::<String, u32>::new();
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT tags FROM assets WHERE tags<>'' AND deleted_ms IS NULL",
        )
        .fetch_all(&db)
        .await?;
        for tags in rows {
            for tag in tags.split(',').map(str::trim).filter(|t| !t.is_empty()) {
                *counts.entry(tag.to_owned()).or_default() += 1;
            }
        }
        db.close().await;
        let mut tags: Vec<_> = counts.into_iter().collect();
        tags.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        Ok(CollectorCatalog {
            folders,
            tags: tags.into_iter().take(500).map(|(tag, _)| tag).collect(),
        })
    })
}
pub fn read_frame(reader: &mut impl Read) -> Result<Option<Vec<u8>>> {
    let mut header = [0; 4];
    if reader.read(&mut header[..1])? == 0 {
        return Ok(None);
    }
    reader
        .read_exact(&mut header[1..])
        .context("メッセージの長さが途中で切れました")?;
    let length = u32::from_le_bytes(header) as usize;
    ensure!(
        length > 0 && length <= MAX_MESSAGE,
        "メッセージが大きすぎるか空です"
    );
    let mut bytes = vec![0; length];
    reader
        .read_exact(&mut bytes)
        .context("メッセージが途中で切れました")?;
    Ok(Some(bytes))
}
pub fn write_frame(writer: &mut impl Write, bytes: &[u8]) -> Result<()> {
    ensure!(bytes.len() <= 1024 * 1024, "返信が大きすぎます");
    writer.write_all(&(bytes.len() as u32).to_le_bytes())?;
    writer.write_all(bytes)?;
    writer.flush()?;
    Ok(())
}
fn id(value: &str) -> Result<String> {
    Ok(uuid::Uuid::parse_str(value)
        .context("収集IDが不正です")?
        .to_string())
}
fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
        * 1000.
}
fn web_url(value: Option<String>) -> Result<Option<String>> {
    value
        .map(|value| {
            ensure!(value.len() <= 16 * 1024, "収集元URLが長すぎます");
            let url = url::Url::parse(&value).context("収集元URLが不正です")?;
            ensure!(
                matches!(url.scheme(), "http" | "https")
                    && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none(),
                "収集元には認証情報を含まないHTTP/HTTPS URLを指定してください"
            );
            Ok(url.to_string())
        })
        .transpose()
}
fn validate(mut request: CollectorRequest) -> Result<CollectorRequest> {
    request.id = id(&request.id)?;
    ensure!(
        request.file_path.len() <= 64 * 1024,
        "保存先のパスが長すぎます"
    );
    ensure!(
        !request.display_name.trim().is_empty() && request.display_name.chars().count() <= 240,
        "表示名は1〜240文字で指定してください"
    );
    ensure!(
        request.page_title.chars().count() <= 2048,
        "ページのタイトルが長すぎます"
    );
    request.display_name = request.display_name.trim().into();
    request.image_url = web_url(request.image_url)?;
    request.page_url = web_url(request.page_url)?;
    ensure!(
        request.folders.len() <= MAX_FOLDERS
            && request
                .folders
                .iter()
                .all(|f| !f.is_empty() && f.len() <= 64),
        "保存先のフォルダは{MAX_FOLDERS}個まで指定できます"
    );
    let mut unique = std::collections::HashSet::new();
    request.folders.retain(|f| unique.insert(f.clone()));
    ensure!(
        request.tags.len() <= MAX_TAGS,
        "タグは{MAX_TAGS}個まで指定できます"
    );
    let mut unique = std::collections::HashSet::new();
    let mut tags = vec![];
    for tag in &request.tags {
        let tag = tag.trim();
        ensure!(
            tag.chars().count() <= 64 && !tag.contains(','),
            "タグは64文字までで、カンマは使えません"
        );
        if !tag.is_empty() && unique.insert(tag.to_owned()) {
            tags.push(tag.to_owned());
        }
    }
    request.tags = tags;
    Ok(request)
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Fingerprint {
    identity: Option<String>,
    size: u64,
    modified_ns: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    version: u8,
    request: CollectorRequest,
    received_ms: f64,
    fingerprint: Fingerprint,
}
fn source(directory: &Path, request: &CollectorRequest) -> Result<(PathBuf, File, Fingerprint)> {
    let raw = Path::new(&request.file_path);
    ensure!(
        raw.is_absolute(),
        "保存済みファイルの絶対パスを指定してください"
    );
    let path = raw
        .canonicalize()
        .context("保存済みの画像が見つかりません")?;
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        ensure!(
            matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_))),
            "内蔵ドライブに保存した画像を指定してください"
        );
    }
    ensure!(
        !path.starts_with(directory) && !storage::is_recycle_path(&path),
        "アプリの管理フォルダやごみ箱のファイルは収集できません"
    );
    ensure!(
        path.extension().and_then(|s| s.to_str()).is_some_and(|s| [
            "jpg", "jpeg", "png", "gif", "webp", "bmp", "tif", "tiff", "svg", "ico", "psd", "avif"
        ]
        .contains(&s.to_ascii_lowercase().as_str())),
        "対応している画像ファイルを指定してください"
    );
    let file = crate::video::open_source(&path)?;
    let metadata = file.metadata()?;
    ensure!(
        metadata.is_file(),
        "保存済みの画像ファイルを指定してください"
    );
    let fingerprint = Fingerprint {
        identity: storage::identity(&path),
        size: metadata.len(),
        modified_ns: metadata
            .modified()?
            .duration_since(UNIX_EPOCH)?
            .as_nanos()
            .to_string(),
    };
    Ok((path, file, fingerprint))
}
fn load(path: &Path) -> Result<Envelope> {
    let metadata = std::fs::symlink_metadata(path)?;
    ensure!(
        metadata.is_file()
            && !metadata.file_type().is_symlink()
            && metadata.len() <= MAX_MESSAGE as u64,
        "受信記録のファイルが不正です"
    );
    let mut bytes = vec![];
    File::open(path)?
        .take(MAX_MESSAGE as u64 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= MAX_MESSAGE, "受信記録が大きすぎます");
    let envelope: Envelope = serde_json::from_slice(&bytes)?;
    ensure!(
        envelope.version == 1 && envelope.received_ms.is_finite(),
        "受信記録のバージョンが不正です"
    );
    ensure!(
        path.file_stem().and_then(|s| s.to_str()) == Some(id(&envelope.request.id)?.as_str()),
        "受信記録のIDが一致しません"
    );
    validate(envelope.request.clone())?;
    Ok(envelope)
}
fn publish(directory: &Path, envelope: &Envelope) -> Result<()> {
    let inbox = directory.join("collector-inbox");
    std::fs::create_dir_all(&inbox)?;
    let target = inbox.join(format!("{}.json", envelope.request.id));
    let temporary = inbox.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)?;
        let bytes = serde_json::to_vec(envelope)?;
        ensure!(bytes.len() <= MAX_MESSAGE, "受信記録が大きすぎます");
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        // Publish a complete file without overwriting a concurrent request.
        match std::fs::hard_link(&temporary, &target) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                let previous = load(&target)?;
                ensure!(
                    previous.request == envelope.request
                        && previous.fingerprint == envelope.fingerprint,
                    "同じ収集IDに異なるファイルが届きました"
                );
            }
            Err(error) => return Err(error.into()),
        }
        Ok::<_, anyhow::Error>(())
    })();
    let _ = std::fs::remove_file(temporary);
    result
}
pub fn enqueue(directory: &Path, request: CollectorRequest) -> Result<String> {
    std::fs::create_dir_all(directory)?;
    let directory = directory.canonicalize()?;
    let mut request = validate(request)?;
    let (path, _held, fingerprint) = source(&directory, &request)?;
    request.file_path = path.to_string_lossy().into();
    let inbox = directory.join("collector-inbox");
    std::fs::create_dir_all(&inbox)?;
    // Native Messaging launches an independent host per request. Serialize the
    // capacity check and publication across processes; closing the handle also
    // releases the lock after a host crash. Never delete this lock file.
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("collector-inbox.lock"))?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(std::fs::TryLockError::WouldBlock) => {
                ensure!(
                    std::time::Instant::now() < deadline,
                    "受信処理が混雑しています。保存済みファイルをもう一度送ってください"
                );
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
        }
    }
    let existing = inbox.join(format!("{}.json", request.id));
    if !existing.exists() {
        ensure!(
            std::fs::read_dir(&inbox)?
                .filter_map(|e| e.ok())
                .filter(|e| e.path().extension().is_some_and(|s| s == "json"))
                .take(MAX_PENDING)
                .count()
                < MAX_PENDING,
            "受信待ちが多いため、EagleCloneで取り込み後に再試行してください"
        );
    }
    let key = request.id.clone();
    publish(
        &directory,
        &Envelope {
            version: 1,
            request,
            received_ms: now(),
            fingerprint,
        },
    )?;
    Ok(key)
}
#[derive(Serialize, TS)]
pub struct CollectorEntry {
    pub id: String,
    pub file_path: String,
    pub display_name: String,
    pub page_title: String,
    pub image_url: Option<String>,
    pub page_url: Option<String>,
    pub kind: CaptureKind,
    pub received_ms: f64,
    pub asset_id: Option<String>,
    pub error: Option<String>,
}
#[derive(Serialize, TS)]
pub struct CollectorPage {
    pub total: u32,
    pub items: Vec<CollectorEntry>,
}
pub struct CollectorBatch {
    pub paths: Vec<String>,
    pub warnings: Vec<String>,
}
impl Catalog {
    pub async fn collector_entries(
        &self,
        asset_id: Option<&str>,
        offset: i64,
    ) -> Result<CollectorPage> {
        let (total, rows): (i64, Vec<_>) = if let Some(asset_id) = asset_id {
            (sqlx::query_scalar("SELECT count(*) FROM collector_imports WHERE asset_id=? AND error IS NOT ?").bind(asset_id).bind(DISCARDED).fetch_one(&self.db).await?,
             sqlx::query("SELECT * FROM collector_imports WHERE asset_id=? AND error IS NOT ? ORDER BY received_ms DESC,id LIMIT 64 OFFSET ?").bind(asset_id).bind(DISCARDED).bind(offset.max(0)).fetch_all(&self.db).await?)
        } else {
            (sqlx::query_scalar("SELECT count(*) FROM collector_imports WHERE error IS NOT ?").bind(DISCARDED).fetch_one(&self.db).await?,
             sqlx::query("SELECT * FROM collector_imports WHERE error IS NOT ? ORDER BY received_ms DESC,id LIMIT 64 OFFSET ?").bind(DISCARDED).bind(offset.max(0)).fetch_all(&self.db).await?)
        };
        let mut items = vec![];
        for row in rows {
            let envelope: Envelope = serde_json::from_str(
                row.get::<Option<&str>, _>("retry_payload")
                    .unwrap_or(row.get("payload")),
            )?;
            let r = envelope.request;
            items.push(CollectorEntry {
                id: r.id,
                // Where the file is now, once it has been moved.
                file_path: row
                    .get::<Option<String>, _>("destination")
                    .unwrap_or(r.file_path),
                display_name: r.display_name,
                page_title: r.page_title,
                image_url: r.image_url,
                page_url: r.page_url,
                kind: r.kind,
                received_ms: envelope.received_ms,
                asset_id: row.get("asset_id"),
                error: row.get("error"),
            });
        }
        Ok(CollectorPage {
            total: total.max(0) as u32,
            items,
        })
    }
    /// Where browser captures are moved after download. Without a setting they
    /// stay where the browser saved them.
    pub async fn collector_folder(&self) -> Result<Option<PathBuf>> {
        Ok(self
            .ui_state(FOLDER_KEY)
            .await?
            .filter(|s| !s.is_empty())
            .map(PathBuf::from))
    }
    pub async fn set_collector_folder(&self, path: &str) -> Result<String> {
        let path = PathBuf::from(path);
        ensure!(
            path.is_absolute(),
            "保存先のフォルダを絶対パスで指定してください"
        );
        std::fs::create_dir_all(&path).context("保存先のフォルダを作れません")?;
        let path = path.canonicalize()?;
        ensure!(
            !path.starts_with(&self.directory) && !storage::is_recycle_path(&path),
            "アプリの管理フォルダやごみ箱は保存先にできません"
        );
        let text = path.to_string_lossy().to_string();
        self.save_ui_state(FOLDER_KEY, &text).await?;
        Ok(text)
    }
    /// Moves a downloaded capture into the collector folder. The destination is
    /// recorded first, so a move cut short by a crash is finished next time.
    async fn settle(&self, envelope: &Envelope) -> Result<PathBuf> {
        let request = &envelope.request;
        let folder = self.collector_folder().await?;
        let recorded: Option<String> =
            sqlx::query_scalar("SELECT destination FROM collector_imports WHERE id=?")
                .bind(&request.id)
                .fetch_optional(&self.db)
                .await?
                .flatten();
        let original = Path::new(&request.file_path);
        if let Some(target) = recorded.map(PathBuf::from) {
            let arrived = std::fs::metadata(&target)
                .is_ok_and(|m| m.is_file() && m.len() == envelope.fingerprint.size);
            if arrived && !original.exists() {
                return Ok(target);
            }
            if arrived {
                // Copied across drives but the original was not removed yet.
                let (path, held, fingerprint) = source(&self.directory, request)?;
                ensure!(
                    fingerprint == envelope.fingerprint,
                    "収集後にファイルが変更されました。内容を確認して現在のファイルで再試行してください"
                );
                drop(held);
                std::fs::remove_file(path)?;
                return Ok(target);
            }
        }
        let (path, held, fingerprint) = source(&self.directory, request)?;
        ensure!(
            fingerprint == envelope.fingerprint,
            "収集後にファイルが変更されました。内容を確認して現在のファイルで再試行してください"
        );
        let Some(folder) = folder else {
            return Ok(path);
        };
        if path.parent() == Some(folder.as_path()) {
            return Ok(path);
        }
        std::fs::create_dir_all(&folder).context("保存先のフォルダを作れません")?;
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        let name = name
            .strip_prefix(&format!("{}-", request.id))
            .unwrap_or(&name)
            .to_owned();
        let target = free_name(&folder, &name);
        sqlx::query("INSERT INTO collector_imports(id,payload,received_ms,asset_id,error,destination) VALUES(?,?,?,NULL,NULL,?) ON CONFLICT(id) DO UPDATE SET destination=excluded.destination")
            .bind(&request.id).bind(serde_json::to_string(envelope)?).bind(envelope.received_ms).bind(target.to_string_lossy().as_ref()).execute(&self.db).await?;
        drop(held);
        let (from, to) = (path.clone(), target.clone());
        tokio::task::spawn_blocking(move || move_capture(&from, &to)).await??;
        Ok(target)
    }
    async fn import_envelope(&self, envelope: &Envelope) -> Result<(String, Vec<String>)> {
        let request = &envelope.request;
        let path = self.settle(envelope).await?;
        self.index(path.clone(), false).await?;
        let asset_id: String = sqlx::query_scalar("SELECT id FROM assets WHERE path=?")
            .bind(path.to_string_lossy().as_ref())
            .fetch_one(&self.db)
            .await?;
        {
            let _mutation = self.mutation_gate.write().await;
            sqlx::query("UPDATE assets SET name=?,search=? WHERE id=? AND name=? AND tags='' AND note='' AND rating=0")
                .bind(&request.display_name).bind(normalized(&format!("{} {}",request.display_name,path.display())))
                .bind(&asset_id).bind(path.file_name().unwrap().to_string_lossy().as_ref()).execute(&self.db).await?;
        }
        // Everything below repeats safely if it is interrupted, so the import is
        // marked done only once the folders and tags are in place.
        let mut warnings = vec![];
        let selection = || crate::selection::Selection::Ids {
            ids: vec![asset_id.clone()],
        };
        if !request.tags.is_empty() {
            self.update_selection(
                selection(),
                crate::selection::MetadataPatch {
                    tags: Some(crate::selection::TagChange::Add {
                        values: request.tags.clone(),
                    }),
                    ..Default::default()
                },
            )
            .await?;
        }
        let mut placed = false;
        for folder in &request.folders {
            match self
                .assign_selection(folder.clone(), selection(), false)
                .await
            {
                Ok(_) => placed = true,
                Err(_) => warnings.push(format!(
                    "「{}」の保存先フォルダが見つからないため、インポートに入れました",
                    request.display_name
                )),
            }
        }
        if !placed {
            // Received before the file was indexed, so a retry still counts as new.
            self.enter_inbox(&path, envelope.received_ms).await?;
        }
        sqlx::query("INSERT INTO collector_imports(id,payload,received_ms,asset_id,error) VALUES(?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET asset_id=excluded.asset_id,error=NULL")
            .bind(&request.id).bind(serde_json::to_string(envelope)?).bind(envelope.received_ms).bind(&asset_id).execute(&self.db).await?;
        Ok((path.to_string_lossy().into(), warnings))
    }
    pub async fn process_collector(&self) -> Result<CollectorBatch> {
        let _gate = self.collector_gate.lock().await;
        // Complete a receipt discard interrupted between the DB marker and
        // inbox deletion, including when the inbox file is already absent.
        let discarded: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM collector_imports WHERE error=? AND asset_id IS NULL LIMIT 512",
        )
        .bind(DISCARDED)
        .fetch_all(&self.db)
        .await?;
        for key in discarded {
            self.finish_collector_discard(&key).await?;
        }
        let inbox = self.directory.join("collector-inbox");
        let mut directory = match tokio::fs::read_dir(&inbox).await {
            Ok(d) => d,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(CollectorBatch {
                    paths: vec![],
                    warnings: vec![],
                })
            }
            Err(e) => return Err(e.into()),
        };
        let mut batch = CollectorBatch {
            paths: vec![],
            warnings: vec![],
        };
        let mut examined = 0;
        while let Some(entry) = directory.next_entry().await? {
            if entry.path().extension().is_none_or(|s| s != "json") {
                continue;
            }
            examined += 1;
            if examined > 512 {
                break;
            }
            if batch.paths.len() >= 32 {
                break;
            }
            let path = entry.path();
            let mut envelope = match load(&path) {
                Ok(e) => e,
                Err(error) => {
                    let rejected = self.directory.join("collector-rejected");
                    tokio::fs::create_dir_all(&rejected).await?;
                    tokio::fs::rename(
                        &path,
                        rejected.join(format!("{}.bad", uuid::Uuid::new_v4())),
                    )
                    .await?;
                    batch
                        .warnings
                        .push(format!("不正な受信記録を隔離しました: {error:#}"));
                    continue;
                }
            };
            let current = sqlx::query(
                "SELECT payload,retry_payload,asset_id,error FROM collector_imports WHERE id=?",
            )
            .bind(&envelope.request.id)
            .fetch_optional(&self.db)
            .await?;
            if let Some(row) = current {
                let previous: Envelope = serde_json::from_str(row.get("payload"))?;
                if previous.request != envelope.request
                    || previous.fingerprint != envelope.fingerprint
                {
                    batch
                        .warnings
                        .push("同じ収集IDの記録が一致しません。受信履歴を確認してください".into());
                    continue;
                }
                if row.get::<Option<String>, _>("asset_id").is_some() {
                    tokio::fs::remove_file(path).await?;
                    continue;
                }
                if row.get::<Option<String>, _>("error").is_some() {
                    continue;
                }
                if let Some(retry) = row.get::<Option<String>, _>("retry_payload") {
                    envelope = serde_json::from_str(&retry)?;
                }
            }
            match self.import_envelope(&envelope).await {
                Ok((source, warnings)) => {
                    batch.paths.push(source);
                    batch.warnings.extend(warnings);
                    tokio::fs::remove_file(path).await?;
                }
                Err(error) => {
                    sqlx::query("INSERT INTO collector_imports(id,payload,received_ms,asset_id,error) VALUES(?,?,?,NULL,?) ON CONFLICT(id) DO UPDATE SET error=excluded.error")
                        .bind(&envelope.request.id).bind(serde_json::to_string(&envelope)?).bind(envelope.received_ms).bind(format!("{error:#}").chars().take(2000).collect::<String>()).execute(&self.db).await?;
                }
            }
        }
        Ok(batch)
    }
    pub async fn retry_collector(&self, key: &str) -> Result<()> {
        let _gate = self.collector_gate.lock().await;
        let key = id(key)?;
        let asset: Option<String> = sqlx::query_scalar(
            "SELECT asset_id FROM collector_imports WHERE id=? AND error IS NOT ?",
        )
        .bind(&key)
        .bind(DISCARDED)
        .fetch_one(&self.db)
        .await?;
        ensure!(asset.is_none(), "この画像は登録済みです");
        let path = self
            .directory
            .join("collector-inbox")
            .join(format!("{key}.json"));
        let original = load(&path)?;
        let retry: Option<String> =
            sqlx::query_scalar("SELECT retry_payload FROM collector_imports WHERE id=?")
                .bind(&key)
                .fetch_one(&self.db)
                .await?;
        let mut envelope = match retry {
            Some(json) => serde_json::from_str(&json)?,
            None => original,
        };
        let (source, _held, fingerprint) = source(&self.directory, &envelope.request)?;
        envelope.request.file_path = source.to_string_lossy().into();
        envelope.fingerprint = fingerprint;
        sqlx::query(
            "UPDATE collector_imports SET retry_payload=?,error=NULL WHERE id=? AND asset_id IS NULL",
        )
        .bind(serde_json::to_string(&envelope)?)
        .bind(&key)
        .execute(&self.db)
        .await?;
        Ok(())
    }
    pub async fn discard_collector(&self, key: &str) -> Result<()> {
        let _gate = self.collector_gate.lock().await;
        let key = id(key)?;
        let asset: Option<String> =
            sqlx::query_scalar("SELECT asset_id FROM collector_imports WHERE id=?")
                .bind(&key)
                .fetch_one(&self.db)
                .await?;
        ensure!(
            asset.is_none(),
            "登録済み画像の収集履歴はここでは削除できません"
        );
        // Record intent first. A crash must never turn a discarded receipt back
        // into a fresh import or strand an invisible pending record forever.
        sqlx::query("UPDATE collector_imports SET error=? WHERE id=? AND asset_id IS NULL")
            .bind(DISCARDED)
            .bind(&key)
            .execute(&self.db)
            .await?;
        self.finish_collector_discard(&key).await
    }
    async fn finish_collector_discard(&self, key: &str) -> Result<()> {
        let key = id(key)?;
        let path = self
            .directory
            .join("collector-inbox")
            .join(format!("{key}.json"));
        match tokio::fs::remove_file(path).await {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        };
        sqlx::query("DELETE FROM collector_imports WHERE id=? AND asset_id IS NULL AND error=?")
            .bind(&key)
            .bind(DISCARDED)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub async fn collector_page_url(&self, key: &str) -> Result<String> {
        let payload: String =
            sqlx::query_scalar("SELECT payload FROM collector_imports WHERE id=?")
                .bind(id(key)?)
                .fetch_one(&self.db)
                .await?;
        let envelope: Envelope = serde_json::from_str(&payload)?;
        web_url(envelope.request.page_url)?.context("元ページのURLがありません")
    }
}
pub(crate) async fn transfer(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    from: &str,
    to: &str,
) -> Result<()> {
    sqlx::query("UPDATE collector_imports SET asset_id=? WHERE asset_id=?")
        .bind(to)
        .bind(from)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
