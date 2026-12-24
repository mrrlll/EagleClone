#[cfg(feature = "html-viewer-candidate")]
#[path = "package.rs"]
mod package;
#[path = "resources.rs"]
mod resources;

use super::*;
use anyhow::{bail, ensure, Context, Result};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::{BTreeSet, HashMap},
    fs::{self, File, OpenOptions},
    os::windows::io::AsRawHandle,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock},
    time::Duration,
};
use tauri::Emitter;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{DuplicateHandle, DUPLICATE_SAME_ACCESS},
    System::Threading::GetCurrentProcess,
};

type SessionSlot = Arc<Mutex<Option<Session>>>;
static SESSIONS: LazyLock<Mutex<HashMap<String, SessionSlot>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

type LaunchKey = (String, String);
static STARTING: LazyLock<std::sync::Mutex<HashMap<LaunchKey, tokio::sync::watch::Sender<bool>>>> =
    LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));

type ActiveMap = HashMap<LaunchKey, (Uuid, tokio::sync::watch::Sender<bool>)>;
static ACTIVE: LazyLock<std::sync::Mutex<ActiveMap>> =
    LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));

struct ActiveRun {
    key: LaunchKey,
    token: Uuid,
    sender: tokio::sync::watch::Sender<bool>,
}

impl ActiveRun {
    fn new(owner: &str, id: Uuid, token: Uuid) -> Self {
        let (sender, _) = tokio::sync::watch::channel(false);
        let mut run = Self {
            key: (owner.into(), id.to_string()),
            token,
            sender,
        };
        run.bind(owner, token);
        run
    }

    fn bind(&mut self, owner: &str, token: Uuid) {
        let mut all = ACTIVE.lock().unwrap_or_else(|error| error.into_inner());
        all.remove(&self.key);
        self.key.0 = owner.into();
        self.token = token;
        all.insert(self.key.clone(), (token, self.sender.clone()));
    }
}

impl Drop for ActiveRun {
    fn drop(&mut self) {
        let mut all = ACTIVE.lock().unwrap_or_else(|error| error.into_inner());
        if all
            .get(&self.key)
            .is_some_and(|(token, _)| *token == self.token)
        {
            all.remove(&self.key);
        }
    }
}

struct PendingLaunch {
    key: LaunchKey,
    receiver: tokio::sync::watch::Receiver<bool>,
}
impl Drop for PendingLaunch {
    fn drop(&mut self) {
        STARTING
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.key);
    }
}

async fn cancellable_launch<T>(
    pending: &mut Option<PendingLaunch>,
    directory: &Path,
    future: impl std::future::Future<Output = Result<T>>,
) -> Result<T> {
    let pending = pending.as_mut().context("起動トークンがありません")?;
    ensure!(!*pending.receiver.borrow(), "HTML の起動を中止しました");
    let result = tokio::select! {
        biased;
        _ = pending.receiver.changed() => Err(anyhow::anyhow!("HTML の起動を中止しました")),
        result = future => result,
    };
    if result.is_err() {
        tauri::async_runtime::spawn(recover_after_launch(directory.to_path_buf()));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepared_source_is_locked_and_replacement_has_a_new_version() -> Result<()> {
        let folder = tempfile::tempdir()?;
        let canonical = folder.path().canonicalize()?;
        let path = canonical.join("material.js");
        let replacement = canonical.join("new.js");
        let blocked = canonical.join("library");
        fs::create_dir(&blocked)?;
        fs::write(&path, b"first")?;
        fs::write(&replacement, b"other")?;
        let files = [resources::open(&path, &blocked, 64)?];
        let original = resources::fingerprint(&files)?;

        assert!(fs::write(&path, b"other").is_err());
        assert!(fs::rename(&replacement, &path).is_err());
        verify_prepared(&files, &blocked)?;
        assert_eq!(original, resources::fingerprint(&files)?);
        drop(files);

        fs::rename(&replacement, &path)?;
        let files = [resources::open(&path, &blocked, 64)?];
        assert_ne!(original, resources::fingerprint(&files)?);
        Ok(())
    }
}

async fn recover_after_launch(directory: PathBuf) {
    // The cancelled future drops its job broker. Give the OS a chance to release its lease.
    tokio::time::sleep(Duration::from_millis(250)).await;
    recover(directory).await;
}

#[derive(Clone, Deserialize, serde::Serialize)]
struct Generation {
    id: Uuid,
    fingerprint: String,
    created: u64,
}

impl Generation {
    fn description(&self) -> String {
        let created = (self.created > 0)
            .then(|| chrono::DateTime::from_timestamp(self.created as i64, 0))
            .flatten()
            .map(|time| time.format("%Y/%m/%d %H:%M:%S UTC").to_string())
            .unwrap_or_else(|| "日時の記録なし".into());
        format!("保存世代 {}\n作成日時 {}", self.id, created)
    }
}

#[derive(Default, Deserialize, serde::Serialize)]
#[serde(default)]
struct Preference {
    paths: Vec<PathBuf>,
    fingerprint: String,
    // The old format stored one UDF in this field. Keep it readable.
    profile: Option<Uuid>,
    generations: Vec<Generation>,
    keep: bool,
}

impl Preference {
    fn load(folder: &Path) -> Result<Self> {
        let mut value: Self = match fs::read(folder.join("approval.json")) {
            Ok(bytes) => {
                ensure!(bytes.len() < 2_000_000, "作品の許可記録が大きすぎます");
                serde_json::from_slice(&bytes)?
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(error) => return Err(error.into()),
        };
        if let Some(id) = value.profile.take() {
            value.keep = true;
            if !value
                .generations
                .iter()
                .any(|generation| generation.id == id)
            {
                value.generations.push(Generation {
                    id,
                    fingerprint: value.fingerprint.clone(),
                    created: 0,
                });
            }
        }
        Ok(value)
    }

    fn save(&self, folder: &Path) -> Result<()> {
        fs::create_dir_all(folder)?;
        let mut output = tempfile::NamedTempFile::new_in(folder)?;
        serde_json::to_writer(output.as_file_mut(), self)?;
        output.as_file().sync_all()?;
        output.persist(folder.join("approval.json"))?;
        Ok(())
    }
}

struct Session {
    token: Uuid,
    owner: String,
    reference: (PathBuf, String, String),
    entry: PathBuf,
    materials: Vec<PathBuf>,
    files: Vec<(PathBuf, File)>,
    generation: Option<Uuid>,
    keep: bool,
    zoom: f64,
    find: Option<(String, u64)>,
    active: ActiveRun,
    broker: Broker,
}

struct Prepared {
    entry: PathBuf,
    files: Vec<(PathBuf, File)>,
}
struct Broker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    interrupt: Option<tokio::sync::watch::Receiver<bool>>,
    workspace: PathBuf,
    _package_locks: Vec<File>,
}

pub(super) fn available() -> bool {
    #[cfg(feature = "html-viewer-candidate")]
    return true;
    #[cfg(not(feature = "html-viewer-candidate"))]
    return cfg!(debug_assertions)
        && debug_executable().is_some_and(|path| path.is_file())
        && std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some();
}

#[cfg(not(feature = "html-viewer-candidate"))]
fn debug_executable() -> Option<PathBuf> {
    let folder = option_env!("EAGLECLONE_HTML_HOST_BUILD")?;
    Some(Path::new(folder).join("HtmlHost.exe"))
}

fn host_command(mode: &str, workspace: &Path) -> Result<(Command, Vec<File>, Option<Value>)> {
    #[cfg(feature = "html-viewer-candidate")]
    {
        let host = package::verify().context("同梱 HTML ホストを確認できません")?;
        let mut command = Command::new(&host.executable);
        command
            .current_dir(host.executable.parent().unwrap())
            .env_clear();
        for name in [
            "SystemRoot",
            "WINDIR",
            "SystemDrive",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "USERPROFILE",
            "LOCALAPPDATA",
            "APPDATA",
        ] {
            if let Some(value) = std::env::var_os(name) {
                command.env(name, value);
            }
        }
        command
            .arg(if mode == "--broker" {
                "--bundled-broker"
            } else {
                mode
            })
            .arg(workspace);
        Ok((command, host.locks, Some(host.manifest)))
    }
    #[cfg(not(feature = "html-viewer-candidate"))]
    {
        let mut command =
            Command::new(debug_executable().context("HTML 試験ホストが見つかりません")?);
        command.arg(mode).arg(workspace);
        Ok((command, Vec::new(), None))
    }
}

impl Broker {
    async fn connect(workspace: &Path, start: Value, files: &[(PathBuf, File)]) -> Result<Self> {
        let (mut command, package_locks, manifest) = host_command("--broker", workspace)?;
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let mut broker = Self {
            input: child
                .stdin
                .take()
                .context("HTML ホストの入力がありません")?,
            output: BufReader::new(
                child
                    .stdout
                    .take()
                    .context("HTML ホストの応答がありません")?,
            ),
            child,
            interrupt: None,
            workspace: workspace.to_owned(),
            _package_locks: package_locks,
        };
        if let Some(manifest) = manifest {
            let ready = broker.exchange(manifest.clone(), 10).await
                .context("同梱 HTML ホストの起動と構成の確認に失敗しました")?;
            ensure!(
                ready["text"] == manifest["buildId"],
                "同梱 HTML ホストの版が一致しません"
            );
        }
        let mut start = start;
        let data = start["resources"]
            .as_array_mut()
            .context("素材表がありません")?;
        for (item, (_, file)) in data.iter_mut().zip(files) {
            item["handle"] = json!(broker.transfer(file)?);
        }
        let started = broker.send(start, 58).await;
        if cfg!(feature = "html-viewer-candidate") {
            started.context("作品を表示する前の隔離準備に失敗しました")?;
        } else {
            started?;
        }
        Ok(broker)
    }

    fn transfer(&self, file: &File) -> Result<isize> {
        let process = self
            .child
            .raw_handle()
            .context("HTML ホストが終了しました")?;
        let mut target = std::ptr::null_mut();
        let ok = unsafe {
            DuplicateHandle(
                GetCurrentProcess(),
                file.as_raw_handle(),
                process,
                &mut target,
                0,
                0,
                DUPLICATE_SAME_ACCESS,
            )
        };
        if ok == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(target as isize)
    }

    async fn send(&mut self, request: Value, seconds: u64) -> Result<Value> {
        if let Some(mut interrupt) = self.interrupt.take() {
            let result = tokio::select! {
                biased;
                _ = interrupt.wait_for(|stopped| *stopped) => Err(anyhow::anyhow!("作品の停止が要求されました")),
                result = self.exchange(request, seconds) => result,
            };
            self.interrupt = Some(interrupt);
            result
        } else {
            self.exchange(request, seconds).await
        }
    }

    async fn exchange(&mut self, request: Value, seconds: u64) -> Result<Value> {
        tokio::time::timeout(Duration::from_secs(seconds), async {
            let mut message = serde_json::to_vec(&request)?;
            message.push(b'\n');
            self.input.write_all(&message).await?;
            let mut line = String::new();
            self.output.read_line(&mut line).await?;
            ensure!(
                !line.is_empty(),
                "HTML ホストを隔離して起動できませんでした"
            );
            let reply: Value = serde_json::from_str(&line)?;
            ensure!(
                reply["ok"] == true,
                "{}",
                reply["text"]
                    .as_str()
                    .unwrap_or("HTML の操作を完了できませんでした")
            );
            Ok(reply)
        })
        .await
        .context("HTML ホストが応答しませんでした")?
    }

    async fn finish(mut self) {
        let _ = self.input.write_all(b"{\"op\":\"stop\"}\n").await;
        drop(self.input);
        let status = tokio::time::timeout(Duration::from_secs(8), self.child.wait()).await;
        if status.is_err() {
            let _ = self.child.kill().await;
        }
        // A previous child may have failed before it could report its own cleanup.
        if let Some(directory) = self.workspace.parent() {
            recover(directory.to_path_buf()).await;
        }
    }
}

fn trusted(window: &tauri::WebviewWindow, id: &str) -> Result<()> {
    ensure!(available(), "HTML ビューアーは隔離の公開前検証中です。");
    let url = window.url()?;
    let host = url.host_str().unwrap_or_default();
    let app_origin = url.port().is_none()
        && matches!(
            (url.scheme(), host),
            ("tauri", "localhost") | ("http" | "https", "tauri.localhost")
        )
        || (cfg!(debug_assertions)
            && url.scheme() == "http"
            && host == "localhost"
            && url.port() == Some(1420));
    ensure!(
        app_origin && (window.label() == "main" || window.label() == format!("viewer-{id}")),
        "このウィンドウから HTML を実行できません"
    );
    Ok(())
}

fn open_set(
    reference: &(PathBuf, String, String),
    selected: &[PathBuf],
    blocked: &Path,
) -> Result<(PathBuf, Vec<(PathBuf, File)>)> {
    let (entry, file) = resources::open(&reference.0, blocked, resources::MAX_BYTES)?;
    ensure!(
        catalog::html::identity_file(&file).as_deref() == Some(&reference.1)
            && format!("{:?}", file.metadata()?.modified()?) == reference.2,
        "登録済みの HTML が変更されています。再走査してください"
    );
    ensure!(
        selected.len() < resources::MAX_FILES,
        "素材の点数が上限を超えました"
    );
    let mut files = vec![(entry.clone(), file)];
    let mut names = BTreeSet::from([entry.clone()]);
    let mut bytes = 0;
    for path in selected {
        let (canonical, file) = resources::open(path, blocked, resources::MAX_BYTES)?;
        resources::mime(&canonical)?;
        if names.insert(canonical.clone()) {
            bytes += file.metadata()?.len();
            ensure!(bytes <= resources::MAX_BYTES, "素材の合計は512 MiBまでです");
            files.push((canonical, file));
        }
    }
    Ok((entry, files))
}

fn common_root(entry: &Path, files: &[(PathBuf, File)]) -> Result<PathBuf> {
    let root = entry
        .ancestors()
        .skip(1)
        .find(|root| files.iter().all(|(path, _)| path.starts_with(root)))
        .context("同じローカルドライブにある素材を選んでください")?;
    ensure!(
        root.parent().is_some(),
        "ドライブ全体を作品のルートにはできません"
    );
    Ok(root.to_owned())
}

fn prepared(
    reference: &(PathBuf, String, String),
    paths: &[PathBuf],
    blocked: &Path,
) -> Result<Prepared> {
    let (entry, files) = open_set(reference, paths, blocked)?;
    Ok(Prepared { entry, files })
}

fn same_file(path: &Path, held: &File, blocked: &Path) -> Result<bool> {
    let (location, current) = resources::open(path, blocked, resources::MAX_BYTES)?;
    let current_id = catalog::html::identity_file(&current).context("File ID がありません")?;
    let original_id = catalog::html::identity_file(held).context("File ID がありません")?;
    let now = current.metadata()?;
    let original = held.metadata()?;
    Ok(location == path
        && current_id == original_id
        && now.len() == original.len()
        && now.modified()? == original.modified()?)
}

fn verify_prepared(files: &[(PathBuf, File)], blocked: &Path) -> Result<()> {
    for (path, file) in files {
        ensure!(
            same_file(path, file, blocked)?,
            "素材が変更されました。作品を停止して再確認してください"
        );
    }
    Ok(())
}

async fn choose_generation(
    window: &tauri::WebviewWindow,
    prepared: &Prepared,
    prefs: &mut Preference,
    keep: bool,
    requested: Option<Uuid>,
    previous: Option<Uuid>,
) -> Result<Option<Option<Uuid>>> {
    if !keep {
        return Ok(Some(None));
    }
    let version = resources::fingerprint(&prepared.files)?;
    if requested.is_none() && previous.is_none() {
        if let Some(generation) = prefs
            .generations
            .iter()
            .rev()
            .find(|gen| gen.fingerprint == version)
        {
            return Ok(Some(Some(generation.id)));
        }
    }
    let selected = requested
        .or(previous)
        .or_else(|| prefs.generations.last().map(|gen| gen.id));
    if let Some(id) = selected {
        let original = prefs
            .generations
            .iter_mut()
            .find(|gen| gen.id == id)
            .context("選択した保存世代がありません")?;
        if original.fingerprint == version {
            return Ok(Some(Some(id)));
        }
        let root = common_root(&prepared.entry, &prepared.files)?;
        let version_names = prepared
            .files
            .iter()
            .take(12)
            .map(|(file, _)| file.strip_prefix(&root).unwrap_or(file).to_string_lossy())
            .collect::<Vec<_>>()
            .join("\n");
        let prompt = window.dialog().message(format!(
            "継承元\n{}\n\n開く版 {}\n入口と素材 {} 件\n{}{}\n\n現在の版のコードが以前の保存データを読むことを許可する場合は「確認した版に継承」を選択してください。",
            original.description(), &version[..16], prepared.files.len(), version_names,
            if prepared.files.len() > 12 { "\nほかの名前は素材の公開範囲の確認画面に表示されます。" } else { "" },
        )).title("作品の保存先を選択")
          .buttons(MessageDialogButtons::YesNoCancelCustom(
              "新しい保存領域".into(), "確認した版に継承".into(), "実行を中止".into(),
          )).parent(window);
        use tauri_plugin_dialog::MessageDialogResult;
        match tokio::task::spawn_blocking(move || prompt.blocking_show_with_result()).await? {
            MessageDialogResult::Custom(choice) if choice == "新しい保存領域" => {}
            MessageDialogResult::Custom(choice) if choice == "確認した版に継承" => {
                original.fingerprint = version;
                return Ok(Some(Some(id)));
            }
            _ => return Ok(None),
        }
    }
    let id = Uuid::new_v4();
    let created = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs();
    prefs.generations.push(Generation {
        id,
        fingerprint: version,
        created,
    });
    Ok(Some(Some(id)))
}

async fn launch(
    catalog: &Catalog,
    id: Uuid,
    reference: (PathBuf, String, String),
    owner: &str,
    prepared: Prepared,
    generation: Option<Uuid>,
    zoom: f64,
) -> Result<Session> {
    let Prepared { entry, files } = prepared;
    let workspace = catalog.directory.join("html-works");
    let root = common_root(&entry, &files)?;
    let mut table = Vec::with_capacity(files.len());
    let mut keys = BTreeSet::new();
    for (path, file) in &files {
        let key = resources::relative_key(path, &root)?;
        ensure!(
            keys.insert(key.to_lowercase()),
            "同じ相対名の素材があります"
        );
        table.push(
            json!({ "key": key, "mime": resources::mime(path)?, "length": file.metadata()?.len() }),
        );
    }
    verify_prepared(&files, &catalog.directory)?;
    let origin_id = generation.unwrap_or_else(Uuid::new_v4);
    let profile = generation
        .map(|key| {
            workspace
                .join(id.to_string())
                .join(key.to_string())
                .join("profile")
        })
        .unwrap_or_default();
    fs::create_dir_all(&workspace)?;
    let start = json!({
            "origin": format!("work://w-{origin_id}.invalid/"),
            "entry": resources::relative_key(&entry, &root)?,
            "profile": profile,
            "resources": table,
            "deferNavigation": true,
    });
    #[cfg(all(debug_assertions, feature = "html-viewer-test"))]
    let start = {
        let mut start = start;
        start["traceLoopback"] = json!(std::env::var_os("EAGLECLONE_TEST_HTML_NETLOG").is_some());
        start
    };
    let mut broker = Broker::connect(&workspace, start, &files).await?;
    let token = Uuid::new_v4();
    let active = ActiveRun::new(owner, id, token);
    broker.interrupt = Some(active.sender.subscribe());
    Ok(Session {
        token,
        owner: owner.to_owned(),
        reference,
        entry,
        materials: files.iter().skip(1).map(|(path, _)| path.clone()).collect(),
        files,
        generation,
        keep: generation.is_some(),
        zoom,
        find: None,
        active,
        broker,
    })
}

async fn confirm(window: &tauri::WebviewWindow, title: &str, detail: String) -> Result<bool> {
    let prompt = window
        .dialog()
        .message(detail)
        .title(title)
        .buttons(MessageDialogButtons::OkCancel)
        .parent(window);
    Ok(tokio::task::spawn_blocking(move || prompt.blocking_show()).await?)
}

fn string(options: &Value, key: &str, limit: usize) -> Result<Option<String>> {
    match options.get(key).and_then(Value::as_str) {
        Some(value) if value.len() <= limit => Ok(Some(value.to_owned())),
        Some(_) => bail!("入力が長すぎます"),
        _ => Ok(None),
    }
}

fn profile_size(root: &Path) -> u64 {
    use std::os::windows::fs::MetadataExt;

    let mut remaining = vec![root.to_owned()];
    let mut bytes = 0u64;
    while let Some(path) = remaining.pop() {
        let Ok(info) = fs::symlink_metadata(&path) else {
            continue;
        };
        if info.file_attributes() & 0x400 != 0 {
            continue;
        }
        if info.is_dir() {
            if let Ok(list) = fs::read_dir(path) {
                remaining.extend(list.flatten().map(|entry| entry.path()));
            }
        } else {
            bytes = bytes.saturating_add(info.len());
        }
    }
    bytes
}

fn placement(window: &tauri::WebviewWindow, options: &Value) -> Result<Value> {
    let valid = window.is_visible()? && !window.is_minimized()?;
    let n = |key: &str| {
        options[key]
            .as_i64()
            .unwrap_or_default()
            .clamp(-32768, 32768)
    };
    Ok(json!({
        "op": "mount",
        "window": window.hwnd()?.0 as isize,
        "x": n("x"), "y": n("y"),
        "width": if valid { n("width").max(0) } else { 0 },
        "height": if valid { n("height").max(0) } else { 0 },
    }))
}

pub(super) async fn recover(directory: PathBuf) {
    if !available() {
        return;
    }
    let workspace = directory.join("html-works");
    if !fs::read_dir(&workspace)
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| entry.file_name().to_string_lossy().starts_with("session-"))
    {
        return;
    }
    for delay in [0, 250, 1500] {
        tokio::time::sleep(Duration::from_millis(delay)).await;
        let Ok((mut command, _locks, _)) = host_command("--reap", &workspace) else {
            return;
        };
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            command
                .kill_on_drop(true)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status(),
        )
        .await;
        if matches!(result, Ok(Ok(status)) if status.success()) {
            return;
        }
    }
}

pub(super) async fn stop_window(label: String) {
    for ((owner, _), pending) in STARTING.lock().unwrap_or_else(|e| e.into_inner()).iter() {
        if owner == &label {
            let _ = pending.send(true);
        }
    }
    for ((owner, _), (_, stop)) in ACTIVE.lock().unwrap_or_else(|e| e.into_inner()).iter() {
        if owner == &label {
            let _ = stop.send(true);
        }
    }
    let slots = SESSIONS.lock().await.values().cloned().collect::<Vec<_>>();
    for slot in slots {
        let mut state = slot.lock().await;
        if state.as_ref().is_some_and(|session| session.owner == label) {
            let session = state.take().unwrap();
            drop(state);
            session.broker.finish().await;
        }
    }
}

pub(super) async fn control(
    window: tauri::WebviewWindow,
    catalog: SharedCatalog,
    asset_id: String,
    operation: String,
    token: Option<String>,
    options: Value,
) -> Result<Value> {
    let id = Uuid::parse_str(&asset_id)?;
    ensure!(id.to_string() == asset_id, "作品 ID が正しくありません");
    trusted(&window, &asset_id)?;
    let key = (window.label().to_owned(), asset_id.clone());
    if operation == "stop" {
        let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((known, stop)) = active.get(&key) {
            if token
                .as_deref()
                .and_then(|value| Uuid::parse_str(value).ok())
                == Some(*known)
            {
                let _ = stop.send(true);
            }
        }
    }
    let mut cancellation = {
        let mut starting = STARTING.lock().unwrap_or_else(|e| e.into_inner());
        if operation == "cancel-start" {
            if let Some(active) = starting.get(&key) {
                let _ = active.send(true);
            }
            return Ok(Value::Null);
        }
        if matches!(
            operation.as_str(),
            "start" | "materials" | "retention" | "revoke"
        ) {
            ensure!(!starting.contains_key(&key), "作品の開始処理が進行中です");
            let (sender, receiver) = tokio::sync::watch::channel(false);
            starting.insert(key.clone(), sender);
            Some(PendingLaunch { key, receiver })
        } else {
            None
        }
    };
    let slot = {
        let mut sessions = SESSIONS.lock().await;
        sessions.entry(asset_id.clone()).or_default().clone()
    };
    let mut state = slot.lock().await;

    if operation == "start" {
        let reference = catalog.html_reference(&asset_id).await?;
        if let Some(session) = state.as_mut() {
            ensure!(
                session.reference == reference,
                "作品が更新されました。開き直してください"
            );
            // A trusted viewer window for this same asset can take over a running pane.
            ensure!(
                session.owner == window.label() || window.label() == format!("viewer-{id}"),
                "作品は別ウィンドウで開いています"
            );
            session.broker.send(json!({"op":"mount"}), 5).await?;
            let old_owner = std::mem::replace(&mut session.owner, window.label().into());
            session.token = Uuid::new_v4();
            session.active.bind(&session.owner, session.token);
            if old_owner != session.owner {
                let _ = window.emit_to(
                    old_owner.as_str(),
                    "html-moved",
                    json!({"assetId": asset_id, "owner": old_owner}),
                );
            }
        } else {
            let folder = catalog.directory.join("html-works").join(&asset_id);
            let mut prefs = Preference::load(&folder)?;
            let mut work = prepared(&reference, &prefs.paths, &catalog.directory);
            if !prefs.paths.is_empty()
                && !work.as_ref().is_ok_and(|work| {
                    resources::fingerprint(&work.files).ok().as_deref()
                        == Some(prefs.fingerprint.as_str())
                })
            {
                if !confirm(
                    &window,
                    "素材の版が変更されています",
                    "記憶した素材の許可を取り消し、入口だけで開きますか？".into(),
                )
                .await?
                {
                    return Ok(Value::Null);
                }
                prefs.paths.clear();
                prefs.fingerprint.clear();
                prefs.save(&folder)?;
                work = prepared(&reference, &[], &catalog.directory);
            }
            let work = work?;
            let keep = options["keep"].as_bool().unwrap_or(prefs.keep);
            let requested = options["generation"]
                .as_str()
                .map(Uuid::parse_str)
                .transpose()?;
            let Some(generation) =
                choose_generation(&window, &work, &mut prefs, keep, requested, None).await?
            else {
                return Ok(Value::Null);
            };
            if keep || prefs.keep || !prefs.paths.is_empty() {
                prefs.keep = keep;
                prefs.save(&folder)?;
            }
            *state = Some(
                cancellable_launch(
                    &mut cancellation,
                    &catalog.directory,
                    launch(
                        &catalog,
                        id,
                        reference,
                        window.label(),
                        work,
                        generation,
                        1.0,
                    ),
                )
                .await?,
            );
            catalog.mark_used(&asset_id).await?;
        }
        let session = state.as_ref().context("作品を開けませんでした")?;
        let folder = catalog.directory.join("html-works").join(id.to_string());
        return Ok(json!({
            "session": session.token, "keep": session.keep, "zoom": session.zoom,
            "find": session.find, "remember": !Preference::load(&folder)?.paths.is_empty(),
        }));
    }

    if operation == "remember-status" {
        let folder = catalog.directory.join("html-works").join(id.to_string());
        return Ok(json!({ "remember": !Preference::load(&folder)?.paths.is_empty() }));
    }

    if operation == "preference" && state.is_none() {
        let folder = catalog.directory.join("html-works").join(id.to_string());
        let prefs = Preference::load(&folder)?;
        let (prefs, generations) = tokio::task::spawn_blocking(move || {
            let generations = prefs.generations.iter().map(|generation| {
                let size = profile_size(&folder.join(generation.id.to_string()).join("profile"));
                json!({"id":generation.id,"revision":generation.fingerprint.get(..16),"size":size,"created":generation.created})
            }).collect::<Vec<_>>();
            (prefs, generations)
        }).await?;
        let total = generations
            .iter()
            .map(|gen| gen["size"].as_u64().unwrap_or_default())
            .fold(0u64, u64::saturating_add);
        return Ok(
            json!({ "keep": prefs.keep, "remember": !prefs.paths.is_empty(), "size": total, "generations": generations }),
        );
    }

    if operation == "clear-generation" && state.is_none() {
        let folder = catalog.directory.join("html-works").join(id.to_string());
        let mut prefs = Preference::load(&folder)?;
        let generation = Uuid::parse_str(
            options["generation"]
                .as_str()
                .context("保存世代を選択してください")?,
        )?;
        let selected = prefs
            .generations
            .iter()
            .find(|version| version.id == generation)
            .context("保存世代が見つかりません")?;
        if confirm(
            &window,
            "選択した保存世代を消去",
            format!(
                "{}\n\nこの世代に保存した作品データを消去します。",
                selected.description()
            ),
        )
        .await?
        {
            let data = folder.join(generation.to_string());
            if data.exists() {
                fs::remove_dir_all(data)?;
            }
            prefs.generations.retain(|version| version.id != generation);
            prefs.save(&folder)?;
        }
        return Ok(Value::Null);
    }

    if operation == "clear" && state.is_none() {
        let preference = catalog.directory.join("html-works").join(id.to_string());
        if preference.exists()
            && confirm(
                &window,
                "作品のデータを消去",
                "記憶した素材の許可と保存データを消去します。".into(),
            )
            .await?
        {
            fs::remove_dir_all(preference)?;
        }
        return Ok(Value::Null);
    }

    let session = state.as_mut().context("HTML セッションが終了しました")?;
    #[cfg(all(debug_assertions, feature = "html-viewer-test"))]
    if session.owner == window.label()
        && matches!(
            operation.as_str(),
            "measure"
                | "snapshot"
                | "test-copy"
                | "test-input"
                | "test-output"
                | "crash-test"
                | "placement"
                | "native-click"
        )
    {
        if matches!(operation.as_str(), "placement" | "native-click") {
            let x = options["x"].as_u64().unwrap_or(15).min(16000);
            let y = options["y"].as_u64().unwrap_or(15).min(16000);
            let mut reply = session
                .broker
                .send(json!({"op":operation,"x":x,"y":y}), 8)
                .await?;
            reply["host"] = json!(window.hwnd()?.0 as isize);
            return Ok(reply);
        }
        if operation == "snapshot" {
            let directory = catalog.directory.join("html-test-evidence");
            fs::create_dir_all(&directory)?;
            let path = directory.join(format!("{}.png", Uuid::new_v4()));
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)?;
            let handle = session.broker.transfer(&file)?;
            session
                .broker
                .send(json!({"op": operation, "window": handle}), 20)
                .await?;
            return Ok(json!({ "path": path }));
        }
        return session
            .broker
            .send(
                json!({"op":operation,"text":string(&options,"text",12)?}),
                9,
            )
            .await;
    }
    ensure!(
        session.owner == window.label()
            && token
                .as_deref()
                .and_then(|token| Uuid::parse_str(token).ok())
                == Some(session.token),
        "この HTML セッションを操作できません"
    );
    if operation == "stop"
        || catalog.html_reference(&asset_id).await.ok().as_ref() != Some(&session.reference)
        || (matches!(operation.as_str(), "status" | "reload")
            && verify_prepared(&session.files, &catalog.directory).is_err())
    {
        let view = state.take().unwrap();
        view.broker.finish().await;
        ensure!(
            operation == "stop",
            "作品の入口または素材が変更されました。作品を停止しました。"
        );
        return Ok(Value::Null);
    }

    let result = match operation.as_str() {
        "mount" => session.broker.send(placement(&window, &options)?, 48).await,
        "status" => {
            let result = session.broker.send(json!({"op":"status"}), 9).await;
            if result
                .as_ref()
                .ok()
                .and_then(|reply| reply["event"].as_str())
                .is_some_and(|event| matches!(event, "frame-focus" | "search-focus" | "escape"))
            {
                let _ = window.set_focus();
            }
            result
        }
        "find-next" | "find-previous" | "back" | "forward" | "arm-output" => {
            session.broker.send(json!({"op": operation}), 9).await
        }
        "input-cancel" => session.broker.send(json!({"op":"input-discard"}), 8).await,
        "find" => {
            let term = string(&options, "text", 512)?.unwrap_or_default();
            let reply = session
                .broker
                .send(json!({"op":"find", "text":term}), 9)
                .await?;
            session.find =
                (!term.is_empty()).then(|| (term, reply["matches"].as_u64().unwrap_or(0)));
            Ok(reply)
        }
        "zoom" => {
            let zoom = options["number"].as_f64().unwrap_or(1.0).clamp(0.5, 3.0);
            let reply = session
                .broker
                .send(json!({"op":"zoom", "number":zoom}), 6)
                .await?;
            session.zoom = zoom;
            Ok(reply)
        }
        "reload" => session.broker.send(json!({"op":"reload"}), 48).await,
        "input" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            let offer = session.broker.send(json!({"op":"input-begin"}), 8).await?;
            let ticket = offer["ticket"]
                .as_str()
                .context("作品の入力要求がありません")?;
            let dialog = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("作品に渡すファイルを1件選択");
            let file = tokio::task::spawn_blocking(move || dialog.blocking_pick_file()).await?;
            if let Some(file) = file {
                let selected = (|| -> Result<_> {
                    let (path, file) =
                        resources::open(&file.into_path()?, &catalog.directory, 64 * 1024 * 1024)?;
                    Ok((path, session.broker.transfer(&file)?))
                })();
                match selected {
                    Ok((path, handle)) => session.broker.send(json!({"op":"input","ticket":ticket,"window":handle,"text":path.file_name().and_then(|n| n.to_str())}), 12).await,
                    Err(error) => {
                        session.broker.send(json!({"op":"input","ticket":ticket}), 8).await?;
                        Err(error)
                    }
                }
            } else {
                session
                    .broker
                    .send(json!({"op":"input","ticket":ticket}), 8)
                    .await
            }
        }
        "external-link" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            let linked = session.broker.send(json!({"op":"take-link"}), 8).await?;
            let raw = linked["text"].as_str().context("リンクがありません")?;
            ensure!(
                raw.len() < 2048 && !raw.chars().any(char::is_control),
                "リンク先が正しくありません"
            );
            let url = tauri::Url::parse(raw)?;
            ensure!(
                matches!(url.scheme(), "http" | "https")
                    && url.host().is_some()
                    && url.username().is_empty()
                    && url.password().is_none(),
                "リンク先が正しくありません"
            );
            if confirm(
                &window,
                "外部のブラウザーで開く",
                format!(
                    "{}\nEagleClone の通信とファイルの制限は適用されません。",
                    url
                ),
            )
            .await?
            {
                window.opener().open_url(url.as_str(), None::<&str>)?;
            }
            Ok(Value::Null)
        }
        "save-output" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            let status = session.broker.send(json!({"op":"status"}), 8).await?;
            let extension = status["event"]
                .as_str()
                .and_then(|event| event.strip_prefix("output:"))
                .unwrap_or("");
            ensure!(
                matches!(
                    extension,
                    "png" | "jpg" | "jpeg" | "webp" | "txt" | "json" | "csv"
                ),
                "作品から受け取った生成物がありません"
            );
            let dialog = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("生成物を新しいファイルに保存")
                .set_file_name(format!("output.{extension}"))
                .add_filter("作品の出力", &[extension]);
            if let Some(file) =
                tokio::task::spawn_blocking(move || dialog.blocking_save_file()).await?
            {
                let target = file.into_path()?;
                ensure!(
                    target
                        .extension()
                        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension)),
                    "保存形式が一致しません"
                );
                let parent = target.parent().context("保存先を確認できません")?;
                resources::require_safe_path(parent, &catalog.directory, false)?;
                resources::relative_key(&target, parent)?;
                let file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&target)?;
                let result = session
                    .broker
                    .send(
                        json!({"op":"save-output", "window":session.broker.transfer(&file)?}),
                        15,
                    )
                    .await;
                drop(file);
                if result.is_err() {
                    let _ = fs::remove_file(target);
                }
                result
            } else {
                session.broker.send(json!({"op":"discard-output"}), 8).await
            }
        }
        "materials" | "revoke" | "retention" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            let mut materials = session.materials.clone();
            if operation == "materials" {
                let dialog = window
                    .dialog()
                    .file()
                    .set_parent(&window)
                    .set_title("作品に公開する素材だけを選択")
                    .set_directory(
                        session
                            .entry
                            .parent()
                            .context("作品の場所を確認できません")?,
                    );
                let Some(list) =
                    tokio::task::spawn_blocking(move || dialog.blocking_pick_files()).await?
                else {
                    return Ok(Value::Null);
                };
                materials.extend(
                    list.into_iter()
                        .map(|file| file.into_path())
                        .collect::<Result<Vec<_>, _>>()?,
                );
                materials.sort();
                materials.dedup();
            } else if operation == "revoke" {
                materials.clear();
            }
            let reference = session.reference.clone();
            let (_, files) = open_set(&reference, &materials, &catalog.directory)?;
            let root = common_root(&reference.0, &files)?;
            let names = files
                .iter()
                .skip(1)
                .map(|(path, _)| {
                    path.strip_prefix(&root)
                        .unwrap_or(path)
                        .to_string_lossy()
                        .into_owned()
                })
                .collect::<Vec<_>>();
            let bytes = files
                .iter()
                .skip(1)
                .map(|(_, file)| file.metadata().map(|metadata| metadata.len()))
                .collect::<std::io::Result<Vec<_>>>()?
                .iter()
                .sum::<u64>();
            let keep = if operation == "retention" {
                options["keep"].as_bool().unwrap_or(false)
            } else {
                session.keep
            };
            let remember = if operation == "revoke" {
                false
            } else {
                options["remember"].as_bool().unwrap_or(false)
            };
            let pages = names.len().div_ceil(16).max(1);
            for page in 0..pages {
                let start = page * 16;
                let end = names.len().min(start + 16);
                let accepted = confirm(&window, "作品の公開範囲を確認", format!(
                    "ルート {}\n{}点、{} バイト（{}/{}）\n{}\n\n作品の JavaScript が選んだ全ファイルを読めます。再読み込みすると一時データが消えます。",
                    root.display(), names.len(), bytes, page + 1, pages, names[start..end].join("\n")
                )).await?;
                if !accepted {
                    return Ok(Value::Null);
                }
            }
            let folder = catalog.directory.join("html-works").join(id.to_string());
            let mut prefs = Preference::load(&folder)?;
            let prepared = Prepared {
                entry: files[0].0.clone(),
                files,
            };
            if operation == "revoke" {
                // Revoke before stopping/restarting so a launch failure cannot
                // resurrect the permission on the next open.
                prefs.paths.clear();
                prefs.fingerprint.clear();
                prefs.save(&folder)?;
            }
            let reference = session.reference.clone();
            let generation = session.generation;
            let zoom = session.zoom;
            let prior = if operation == "revoke" {
                let old = state.take().unwrap();
                old.broker.finish().await;
                None
            } else {
                generation
            };

            let Some(generation) =
                choose_generation(&window, &prepared, &mut prefs, keep, None, prior).await?
            else {
                return Ok(if state.is_none() {
                    json!({"stopped":true,"remember":false})
                } else {
                    Value::Null
                });
            };
            verify_prepared(&prepared.files, &catalog.directory)?;
            if operation == "materials" && remember {
                prefs.paths = prepared
                    .files
                    .iter()
                    .skip(1)
                    .map(|(path, _)| path.clone())
                    .collect();
                prefs.fingerprint = resources::fingerprint(&prepared.files)?;
            }
            prefs.keep = keep;
            prefs.save(&folder)?;
            if let Some(old) = state.take() {
                old.broker.finish().await;
            }
            let replacement = cancellable_launch(
                &mut cancellation,
                &catalog.directory,
                launch(
                    &catalog,
                    id,
                    reference,
                    window.label(),
                    prepared,
                    generation,
                    zoom,
                ),
            )
            .await;
            let mut replacement = match replacement {
                Ok(session) => session,
                Err(error) => {
                    return Ok(json!({ "stopped":true,
                    "remember":!prefs.paths.is_empty(), "text":error.to_string() }))
                }
            };
            if let Err(error) = replacement
                .broker
                .send(json!({"op":"zoom","number":zoom}), 6)
                .await
            {
                replacement.broker.finish().await;
                return Ok(json!({ "stopped":true,
                    "remember":!prefs.paths.is_empty(), "text":error.to_string() }));
            }
            let reply = json!({ "session": replacement.token, "keep": replacement.keep,
                "zoom": zoom, "remember": !prefs.paths.is_empty() });
            *state = Some(replacement);
            Ok(reply)
        }
        _ => bail!("HTML の操作を認識できません"),
    };
    if result.is_err() && matches!(operation.as_str(), "status" | "mount" | "reload") {
        if let Some(session) = state.take() {
            session.broker.finish().await;
        }
    }
    result
}
