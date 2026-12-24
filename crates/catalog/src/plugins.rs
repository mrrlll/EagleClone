//! Plugins: what is installed, which are on, and the file formats they add.
//!
//! A plugin is a folder with a `plugin.json` manifest. They come from three
//! places, first match by id wins:
//! - folders being developed, linked from the developer options (not copied);
//! - plugins the user installed from a folder or a zip (copied into the
//!   app's plugin folder);
//! - built-in plugins shipped with the app.
//!
//! Which are on or pinned is kept in `state.json` in the user's plugin
//! folder, for the whole app. Formats of plugins that are off stay in each
//! library but out of every search (see `hidden_formats` in `search::scoped`).
use crate::{Catalog, MediaKind};
use anyhow::{bail, ensure, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io::Read,
    path::{Component, Path, PathBuf},
};

pub const MANIFEST: &str = "plugin.json";
const STATE: &str = "state.json";

/// What a plugin may ask the app to do through `plugin_call`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, ts_rs::TS)]
pub enum PluginPermission {
    /// Read files, tags and folders of the library.
    #[serde(rename = "library.read")]
    LibraryRead,
    /// Change names, tags, ratings and notes, and add files.
    #[serde(rename = "library.write")]
    LibraryWrite,
    /// Connect to other sites from the plugin's pages.
    #[serde(rename = "network")]
    Network,
    /// Change the content of original files (a backup copy is kept) and
    /// write new files next to them.
    #[serde(rename = "files.write")]
    FilesWrite,
}

impl PluginPermission {
    /// Its name in `plugin.json`.
    pub fn name(self) -> &'static str {
        match self {
            PluginPermission::LibraryRead => "library.read",
            PluginPermission::LibraryWrite => "library.write",
            PluginPermission::Network => "network",
            PluginPermission::FilesWrite => "files.write",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub author: String,
    /// Path of an image inside the plugin folder.
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub permissions: Vec<PluginPermission>,
    /// A window the user opens from the plugin menu or a file's menu.
    #[serde(default)]
    pub window: Option<WindowEntry>,
    /// A page that runs hidden from start-up while the plugin is on.
    #[serde(default)]
    pub service: Option<ServiceEntry>,
    /// A panel in the inspector for the selected files.
    #[serde(default)]
    pub inspector: Option<InspectorEntry>,
    /// File formats the plugin adds.
    #[serde(default)]
    pub formats: Vec<FormatEntry>,
    /// Items under「プラグイン」in a file's right-click menu.
    #[serde(default)]
    pub context_menu: Vec<MenuEntry>,
    /// Built in to the app itself rather than run from pages (built-ins only).
    #[serde(default)]
    pub native: Option<String>,
    /// Whether a built-in plugin starts on. Installed plugins do, unless they
    /// run outside programs.
    #[serde(default)]
    pub enabled_by_default: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct WindowEntry {
    pub entry: String,
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
}
fn default_width() -> u32 {
    640
}
fn default_height() -> u32 {
    480
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ServiceEntry {
    pub entry: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct InspectorEntry {
    pub entry: String,
    #[serde(default = "default_panel_height")]
    pub height: u32,
    /// Extensions it is shown for; empty for every file.
    #[serde(default)]
    pub formats: Vec<String>,
    #[serde(default)]
    pub multi_select: bool,
}
fn default_panel_height() -> u32 {
    120
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct FormatEntry {
    pub extensions: Vec<String>,
    pub kind: MediaKind,
    #[serde(default)]
    pub thumbnail: Option<ThumbnailCommand>,
    /// A page that shows the file in the main view.
    #[serde(default)]
    pub viewer: Option<ServiceEntry>,
}

/// A program that writes a PNG thumbnail: `{input}` and `{output}` in the
/// arguments are replaced by the file and the PNG to write. The first
/// argument may be a path inside the plugin folder.
#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailCommand {
    pub command: Vec<String>,
    #[serde(default = "default_timeout")]
    pub timeout_ms: u32,
}
fn default_timeout() -> u32 {
    20_000
}

#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct MenuEntry {
    pub id: String,
    pub label: String,
    /// Extensions it is offered for; empty for every file.
    #[serde(default)]
    pub formats: Vec<String>,
    #[serde(default = "yes")]
    pub multi_select: bool,
    /// Runs in the service page (out of sight) instead of opening the
    /// window: for items that need no dialog, such as copying.
    #[serde(default)]
    pub background: bool,
}
fn yes() -> bool {
    true
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum PluginSource {
    Builtin,
    User,
    Dev,
}

#[derive(Clone, Debug, Serialize, ts_rs::TS)]
pub struct PluginInfo {
    pub manifest: PluginManifest,
    pub source: PluginSource,
    /// The plugin folder.
    pub dir: String,
    pub enabled: bool,
    pub pinned: bool,
    /// What an installed plugin asks for that the user has not agreed to
    /// (permission names, and `programs` for running outside programs). It
    /// stays off until the user turns it on, which agrees to all of them.
    pub unapproved: Vec<String>,
}

/// A line a plugin page logged (console output and uncaught errors), shown
/// in the developer options.
#[derive(Clone, Debug, Serialize, ts_rs::TS)]
pub struct PluginLog {
    pub time_ms: f64,
    /// "log", "info", "warn" or "error".
    pub level: String,
    /// Which page: "window", "service" or "panel".
    pub page: String,
    pub text: String,
}

/// A folder that looked like a plugin but could not be loaded.
#[derive(Clone, Debug, Serialize, ts_rs::TS)]
pub struct PluginProblem {
    pub dir: String,
    pub message: String,
}

#[derive(Clone, Debug, Serialize, ts_rs::TS)]
pub struct PluginList {
    pub plugins: Vec<PluginInfo>,
    pub problems: Vec<PluginProblem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Switches {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pinned: bool,
    /// What the user agreed to when turning an installed plugin on (see
    /// [`requested_grants`]). An update asking for more waits for them again.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    granted: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct State {
    #[serde(default)]
    plugins: BTreeMap<String, Switches>,
    /// Folders linked from the developer options.
    #[serde(default)]
    dev: Vec<PathBuf>,
}

/// How a file format added by an enabled plugin is handled.
#[derive(Clone, Debug, PartialEq)]
pub struct FormatHandler {
    pub plugin: String,
    pub dir: PathBuf,
    pub kind: MediaKind,
    pub thumbnail: Option<ThumbnailCommand>,
    pub viewer: Option<String>,
    pub native: bool,
}
impl PartialEq for ThumbnailCommand {
    fn eq(&self, other: &Self) -> bool {
        self.command == other.command && self.timeout_ms == other.timeout_ms
    }
}

/// The formats plugins add (by lower-case extension), and those of plugins
/// that are off, which the library keeps out of sight.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PluginFormats {
    pub handlers: HashMap<String, FormatHandler>,
    pub hidden: BTreeSet<String>,
}

pub struct PluginRegistry {
    builtin: PathBuf,
    user: PathBuf,
    state: State,
    plugins: Vec<PluginInfo>,
    problems: Vec<PluginProblem>,
}

/// Whether a plugin runs outside programs (its formats' thumbnails).
pub fn runs_programs(manifest: &PluginManifest) -> bool {
    manifest.formats.iter().any(|f| f.thumbnail.is_some())
}

/// What turning on an installed plugin agrees to: its permissions, and
/// `programs` when it runs outside programs.
pub fn requested_grants(manifest: &PluginManifest) -> Vec<String> {
    let mut grants: Vec<String> = manifest
        .permissions
        .iter()
        .map(|p| p.name().into())
        .collect();
    if runs_programs(manifest) {
        grants.push("programs".into());
    }
    grants.sort();
    grants.dedup();
    grants
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && id
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-' | '_'))
}

/// A path inside the plugin folder: relative, without `..`.
fn inside(dir: &Path, relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative);
    path.components()
        .all(|c| matches!(c, Component::Normal(_)))
        .then(|| dir.join(path))
}

fn check_page(dir: &Path, what: &str, entry: &str) -> Result<()> {
    let path = inside(dir, entry).with_context(|| {
        format!("{what} の entry はフォルダ内の相対パスにしてください: {entry}")
    })?;
    ensure!(path.is_file(), "{what} の entry が見つかりません: {entry}");
    Ok(())
}

/// Whether the app registers and draws files of this extension itself.
fn built_in(ext: &str) -> bool {
    crate::jobs::supported(Path::new(&format!("x.{ext}")))
}

fn check_extensions(what: &str, extensions: &[String]) -> Result<()> {
    for ext in extensions {
        ensure!(
            !ext.is_empty()
                && ext.len() <= 16
                && ext
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit()),
            "{what} の拡張子は小文字の英数字で書いてください（. は付けない）: {ext}"
        );
    }
    Ok(())
}

/// Reads and checks a plugin folder's manifest.
pub fn read_manifest(dir: &Path, source: PluginSource) -> Result<PluginManifest> {
    let text = std::fs::read_to_string(dir.join(MANIFEST))
        .with_context(|| format!("{MANIFEST} を読めません"))?;
    let value: serde_json::Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .with_context(|| format!("{MANIFEST} の書式が正しくありません"))?;
    // A misspelt key would otherwise be ignored without a word.
    const KEYS: &[&str] = &[
        "id",
        "name",
        "version",
        "description",
        "author",
        "icon",
        "permissions",
        "window",
        "service",
        "inspector",
        "formats",
        "contextMenu",
        "native",
        "enabledByDefault",
    ];
    if let Some(object) = value.as_object() {
        for key in object.keys() {
            ensure!(
                KEYS.contains(&key.as_str()),
                "{MANIFEST} に知らない項目があります: {key}"
            );
        }
    }
    let manifest: PluginManifest = serde_json::from_value(value)
        .with_context(|| format!("{MANIFEST} の書式が正しくありません"))?;
    ensure!(
        valid_id(&manifest.id),
        "id は小文字の英数字と . - _ で、64 文字までにしてください: {}",
        manifest.id
    );
    ensure!(!manifest.name.trim().is_empty(), "name がありません");
    ensure!(!manifest.version.trim().is_empty(), "version がありません");
    if manifest.native.is_some() {
        ensure!(
            source == PluginSource::Builtin,
            "native はビルトインのプラグインだけが使えます"
        );
    }
    if let Some(icon) = &manifest.icon {
        check_page(dir, "icon", icon)?;
    }
    if let Some(window) = &manifest.window {
        check_page(dir, "window", &window.entry)?;
    }
    if let Some(service) = &manifest.service {
        check_page(dir, "service", &service.entry)?;
    }
    if let Some(inspector) = &manifest.inspector {
        check_page(dir, "inspector", &inspector.entry)?;
        check_extensions("inspector", &inspector.formats)?;
    }
    for format in &manifest.formats {
        ensure!(
            !format.extensions.is_empty(),
            "formats の extensions が空です"
        );
        check_extensions("formats", &format.extensions)?;
        ensure!(format.kind != MediaKind::Html && !format.extensions.iter().any(|ext| crate::documents::HTML.contains(&ext.as_str())), "HTML と HTM は専用ビューアーの形式です");
        if manifest.native.is_none() {
            // A format the app reads itself can only be given a viewer: its
            // files stay registered (and drawn by the app) either way.
            for ext in &format.extensions {
                ensure!(
                    !built_in(ext) || (format.viewer.is_some() && format.thumbnail.is_none()),
                    "{ext} はアプリがもともと対応している形式です（viewer だけを付けられます）"
                );
            }
            ensure!(
                format.thumbnail.is_some() || format.viewer.is_some(),
                "formats には thumbnail か viewer が必要です"
            );
        }
        if let Some(thumbnail) = &format.thumbnail {
            ensure!(
                !thumbnail.command.is_empty(),
                "thumbnail の command が空です"
            );
            ensure!(
                thumbnail.command.iter().any(|a| a.contains("{output}")),
                "thumbnail の command に {{output}} がありません"
            );
        }
        if let Some(viewer) = &format.viewer {
            check_page(dir, "viewer", &viewer.entry)?;
        }
    }
    let mut ids = BTreeSet::new();
    for item in &manifest.context_menu {
        ensure!(
            ids.insert(&item.id),
            "contextMenu の id が重複しています: {}",
            item.id
        );
        ensure!(
            !item.label.trim().is_empty(),
            "contextMenu の label がありません"
        );
        check_extensions("contextMenu", &item.formats)?;
    }
    if !manifest.context_menu.is_empty() {
        ensure!(
            manifest.window.is_some() || manifest.service.is_some(),
            "contextMenu を使うには window か service が必要です"
        );
    }
    if manifest.context_menu.iter().any(|item| item.background) {
        ensure!(
            manifest.service.is_some(),
            "contextMenu の background を使うには service が必要です"
        );
    }
    Ok(manifest)
}

/// The folder in an unpacked zip that holds the manifest: the root, or its
/// only folder.
fn manifest_root(dir: &Path) -> Result<PathBuf> {
    if dir.join(MANIFEST).is_file() {
        return Ok(dir.to_path_buf());
    }
    let entries: Vec<_> = std::fs::read_dir(dir)?.flatten().collect();
    if let [only] = entries.as_slice() {
        if only.path().join(MANIFEST).is_file() {
            return Ok(only.path());
        }
    }
    bail!("{MANIFEST} が見つかりません")
}

fn copy_dir(from: &Path, to: &Path) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in walkdir::WalkDir::new(from).follow_links(false).min_depth(1) {
        let entry = entry?;
        let target = to.join(entry.path().strip_prefix(from)?);
        if entry.file_type().is_dir() {
            std::fs::create_dir_all(&target)?;
        } else if entry.file_type().is_file() {
            std::fs::copy(entry.path(), &target)?;
        }
        // Links are left out: a plugin is only what is in its folder.
    }
    Ok(())
}

/// Unpacks a zip into `to`, refusing names that would land outside it.
fn unzip(file: &Path, to: &Path) -> Result<()> {
    let mut archive =
        zip::ZipArchive::new(std::fs::File::open(file)?).context("zip を開けません")?;
    let mut total = 0u64;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        let name = entry.enclosed_name().with_context(|| {
            format!(
                "zip の中に不正なパスがあります: {}",
                entry.name().unwrap_or_default()
            )
        })?;
        let target = to.join(name);
        if entry.is_dir() {
            std::fs::create_dir_all(&target)?;
            continue;
        }
        total += entry.size();
        ensure!(
            total <= 512 * 1024 * 1024,
            "展開後のサイズが大きすぎます（512MB まで）"
        );
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut out = std::fs::File::create(&target)?;
        let mut limited = (&mut entry).take(512 * 1024 * 1024);
        std::io::copy(&mut limited, &mut out)?;
    }
    Ok(())
}

impl PluginRegistry {
    /// `builtin`: the plugins shipped with the app; `user`: where installed
    /// plugins and `state.json` live.
    pub fn load(builtin: &Path, user: &Path) -> Result<Self> {
        std::fs::create_dir_all(user)?;
        let state = match std::fs::read_to_string(user.join(STATE)) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
            Err(_) => State::default(),
        };
        let mut registry = Self {
            builtin: builtin.to_path_buf(),
            user: user.to_path_buf(),
            state,
            plugins: vec![],
            problems: vec![],
        };
        registry.reload();
        Ok(registry)
    }

    /// Reads every plugin folder again (after installing, or edits while developing).
    pub fn reload(&mut self) {
        self.plugins.clear();
        self.problems.clear();
        let mut folders: Vec<(PathBuf, PluginSource)> = self
            .state
            .dev
            .iter()
            .map(|dir| (dir.clone(), PluginSource::Dev))
            .collect();
        for (root, source) in [
            (&self.user, PluginSource::User),
            (&self.builtin, PluginSource::Builtin),
        ] {
            let mut dirs: Vec<PathBuf> = std::fs::read_dir(root)
                .map(|entries| {
                    entries
                        .flatten()
                        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                        .map(|e| e.path())
                        .filter(|p| {
                            !p.file_name()
                                .is_some_and(|n| n.to_string_lossy().starts_with('.'))
                        })
                        .collect()
                })
                .unwrap_or_default();
            dirs.sort();
            folders.extend(dirs.into_iter().map(|dir| (dir, source)));
        }
        for (dir, source) in folders {
            match read_manifest(&dir, source) {
                Ok(manifest) => {
                    if let Some(first) = self.plugins.iter().find(|p| p.manifest.id == manifest.id)
                    {
                        self.problems.push(PluginProblem {
                            dir: dir.to_string_lossy().into(),
                            message: format!(
                                "同じ id（{}）のプラグインが {} にあるため読み込みません",
                                manifest.id, first.dir
                            ),
                        });
                        continue;
                    }
                    let switches = self
                        .state
                        .plugins
                        .get(&manifest.id)
                        .cloned()
                        .unwrap_or_default();
                    // An installed plugin asking for anything waits for the user
                    // to agree to it; built-ins come with the app, and folders
                    // being developed are the user's own.
                    let unapproved: Vec<String> = match source {
                        PluginSource::User => requested_grants(&manifest)
                            .into_iter()
                            .filter(|g| !switches.granted.contains(g))
                            .collect(),
                        _ => Vec::new(),
                    };
                    let enabled = unapproved.is_empty()
                        && switches.enabled.unwrap_or(match source {
                            PluginSource::Builtin => manifest.enabled_by_default.unwrap_or(true),
                            _ => true,
                        });
                    self.plugins.push(PluginInfo {
                        manifest,
                        source,
                        dir: dir.to_string_lossy().into(),
                        enabled,
                        pinned: switches.pinned,
                        unapproved,
                    });
                }
                Err(error) => self.problems.push(PluginProblem {
                    dir: dir.to_string_lossy().into(),
                    message: format!("{error:#}"),
                }),
            }
        }
    }

    pub fn list(&self) -> PluginList {
        PluginList {
            plugins: self.plugins.clone(),
            problems: self.problems.clone(),
        }
    }

    pub fn get(&self, id: &str) -> Option<&PluginInfo> {
        self.plugins.iter().find(|p| p.manifest.id == id)
    }

    /// Whether the plugin's switch was ever set (a choice to keep).
    pub fn has_choice(&self, id: &str) -> bool {
        self.state
            .plugins
            .get(id)
            .is_some_and(|s| s.enabled.is_some())
    }

    fn save(&self) -> Result<()> {
        let path = self.user.join(STATE);
        let temp = self.user.join(".state.json.tmp");
        std::fs::write(&temp, serde_json::to_vec_pretty(&self.state)?)?;
        std::fs::rename(&temp, &path)?;
        Ok(())
    }

    fn switches(&mut self, id: &str) -> Result<&mut Switches> {
        ensure!(self.get(id).is_some(), "プラグインが見つかりません: {id}");
        Ok(self.state.plugins.entry(id.into()).or_default())
    }

    /// Turning an installed plugin on agrees to what it asks for.
    pub fn set_enabled(&mut self, id: &str, enabled: bool) -> Result<()> {
        let grants = self
            .get(id)
            .filter(|p| enabled && p.source == PluginSource::User)
            .map(|p| requested_grants(&p.manifest));
        let switches = self.switches(id)?;
        switches.enabled = Some(enabled);
        if let Some(grants) = grants {
            switches.granted = grants;
        }
        self.save()?;
        if let Some(plugin) = self.plugins.iter_mut().find(|p| p.manifest.id == id) {
            plugin.enabled = enabled;
            if enabled {
                plugin.unapproved.clear();
            }
        }
        Ok(())
    }

    pub fn set_pinned(&mut self, id: &str, pinned: bool) -> Result<()> {
        self.switches(id)?.pinned = pinned;
        self.save()?;
        if let Some(plugin) = self.plugins.iter_mut().find(|p| p.manifest.id == id) {
            plugin.pinned = pinned;
        }
        Ok(())
    }

    /// Installs (or updates) a plugin from a folder or a zip, copying it into
    /// the user's plugin folder. Returns its id.
    pub fn install(&mut self, from: &Path) -> Result<String> {
        let staging = self.user.join(format!(".install-{}", uuid::Uuid::new_v4()));
        let result = (|| {
            if from.is_dir() {
                ensure!(
                    !from.starts_with(&self.user) && !from.starts_with(&self.builtin),
                    "入っているプラグインのフォルダはそのまま追加できません"
                );
                copy_dir(from, &staging)?;
            } else {
                unzip(from, &staging)?;
            }
            let root = manifest_root(&staging)?;
            let manifest = read_manifest(&root, PluginSource::User)?;
            if let Some(existing) = self.get(&manifest.id) {
                ensure!(
                    existing.source == PluginSource::User,
                    "同じ id（{}）のプラグインがすでにあります（{}）",
                    manifest.id,
                    match existing.source {
                        PluginSource::Builtin => "ビルトイン",
                        _ => "開発中",
                    }
                );
            }
            let target = self.user.join(&manifest.id);
            if target.exists() {
                std::fs::remove_dir_all(&target)?;
            }
            std::fs::rename(&root, &target)?;
            Ok(manifest.id)
        })();
        let _ = std::fs::remove_dir_all(&staging);
        let id = result?;
        self.reload();
        Ok(id)
    }

    /// Removes an installed plugin (to the OS trash) or unlinks one being
    /// developed. Built-in plugins can only be turned off.
    pub fn remove(&mut self, id: &str) -> Result<()> {
        let plugin = self
            .get(id)
            .cloned()
            .with_context(|| format!("プラグインが見つかりません: {id}"))?;
        match plugin.source {
            PluginSource::Builtin => {
                bail!("ビルトインのプラグインは削除できません。オフにしてください")
            }
            PluginSource::User => {
                let dir = PathBuf::from(&plugin.dir);
                ensure!(
                    dir.parent() == Some(self.user.as_path()),
                    "プラグインのフォルダが想定外の場所にあります"
                );
                trash::delete(&dir).or_else(|_| std::fs::remove_dir_all(&dir))?;
            }
            PluginSource::Dev => {
                let dir = PathBuf::from(&plugin.dir);
                self.state.dev.retain(|d| d != &dir);
            }
        }
        self.state.plugins.remove(id);
        self.save()?;
        self.reload();
        Ok(())
    }

    /// Links a folder being developed, without copying it. Returns its id.
    pub fn add_dev(&mut self, dir: &Path) -> Result<String> {
        let dir = dir.canonicalize().context("フォルダが見つかりません")?;
        let manifest = read_manifest(&dir, PluginSource::Dev)?;
        if let Some(existing) = self.get(&manifest.id) {
            ensure!(
                existing.source != PluginSource::Dev,
                "同じ id（{}）の開発中のプラグインがすでにあります（{}）",
                manifest.id,
                existing.dir
            );
        }
        if !self.state.dev.contains(&dir) {
            self.state.dev.push(dir);
        }
        self.save()?;
        self.reload();
        Ok(manifest.id)
    }

    /// The file a plugin page asks for, if it lies inside the plugin folder.
    pub fn resolve(&self, id: &str, relative: &str) -> Option<PathBuf> {
        let plugin = self.get(id)?;
        inside(Path::new(&plugin.dir), relative)
    }

    /// Formats added by enabled plugins, and those to keep out of sight.
    pub fn formats(&self) -> PluginFormats {
        let mut formats = PluginFormats::default();
        // Formats the app reads itself only get a viewer (chosen by the
        // screen from the manifests): they are neither handled nor hidden.
        let added =
            |ext: &String, plugin: &PluginInfo| plugin.manifest.native.is_some() || !built_in(ext);
        for plugin in self.plugins.iter().filter(|p| p.enabled) {
            for format in &plugin.manifest.formats {
                for ext in format.extensions.iter().filter(|e| added(e, plugin)) {
                    formats
                        .handlers
                        .entry(ext.clone())
                        .or_insert_with(|| FormatHandler {
                            plugin: plugin.manifest.id.clone(),
                            dir: PathBuf::from(&plugin.dir),
                            kind: format.kind.clone(),
                            thumbnail: format.thumbnail.clone(),
                            viewer: format.viewer.as_ref().map(|v| v.entry.clone()),
                            native: plugin.manifest.native.is_some(),
                        });
                }
            }
        }
        for plugin in self.plugins.iter().filter(|p| !p.enabled) {
            for format in &plugin.manifest.formats {
                for ext in format.extensions.iter().filter(|e| added(e, plugin)) {
                    if !formats.handlers.contains_key(ext) {
                        formats.hidden.insert(ext.clone());
                    }
                }
            }
        }
        formats
    }
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

impl Catalog {
    fn plugin_formats(&self) -> std::sync::RwLockReadGuard<'_, PluginFormats> {
        self.plugin_formats
            .read()
            .unwrap_or_else(|e| e.into_inner())
    }
    pub fn sheets_enabled(&self) -> bool {
        !self.plugin_formats().hidden.contains("csv")
    }
    /// Whether a file is registered: a format the app or an enabled plugin
    /// handles, and not one of a plugin that is off.
    pub fn supports(&self, path: &Path) -> bool {
        let formats = self.plugin_formats();
        let ext = extension(path);
        (crate::jobs::supported(path) || formats.handlers.contains_key(&ext))
            && !formats.hidden.contains(&ext)
    }
    /// The plugin handling a file's format, if any.
    pub fn format_handler(&self, path: &Path) -> Option<FormatHandler> {
        self.plugin_formats()
            .handlers
            .get(&extension(path))
            .cloned()
    }
    /// Takes the formats of the enabled plugins. Returns whether files of
    /// some format may now be registered that were skipped before, so the
    /// caller can rescan the sources.
    pub async fn apply_plugin_formats(&self, mut formats: PluginFormats) -> Result<bool> {
        formats.handlers.retain(|ext, handler| !crate::documents::HTML.contains(&ext.as_str()) && handler.kind != MediaKind::Html);
        formats.hidden.retain(|ext| !crate::documents::HTML.contains(&ext.as_str()));
        let before = self.plugin_formats().clone();
        let mut tx = self.db.begin().await?;
        sqlx::query("DELETE FROM hidden_formats")
            .execute(&mut *tx)
            .await?;
        for format in &formats.hidden {
            sqlx::query("INSERT INTO hidden_formats VALUES(?)")
                .bind(format)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        let newly = before.hidden.iter().any(|f| !formats.hidden.contains(f))
            || formats
                .handlers
                .keys()
                .any(|f| !before.handlers.contains_key(f));
        if formats.hidden.contains("csv") {
            self.sheet_sessions.clear();
        }
        crate::documents::set_plugin_kinds(
            formats
                .handlers
                .iter()
                .filter(|(_, h)| !h.native)
                .map(|(extension, h)| (extension.clone(), h.kind.clone()))
                .collect(),
        );
        *self
            .plugin_formats
            .write()
            .unwrap_or_else(|e| e.into_inner()) = formats;
        Ok(newly)
    }
}

/// A path as other programs expect it: Windows' `\\?\` long-path prefix
/// (which many tools cannot read) removed where the path does not need it.
pub fn plain_path(path: &Path) -> std::ffi::OsString {
    let text = path.to_string_lossy();
    if cfg!(windows) && text.len() < 260 {
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{rest}").into();
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            return rest.into();
        }
    }
    path.as_os_str().to_owned()
}

/// How many thumbnail programs run at once (they are separate processes,
/// so a large scan does not start one per file).
static RUNNING: (std::sync::Mutex<usize>, std::sync::Condvar) =
    (std::sync::Mutex::new(0), std::sync::Condvar::new());
struct Slot;
impl Slot {
    fn take() -> Self {
        let limit = std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).clamp(1, 4));
        let mut running = RUNNING.0.lock().unwrap_or_else(|e| e.into_inner());
        while *running >= limit {
            running = RUNNING.1.wait(running).unwrap_or_else(|e| e.into_inner());
        }
        *running += 1;
        Slot
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        *RUNNING.0.lock().unwrap_or_else(|e| e.into_inner()) -= 1;
        RUNNING.1.notify_one();
    }
}

/// Runs a format plugin's thumbnail program on `source`, which writes a PNG
/// to `target`. Returns the PNG's size. The program runs in the plugin folder
/// without a console window, and is stopped after the manifest's time limit
/// or when the job is cancelled.
pub fn run_thumbnail(
    handler: &FormatHandler,
    source: &Path,
    target: &Path,
    cancelled: Option<&std::sync::atomic::AtomicBool>,
) -> Result<(u32, u32)> {
    let thumbnail = handler
        .thumbnail
        .as_ref()
        .with_context(|| format!("{} プラグインはサムネイルを作りません", handler.plugin))?;
    let (input, output) = (plain_path(source), plain_path(target));
    let fill = |arg: &str| {
        arg.replace("{input}", &input.to_string_lossy())
            .replace("{output}", &output.to_string_lossy())
    };
    let _slot = Slot::take();
    // The program: a file in the plugin folder, or a command on the PATH.
    let program = &thumbnail.command[0];
    let program = inside(&handler.dir, program)
        .filter(|p| p.is_file())
        .map(|p| p.into_os_string())
        .unwrap_or_else(|| program.into());
    let mut command = std::process::Command::new(program);
    command
        .args(thumbnail.command[1..].iter().map(|a| fill(a)))
        .current_dir(&handler.dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let _ = std::fs::remove_file(target);
    let mut child = command.spawn().with_context(|| {
        format!(
            "{} プラグインのサムネイル作成を起動できません",
            handler.plugin
        )
    })?;
    // Read what it writes to stderr as it goes: a full pipe would stall it.
    let stderr = child.stderr.take().map(|mut stderr| {
        std::thread::spawn(move || {
            let mut kept = Vec::new();
            let mut buffer = [0u8; 4096];
            while let Ok(n @ 1..) = stderr.read(&mut buffer) {
                if kept.len() < 2000 {
                    kept.extend_from_slice(&buffer[..n.min(2000 - kept.len())]);
                }
            }
            String::from_utf8_lossy(&kept).into_owned()
        })
    });
    let started = std::time::Instant::now();
    let limit = std::time::Duration::from_millis(thumbnail.timeout_ms.into());
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if cancelled.is_some_and(|c| c.load(std::sync::atomic::Ordering::Relaxed)) {
            let _ = child.kill();
            let _ = child.wait();
            bail!("取り消されました");
        }
        if started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            bail!(
                "{} プラグインのサムネイル作成が時間内に終わりませんでした",
                handler.plugin
            );
        }
        std::thread::sleep(std::time::Duration::from_millis(25));
    };
    let message = stderr.and_then(|t| t.join().ok()).unwrap_or_default();
    if !status.success() {
        bail!(
            "{} プラグインのサムネイル作成に失敗しました（{status}）{}",
            handler.plugin,
            message.trim()
        );
    }
    let size = image::image_dimensions(target)
        .with_context(|| format!("{} プラグインが PNG を書き出しませんでした", handler.plugin))?;
    Ok(size)
}

/// A starting point for a new plugin: `plugin.json` and a page per kind
/// ("window", "service", "inspector") that use the plugin API.
pub fn write_template(dir: &Path, id: &str, name: &str, kinds: &[String]) -> Result<()> {
    ensure!(
        valid_id(id),
        "id は小文字の英数字と . - _ で、64 文字までにしてください: {id}"
    );
    ensure!(!name.trim().is_empty(), "名前を入力してください");
    ensure!(!kinds.is_empty(), "種類を選んでください");
    ensure!(!dir.exists(), "フォルダがすでにあります: {}", dir.display());
    std::fs::create_dir_all(dir)?;
    let mut manifest = serde_json::json!({
        "id": id,
        "name": name.trim(),
        "version": "0.1.0",
        "description": "",
        "author": "",
        "permissions": ["library.read", "library.write"],
    });
    let page = |title: &str, body: &str| {
        format!(
            "<!doctype html>\n<html lang=\"ja\">\n<head>\n  <meta charset=\"utf-8\">\n  <title>{title}</title>\n  \
             <script src=\"/_api/eagleclone.js\"></script>\n  <style>\n    body {{ margin: 12px; }}\n  </style>\n</head>\n<body>\n{body}\n</body>\n</html>\n"
        )
    };
    for kind in kinds {
        match kind.as_str() {
            "window" => {
                manifest["window"] =
                    serde_json::json!({ "entry": "index.html", "width": 640, "height": 480 });
                manifest["contextMenu"] =
                    serde_json::json!([{ "id": "run", "label": name.trim() }]);
                std::fs::write(
                    dir.join("index.html"),
                    page(
                        name,
                        "  <h1>選択したファイル</h1>\n  <ul id=\"items\"></ul>\n  <script>\n    async function show() {\n      const items = await eagleclone.items.selected();\n      document.getElementById(\"items\").replaceChildren(\n        ...items.map((item) => Object.assign(document.createElement(\"li\"), { textContent: item.name })),\n      );\n    }\n    eagleclone.events.on(\"run\", show);\n    eagleclone.events.on(\"selectionChanged\", show);\n  </script>",
                    ),
                )?;
            }
            "service" => {
                manifest["service"] = serde_json::json!({ "entry": "service.html" });
                std::fs::write(
                    dir.join("service.html"),
                    page(
                        name,
                        "  <script>\n    // Runs hidden from start-up while the plugin is on.\n    eagleclone.events.on(\"selectionChanged\", async () => {\n      const { selection } = await eagleclone.context();\n      console.log(\"selected\", selection.length);\n    });\n  </script>",
                    ),
                )?;
            }
            "inspector" => {
                manifest["inspector"] =
                    serde_json::json!({ "entry": "inspector.html", "height": 120 });
                std::fs::write(
                    dir.join("inspector.html"),
                    page(
                        name,
                        "  <div id=\"info\"></div>\n  <script>\n    async function show() {\n      const [item] = await eagleclone.items.selected();\n      document.getElementById(\"info\").textContent = item ? `${item.width} × ${item.height}` : \"\";\n    }\n    show();\n    eagleclone.events.on(\"selectionChanged\", show);\n  </script>",
                    ),
                )?;
            }
            other => bail!("知らない種類です: {other}"),
        }
    }
    std::fs::write(
        dir.join(MANIFEST),
        serde_json::to_string_pretty(&manifest)? + "\n",
    )?;
    read_manifest(dir, PluginSource::Dev)?;
    Ok(())
}
