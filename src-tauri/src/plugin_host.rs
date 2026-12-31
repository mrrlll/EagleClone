//! The app's side of plugins: where they live, and the commands the plugin
//! center uses to list, switch, install and remove them.
use crate::sync::lock;
use catalog::{
    error::AppError,
    jobs::{JobManager, JobRequest},
    plugins::{PluginList, PluginRegistry},
    SharedCatalog,
};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::State;

pub type SharedPlugins = Arc<Mutex<PluginRegistry>>;

/// Built-in plugins are compiled into the app and written out on start-up,
/// so a single exe carries them.
static BUILTIN: include_dir::Dir<'_> = include_dir::include_dir!("$CARGO_MANIFEST_DIR/../plugins");

fn unpack_builtin(target: &Path) -> anyhow::Result<()> {
    if target.exists() {
        std::fs::remove_dir_all(target)?;
    }
    std::fs::create_dir_all(target)?;
    BUILTIN.extract(target)?;
    Ok(())
}

/// Loads the plugins from `data` (the app's data folder) and hands the formats
/// of the enabled ones to the library.
pub fn load(data: &Path, cat: &SharedCatalog) -> anyhow::Result<SharedPlugins> {
    let builtin = data.join("builtin-plugins");
    unpack_builtin(&builtin)?;
    let mut registry = PluginRegistry::load(&builtin, &data.join("plugins"))?;
    // CSV・Excel used to be switched per library; keep that choice once.
    if !registry.has_choice("sheets") && registry.get("sheets").is_some() {
        registry.set_enabled("sheets", cat.sheets_enabled())?;
    }
    // At start-up nothing new is rescanned: sources are scanned as usual.
    tauri::async_runtime::block_on(cat.apply_plugin_formats(registry.formats()))?;
    Ok(Arc::new(Mutex::new(registry)))
}

pub(crate) fn registry(plugins: &SharedPlugins) -> std::sync::MutexGuard<'_, PluginRegistry> {
    lock(plugins)
}

/// After a change: the library takes the new formats, and files of a format
/// that just became available are picked up by a rescan.
async fn apply(
    app: &tauri::AppHandle,
    plugins: &SharedPlugins,
    cat: &SharedCatalog,
    jobs: &Arc<JobManager>,
) -> Result<PluginList, AppError> {
    let (formats, list) = {
        let registry = registry(plugins);
        (registry.formats(), registry.list())
    };
    if cat.apply_plugin_formats(formats).await? {
        jobs.submit(JobRequest::Rescan)?;
    }
    // Services of plugins turned on start; pages of those turned off close.
    crate::plugin_runtime::sync_pages(app);
    Ok(list)
}

#[tauri::command]
pub fn list_plugins(plugins: State<'_, SharedPlugins>) -> PluginList {
    registry(&plugins).list()
}

#[tauri::command]
pub async fn set_plugin_enabled(
    app: tauri::AppHandle,
    plugins: State<'_, SharedPlugins>,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
    enabled: bool,
) -> Result<PluginList, AppError> {
    registry(&plugins).set_enabled(&id, enabled)?;
    let result = match apply(&app, &plugins, &cat, &jobs).await {
        Ok(result) => result,
        Err(error) => {
            if id == "sheets" && !enabled && cat.sheets_enabled() {
                registry(&plugins).set_enabled(&id, true)?;
            }
            return Err(error);
        }
    };
    if id == "sheets" {
        crate::associations::apply("refresh", &cat).await?;
    }
    Ok(result)
}

#[tauri::command]
pub fn set_plugin_pinned(
    plugins: State<'_, SharedPlugins>,
    id: String,
    pinned: bool,
) -> Result<PluginList, AppError> {
    let mut registry = registry(&plugins);
    registry.set_pinned(&id, pinned)?;
    Ok(registry.list())
}

/// Installs from a folder or a zip (copied into the app's plugin folder).
#[tauri::command]
pub async fn install_plugin(
    app: tauri::AppHandle,
    plugins: State<'_, SharedPlugins>,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    path: String,
) -> Result<String, AppError> {
    let id = registry(&plugins).install(&PathBuf::from(path))?;
    apply(&app, &plugins, &cat, &jobs).await?;
    crate::plugin_runtime::reload_pages(&app, Some(&[id.clone()]));
    Ok(id)
}

#[tauri::command]
pub async fn remove_plugin(
    app: tauri::AppHandle,
    plugins: State<'_, SharedPlugins>,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    id: String,
) -> Result<PluginList, AppError> {
    // A removed plugin's data goes too; a development folder that is only
    // unlinked keeps it, to be linked again.
    let installed = registry(&plugins)
        .get(&id)
        .is_some_and(|p| p.source == catalog::plugins::PluginSource::User);
    registry(&plugins).remove(&id)?;
    let list = apply(&app, &plugins, &cat, &jobs).await?;
    if installed {
        crate::plugin_runtime::forget_plugin(&app, &id).await;
    }
    Ok(list)
}

/// Links a folder being developed, without copying it.
#[tauri::command]
pub async fn add_dev_plugin(
    app: tauri::AppHandle,
    plugins: State<'_, SharedPlugins>,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    path: String,
) -> Result<String, AppError> {
    let id = registry(&plugins).add_dev(&PathBuf::from(path))?;
    apply(&app, &plugins, &cat, &jobs).await?;
    crate::plugin_runtime::reload_pages(&app, Some(&[id.clone()]));
    Ok(id)
}

/// Reads every plugin folder again (after editing one being developed).
#[tauri::command]
pub async fn reload_plugins(
    app: tauri::AppHandle,
    plugins: State<'_, SharedPlugins>,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
) -> Result<PluginList, AppError> {
    registry(&plugins).reload();
    let list = apply(&app, &plugins, &cat, &jobs).await?;
    crate::plugin_runtime::reload_pages(&app, None);
    Ok(list)
}

/// Writes a new plugin into `<parent>/<id>` from a template (a window, a
/// service and/or an inspector panel) and links it for development.
#[tauri::command]
pub async fn create_plugin_template(
    app: tauri::AppHandle,
    plugins: State<'_, SharedPlugins>,
    cat: State<'_, SharedCatalog>,
    jobs: State<'_, Arc<JobManager>>,
    parent: String,
    id: String,
    name: String,
    kinds: Vec<String>,
) -> Result<String, AppError> {
    let dir = PathBuf::from(parent).join(&id);
    catalog::plugins::write_template(&dir, &id, &name, &kinds)?;
    registry(&plugins).add_dev(&dir)?;
    apply(&app, &plugins, &cat, &jobs).await?;
    Ok(dir.to_string_lossy().into())
}
