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

#[derive(Deserialize, serde::Serialize)]
struct Preference {
    paths: Vec<PathBuf>,
    fingerprint: String,
    profile: Option<Uuid>,
}

struct Session {
    token: Uuid,
    owner: String,
    reference: (PathBuf, String, String),
    entry: PathBuf,
    materials: Vec<PathBuf>,
    keep: bool,
    broker: Broker,
}
struct Broker {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

pub(super) fn available() -> bool {
    cfg!(debug_assertions)
        && executable().is_some_and(|path| path.is_file())
        && std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some()
}

fn executable() -> Option<PathBuf> {
    let folder = option_env!("EAGLECLONE_HTML_HOST_BUILD")?;
    Some(Path::new(folder).join("HtmlHost.exe"))
}

impl Broker {
    async fn connect(workspace: &Path, start: Value, files: &[(PathBuf, File)]) -> Result<Self> {
        let mut child = Command::new(executable().context("HTML 試験ホストが見つかりません")?)
            .arg("--broker")
            .arg(workspace)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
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
        };
        let mut start = start;
        let data = start["resources"]
            .as_array_mut()
            .context("素材表がありません")?;
        for (item, (_, file)) in data.iter_mut().zip(files) {
            item["handle"] = json!(broker.transfer(file)?);
        }
        broker.send(start, 58).await?;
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
        let _ = tokio::time::timeout(Duration::from_secs(12), self.child.wait()).await;
    }
}

fn trusted(window: &tauri::WebviewWindow, id: &str) -> Result<()> {
    ensure!(available(), "HTML ビューアーは隔離の公開前検証中です。");
    let url = window.url()?;
    let host = url.host_str().unwrap_or_default();
    let app_origin = matches!(
        (url.scheme(), host),
        ("tauri", "localhost") | ("http" | "https", "tauri.localhost")
    ) || (cfg!(debug_assertions)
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

async fn start(
    catalog: &Catalog,
    id: Uuid,
    reference: (PathBuf, String, String),
    owner: &str,
    selected: Option<Vec<PathBuf>>,
    keep: Option<bool>,
    remember: bool,
    inherit_data: bool,
) -> Result<Session> {
    let workspace = catalog.directory.join("html-works");
    let prefs = workspace.join(id.to_string());
    let manifest = prefs.join("approval.json");
    let approved: Option<Preference> = fs::read(&manifest)
        .ok()
        .filter(|data| data.len() < 2_000_000)
        .and_then(|data| serde_json::from_slice(&data).ok());
    let keep = keep.unwrap_or_else(|| approved.as_ref().is_some_and(|p| p.profile.is_some()));
    let explicit = selected.is_some();
    let mut paths = selected.unwrap_or_else(|| {
        approved
            .as_ref()
            .map(|p| p.paths.clone())
            .unwrap_or_default()
    });
    let (entry, mut files) = if explicit {
        open_set(&reference, &paths, &catalog.directory)?
    } else {
        open_set(&reference, &paths, &catalog.directory)
            .or_else(|_| open_set(&reference, &[], &catalog.directory))?
    };

    let mut version = None;
    if approved.is_some() || remember || keep {
        version = Some(resources::fingerprint(&files)?);
    }
    let matches = approved
        .as_ref()
        .is_some_and(|p| Some(&p.fingerprint) == version.as_ref());
    if approved.is_some() && !matches && !explicit {
        // A new file generation never inherits the old permissions or data.
        paths.clear();
        files.truncate(1);
        version = keep.then(|| resources::fingerprint(&files)).transpose()?;
    }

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
    let profile_id = keep.then(|| {
        approved
            .as_ref()
            .filter(|_| matches || inherit_data)
            .and_then(|p| p.profile)
            .unwrap_or_else(Uuid::new_v4)
    });
    let origin_id = profile_id.unwrap_or_else(Uuid::new_v4);
    let profile = profile_id
        .map(|key| prefs.join(key.to_string()).join("profile"))
        .unwrap_or_default();
    fs::create_dir_all(&workspace)?;
    let broker = Broker::connect(
        &workspace,
        json!({
            "origin": format!("work://w-{origin_id}.invalid/"),
            "entry": resources::relative_key(&entry, &root)?,
            "profile": profile,
            "resources": table,
        }),
        &files,
    )
    .await?;
    let remember = remember
        || (!explicit && matches && approved.as_ref().is_some_and(|p| !p.paths.is_empty()));
    if remember || keep || explicit {
        fs::create_dir_all(&prefs)?;
        let state = Preference {
            paths: if remember { paths.clone() } else { Vec::new() },
            fingerprint: version.unwrap_or_default(),
            profile: profile_id,
        };
        let mut output = tempfile::NamedTempFile::new_in(&prefs)?;
        serde_json::to_writer(output.as_file_mut(), &state)?;
        output.persist(&manifest)?;
    }
    Ok(Session {
        token: Uuid::new_v4(),
        owner: owner.to_owned(),
        reference,
        entry,
        materials: paths,
        keep,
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
    let mut remaining = vec![root.to_owned()];
    let mut bytes = 0u64;
    let mut count = 0;
    while let Some(path) = remaining.pop() {
        let Ok(list) = fs::read_dir(path) else {
            continue;
        };
        for entry in list.flatten() {
            count += 1;
            if count > 10_000 {
                return bytes;
            }
            if let Ok(info) = fs::symlink_metadata(entry.path()) {
                use std::os::windows::fs::MetadataExt;
                if info.file_attributes() & 0x400 != 0 {
                    continue;
                }
                if info.is_dir() {
                    remaining.push(entry.path());
                } else {
                    bytes = bytes.saturating_add(info.len());
                }
            }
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

pub(super) async fn stop_window(label: String) {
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
            if old_owner != session.owner {
                let _ = window.emit_to(
                    old_owner.as_str(),
                    "html-moved",
                    json!({"assetId": asset_id, "owner": old_owner}),
                );
            }
        } else {
            let keep = options["keep"].as_bool();
            let inherit_data = keep == Some(true)
                && options["inherit"].as_bool() == Some(true)
                && confirm(
                    &window,
                    "以前の作品データを引き継ぐ",
                    "更新された作品の JavaScript が以前の保存データを読めるようになります。".into(),
                )
                .await?;
            *state = Some(
                start(
                    &catalog,
                    id,
                    reference,
                    window.label(),
                    None,
                    keep,
                    false,
                    inherit_data,
                )
                .await?,
            );
            catalog.mark_used(&asset_id).await?;
        }
        let session = state.as_ref().context("作品を開けませんでした")?;
        return Ok(json!({ "session": session.token, "keep": session.keep }));
    }

    if operation == "preference" && state.is_none() {
        let prefs = catalog.directory.join("html-works").join(id.to_string());
        let approval: Option<Preference> = fs::read(prefs.join("approval.json"))
            .ok()
            .filter(|data| data.len() < 2_000_000)
            .and_then(|data| serde_json::from_slice(&data).ok());
        let keep = approval
            .as_ref()
            .is_some_and(|approval| approval.profile.is_some());
        let remember = approval
            .as_ref()
            .is_some_and(|approval| !approval.paths.is_empty());
        let size = approval
            .and_then(|approval| approval.profile)
            .map(|key| profile_size(&prefs.join(key.to_string()).join("profile")))
            .unwrap_or(0);
        return Ok(json!({ "keep": keep, "remember": remember, "size": size }));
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
    #[cfg(debug_assertions)]
    if session.owner == window.label()
        && matches!(
            operation.as_str(),
            "measure" | "snapshot" | "test-copy" | "test-input" | "test-output"
        )
    {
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
    {
        let view = state.take().unwrap();
        view.broker.finish().await;
        ensure!(operation == "stop", "作品の登録先が変更されました。");
        return Ok(Value::Null);
    }

    let result = match operation.as_str() {
        "mount" => session.broker.send(placement(&window, &options)?, 6).await,
        "status" => {
            let result = session.broker.send(json!({"op":"status"}), 9).await;
            if result.as_ref().ok().and_then(|reply| reply["event"].as_str()).is_some_and(|event| matches!(event, "frame-focus" | "search-focus" | "escape")) {
                let _ = window.set_focus();
            }
            result
        }
        "find-next" | "find-previous" | "back" | "forward" | "arm-output" =>
            session.broker.send(json!({"op": operation}), 9).await,
        "input-cancel" => session.broker.send(json!({"op":"input"}), 8).await,
        "find" => session.broker.send(json!({"op":"find", "text":string(&options,"text",512)?}), 9).await,
        "zoom" => session.broker.send(json!({"op":"zoom", "number":options["number"].as_f64().unwrap_or(1.0).clamp(0.5,3.0)}), 6).await,
        "reload" => session.broker.send(json!({"op":"reload"}), 48).await,
        "input" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            ensure!(session.broker.send(json!({"op":"status"}), 9).await?["event"] == "input", "作品内のファイル選択ボタンを押してください");
            let dialog = window.dialog().file().set_parent(&window).set_title("作品に渡すファイルを1件選択");
            let file = tokio::task::spawn_blocking(move || dialog.blocking_pick_file()).await?;
            if let Some(file) = file {
                let (path, file) = resources::open(&file.into_path()?, &catalog.directory, 64 * 1024 * 1024)?;
                session.broker.send(json!({"op":"input","window":session.broker.transfer(&file)?,"text":path.file_name().and_then(|n| n.to_str())}), 12).await
            } else {
                session.broker.send(json!({"op":"input"}), 8).await
            }
        }
        "external-link" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            let linked = session.broker.send(json!({"op":"take-link"}), 8).await?;
            let raw = linked["text"].as_str().context("リンクがありません")?;
            ensure!(raw.len() < 2048 && !raw.chars().any(char::is_control), "リンク先が正しくありません");
            let url = tauri::Url::parse(raw)?;
            ensure!(matches!(url.scheme(), "http" | "https") && url.host().is_some() && url.username().is_empty() && url.password().is_none(), "リンク先が正しくありません");
            if confirm(&window, "外部のブラウザーで開く", format!("{}\nEagleClone の通信とファイルの制限は適用されません。", url)).await? {
                window.opener().open_url(url.as_str(), None::<&str>)?;
            }
            Ok(Value::Null)
        }
        "save-output" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            let status = session.broker.send(json!({"op":"status"}), 8).await?;
            let extension = status["event"].as_str().and_then(|event| event.strip_prefix("output:")).unwrap_or("");
            ensure!(matches!(extension, "png"|"jpg"|"jpeg"|"webp"|"txt"|"json"|"csv"),
                "作品から受け取った生成物がありません");
            let dialog = window.dialog().file().set_parent(&window).set_title("生成物を新しいファイルに保存")
                .set_file_name(format!("output.{extension}")).add_filter("作品の出力", &[extension]);
            if let Some(file) = tokio::task::spawn_blocking(move || dialog.blocking_save_file()).await? {
                let target = file.into_path()?;
                ensure!(target.extension().is_some_and(|ext| ext.eq_ignore_ascii_case(extension)), "保存形式が一致しません");
                let parent = target.parent().context("保存先を確認できません")?;
                resources::require_safe_path(parent, &catalog.directory, false)?;
                resources::relative_key(&target, parent)?;
                let file = OpenOptions::new().write(true).create_new(true).open(&target)?;
                let result = session.broker.send(json!({"op":"save-output", "window":session.broker.transfer(&file)?}), 15).await;
                drop(file);
                if result.is_err() { let _ = fs::remove_file(target); }
                result
            } else { Ok(Value::Null) }
        }
        "materials" | "revoke" | "retention" => {
            session.broker.send(json!({"op":"mount"}), 6).await?;
            let mut materials = session.materials.clone();
            if operation == "materials" {
                let dialog = window.dialog().file().set_parent(&window).set_title("作品に公開する素材だけを選択")
                    .set_directory(session.entry.parent().context("作品の場所を確認できません")?);
                let Some(list) = tokio::task::spawn_blocking(move || dialog.blocking_pick_files()).await? else {
                    return Ok(Value::Null);
                };
                materials.extend(list.into_iter().map(|file| file.into_path()).collect::<Result<Vec<_>, _>>()?);
                materials.sort();
                materials.dedup();
            } else if operation == "revoke" {
                materials.clear();
            }
            let reference = session.reference.clone();
            let (_, files) = open_set(&reference, &materials, &catalog.directory)?;
            let root = common_root(&reference.0, &files)?;
            let names = files.iter().skip(1).map(|(path, _)| {
                path.strip_prefix(&root).unwrap_or(path).to_string_lossy().into_owned()
            }).collect::<Vec<_>>();
            let bytes = files.iter().skip(1).map(|(_, file)| file.metadata().map(|metadata| metadata.len()))
                .collect::<std::io::Result<Vec<_>>>()?.iter().sum::<u64>();
            let keep = if operation == "retention" { options["keep"].as_bool().unwrap_or(false) } else { session.keep };
            let remember = if operation == "revoke" { false } else { options["remember"].as_bool().unwrap_or(false) };
            let pages = names.len().div_ceil(16).max(1);
            for page in 0..pages {
                let start = page * 16;
                let end = names.len().min(start + 16);
                let accepted = confirm(&window, "作品の公開範囲を確認", format!(
                    "ルート {}\n{}点、{} バイト（{}/{}）\n{}\n\n作品の JavaScript が選んだ全ファイルを読めます。再読み込みすると一時データが消えます。",
                    root.display(), names.len(), bytes, page + 1, pages, names[start..end].join("\n")
                )).await?;
                if !accepted { return Ok(Value::Null); }
            }
            drop(files);
            let old = state.take().unwrap();
            old.broker.finish().await;
            let replacement = start(&catalog, id, reference, window.label(), Some(materials), Some(keep), remember, false).await?;
            let reply = json!({ "session": replacement.token, "keep": replacement.keep });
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
