use crate::{
    jobs::{JobManager, JobRequest},
    storage,
};
use anyhow::Result;
use notify::{EventKind, RecursiveMode, Watcher};
use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, RwLock,
    },
    time::{Duration, Instant},
};

/// The owner stops the watcher by dropping this handle.
pub struct WatchHandle {
    stop: Arc<AtomicBool>,
    task: Option<tokio::task::JoinHandle<()>>,
}

#[derive(Default)]
struct Targets {
    exact: HashSet<PathBuf>,
    recursive: Vec<PathBuf>,
}
impl Targets {
    fn contains(&self, path: &std::path::Path) -> bool {
        self.exact.contains(path) || self.recursive.iter().any(|root| path.starts_with(root))
    }
}

#[derive(Default)]
struct Topology {
    revision: Option<i64>,
    roots: Vec<(PathBuf, bool)>,
    watches: std::collections::HashMap<PathBuf, bool>,
}
impl Topology {
    async fn update(&mut self, catalog: &crate::Catalog, targets: &RwLock<Targets>) -> Result<()> {
        let revision: i64 = sqlx::query_scalar("SELECT revision FROM watch_revision WHERE id=1")
            .fetch_one(&catalog.db)
            .await?;
        let roots = catalog.source_states().await?;
        if self.revision == Some(revision) && self.roots == roots {
            return Ok(());
        }
        // Read the revision first: a concurrent commit can only cause another
        // rebuild next tick, never label an older snapshot as a newer one.
        let files: Vec<String> = sqlx::query_scalar(
            "SELECT path FROM assets UNION SELECT old_path FROM external_locations WHERE retired=0",
        )
        .fetch_all(&catalog.db)
        .await?;
        let mut next = Targets::default();
        let mut watches = std::collections::HashMap::new();
        for (root, valid) in &roots {
            if *valid {
                next.recursive.push(root.clone());
                watches.insert(root.clone(), true);
            } else {
                next.exact.insert(root.clone());
            }
            if let Some(parent) = root.parent() {
                watches.entry(parent.to_path_buf()).or_insert(false);
            }
        }
        for path in files.into_iter().map(PathBuf::from) {
            if storage::is_recycle_path(&path)
                || path.starts_with(&catalog.directory)
                || next.recursive.iter().any(|root| path.starts_with(root))
            {
                continue;
            }
            if let Some(parent) = path.parent() {
                watches.entry(parent.to_path_buf()).or_insert(false);
            }
            next.exact.insert(path);
        }
        *targets.write().unwrap_or_else(|e| e.into_inner()) = next;
        self.roots = roots;
        self.revision = Some(revision);
        self.watches = watches;
        Ok(())
    }
}
impl WatchHandle {
    pub async fn shutdown(mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(task) = self.task.take() {
            let _ = task.await;
        }
    }
}
impl Drop for WatchHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
pub fn start(manager: Arc<JobManager>) -> Result<WatchHandle> {
    let stop = Arc::new(AtomicBool::new(false));
    let running = stop.clone();
    let targets = Arc::new(RwLock::new(Targets::default()));
    let allowed = targets.clone();
    let overflow = Arc::new(AtomicBool::new(false));
    let missed = overflow.clone();
    let ignored_directory = manager.catalog.directory.clone();
    let (send, mut receive) = tokio::sync::mpsc::channel::<notify::Result<notify::Event>>(1024);
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = &event {
            if matches!(event.kind, EventKind::Access(_)) {
                return;
            }
            // Content changes inside a directory have their own file events.
            // Keep directory create/remove/rename and overflow recovery, but do
            // not turn an ordinary directory timestamp into a subtree rescan.
            if matches!(event.kind,EventKind::Modify(kind) if !matches!(kind,notify::event::ModifyKind::Name(_)))
                && !event.need_rescan()
                && !event.paths.is_empty()
                && event.paths.iter().all(|path| path.is_dir())
            {
                return;
            }
            if !event.paths.is_empty()
                && event
                    .paths
                    .iter()
                    .all(|p| p.starts_with(&ignored_directory))
            {
                return;
            }
            let targets = allowed.read().unwrap_or_else(|e| e.into_inner());
            if !event.need_rescan() && !event.paths.iter().any(|p| targets.contains(p)) {
                return;
            }
        }
        if send.try_send(event).is_err() {
            missed.store(true, Ordering::Relaxed);
        }
    })?;
    manager.submit(JobRequest::Rescan)?;
    let task = tokio::spawn(async move {
        let mut watched = std::collections::HashMap::<PathBuf, (bool, Option<String>)>::new();
        let mut topology = Topology::default();
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        let mut last_backup = Instant::now();
        let mut last_cache = Instant::now();
        while !running.load(Ordering::Relaxed) {
            tick.tick().await;
            let result = async {
                let recovery = manager.catalog.recover_source_locations().await?;
                for (path, message) in recovery.failures {
                    manager.warning(format!("{path}: {message}"));
                }
                if !recovery.paths.is_empty() {
                    manager.submit(JobRequest::Rescan)?;
                }
                topology.update(&manager.catalog, &targets).await?;
                let watches = &topology.watches;
                let stale: Vec<_> = watched
                    .keys()
                    .filter(|p| !watches.contains_key(*p) || !p.is_dir())
                    .cloned()
                    .collect();
                for path in stale {
                    let _ = watcher.unwatch(&path);
                    watched.remove(&path);
                }
                let mut rewatch = false;
                for (path, recursive) in watches {
                    if !path.is_dir() {
                        continue;
                    }
                    let identity = storage::identity(&path);
                    if watched.get(path) != Some(&(*recursive, identity.clone())) {
                        if watched.remove(path).is_some() {
                            let _ = watcher.unwatch(path);
                        }
                        match watcher.watch(
                            path,
                            if *recursive {
                                RecursiveMode::Recursive
                            } else {
                                RecursiveMode::NonRecursive
                            },
                        ) {
                            Ok(()) => {
                                watched.insert(path.clone(), (*recursive, identity));
                                rewatch = true;
                            }
                            Err(error) => {
                                rewatch = true;
                                if path.exists() {
                                    manager.warning(format!(
                                        "監視を開始できません: {}: {error}",
                                        path.display()
                                    ));
                                }
                            }
                        }
                    }
                }
                let mut changed = HashSet::new();
                let missed = overflow.swap(false, Ordering::Relaxed);
                // Files may appear while a root/parent watch is being replaced.
                let mut rescan = rewatch || missed;
                while let Ok(event) = receive.try_recv() {
                    match event {
                        Ok(event) => {
                            rescan |= event.need_rescan();
                            for path in event.paths {
                                changed.insert(path.to_string_lossy().to_string());
                            }
                        }
                        Err(error) => {
                            manager.warning(format!("監視に失敗しました: {error}"));
                            rescan = true;
                        }
                    }
                }
                if rescan {
                    manager.submit(JobRequest::Rescan)?;
                } else if !changed.is_empty() {
                    manager.submit(JobRequest::Changes {
                        paths: changed.into_iter().collect(),
                    })?;
                }
                if last_backup.elapsed() >= Duration::from_secs(3600) {
                    storage::backup(&manager.catalog.db, &manager.catalog.directory, false).await?;
                    last_backup = Instant::now();
                }
                if last_cache.elapsed() >= Duration::from_secs(60) {
                    manager
                        .catalog
                        .maintain_cache(crate::cache::DEFAULT_LIMIT)
                        .await?;
                    last_cache = Instant::now();
                }
                Ok::<_, anyhow::Error>(())
            }
            .await;
            if let Err(error) = result {
                manager.warning(format!("ライブラリ監視: {error:#}"));
            }
        }
        drop(watcher);
    });
    Ok(WatchHandle {
        stop,
        task: Some(task),
    })
}
