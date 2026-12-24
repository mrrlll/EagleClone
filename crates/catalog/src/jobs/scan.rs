use super::{JobKind, JobManager, JobRequest, JobState};
use crate::recovery::{RecoveryReport, ReferenceScope};
use anyhow::{ensure, Result};
use sqlx::Row;
use std::{
    collections::{HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

impl JobManager {
    pub async fn prioritize(&self, ids: Vec<String>) -> Result<()> {
        ensure!(ids.len() <= 256, "一度に優先できる画像は256件までです");
        self.catalog.touch_cache(&ids).await?;
        if ids.is_empty() {
            self.catalog.render_queue.visible([]);
            self.priority
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
            return Ok(());
        }
        let mut query = sqlx::QueryBuilder::new(
            "SELECT id,path,thumbnail FROM assets WHERE missing=0 AND id IN (",
        );
        let mut values = query.separated(",");
        for id in &ids {
            values.push_bind(id);
        }
        values.push_unseparated(")");
        let rows = query.build().fetch_all(&self.catalog.db).await?;
        let mut by_id: std::collections::HashMap<String, (String, Option<String>)> = rows
            .into_iter()
            .map(|row| (row.get("id"), (row.get("path"), row.get("thumbnail"))))
            .collect();
        let mut paths = vec![];
        let mut visible = vec![];
        for id in &ids {
            if let Some((path, thumbnail)) = by_id.remove(id) {
                if !crate::documents::needs_thumbnail(Path::new(&path)) {
                    continue;
                }
                visible.push(PathBuf::from(&path));
                if thumbnail.is_none_or(|p| !Path::new(&p).exists()) {
                    paths.push(PathBuf::from(path));
                }
            }
        }
        self.catalog.render_queue.visible(visible);
        if paths.is_empty() {
            self.priority
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clear();
            return Ok(());
        }
        let active = self.list().iter().any(|j| {
            matches!(
                j.state,
                JobState::Scanning | JobState::Indexing | JobState::Rendering
            )
        });
        {
            let mut queue = self.priority.lock().unwrap_or_else(|e| e.into_inner());
            *queue = paths.into();
        }
        if !active
            && !self
                .list()
                .iter()
                .any(|j| j.kind == JobKind::Refresh && !j.state.terminal())
        {
            self.submit(JobRequest::Refresh { ids })?;
        }
        Ok(())
    }
    pub(super) async fn scan_job(
        &self,
        id: &str,
        request: &JobRequest,
        cancel: &Arc<AtomicBool>,
    ) -> Result<()> {
        let full_request = JobRequest::Rescan;
        let request = if matches!(request,JobRequest::Changes{paths} if paths.is_empty()) {
            &full_request
        } else {
            request
        };
        let urgent = match request {
            JobRequest::Refresh { ids } => ids.len() <= 256,
            JobRequest::Changes { paths } => {
                paths.len() <= 256 && paths.iter().all(|path| !Path::new(path).is_dir())
            }
            _ => false,
        };
        let discovery = if urgent {
            &self.changes_discovery
        } else {
            &self.discovery
        };
        let discovery_permit = loop {
            if cancel.load(Ordering::Relaxed) {
                return Ok(());
            }
            tokio::select! {
                permit = discovery.acquire() => break permit?,
                _ = tokio::time::sleep(std::time::Duration::from_millis(25)) => {}
            }
        };
        self.edit(id, |j| j.state = JobState::Checking);
        let registering = request.kind() == JobKind::Register;
        let mut scope = match request {
            JobRequest::Rescan => None,
            JobRequest::Register { paths }
            | JobRequest::RegisterToCollection { paths, .. }
            | JobRequest::Changes { paths } => {
                Some(ReferenceScope::new(paths.iter().map(PathBuf::from)))
            }
            JobRequest::Refresh { ids } => {
                let mut paths = vec![];
                for asset_id in ids {
                    if let Some(path) =
                        sqlx::query_scalar::<_, String>("SELECT path FROM assets WHERE id=?")
                            .bind(asset_id)
                            .fetch_optional(&self.catalog.db)
                            .await?
                    {
                        let path = PathBuf::from(path);
                        if crate::documents::needs_thumbnail(&path) {
                            paths.push(path);
                        }
                    }
                }
                if paths.is_empty() && !ids.is_empty() {
                    return Ok(());
                }
                Some(ReferenceScope::new(paths))
            }
            JobRequest::Duplicates => unreachable!(),
        };
        let source_recovery = if registering {
            RecoveryReport::default()
        } else {
            self.catalog.recover_sources_scoped(scope.as_ref()).await?
        };
        self.recovery_failures(id, &source_recovery);
        if matches!(request, JobRequest::Changes { .. }) {
            let mut hints = scope.take().unwrap_or_default().hints;
            hints.extend(source_recovery.previous.iter().cloned());
            hints.extend(source_recovery.paths.iter().cloned());
            scope = Some(ReferenceScope::new(hints));
        } else if matches!(request, JobRequest::Refresh { .. }) && !source_recovery.paths.is_empty()
        {
            if let Err(error) = self.submit(JobRequest::Rescan) {
                self.failure(id, String::new(), error.to_string());
            }
        }
        let (mut roots, pending_serial_relinks) = if matches!(
            request,
            JobRequest::Rescan | JobRequest::Changes { .. } | JobRequest::Refresh { .. }
        ) {
            let recovered = self
                .catalog
                .recover_files_scoped(
                    cancel,
                    scope.as_ref(),
                    Some(&|done, total| {
                        self.edit(id, |job| {
                            job.done = done;
                            job.total = total;
                        });
                    }),
                )
                .await?;
            self.recovery_failures(id, &recovered);
            if let Some(scope) = &mut scope {
                let mut hints = scope.hints.clone();
                hints.extend(recovered.paths.iter().cloned());
                *scope = ReferenceScope::new(hints);
            }
            (
                recovered.paths,
                recovered
                    .pending_serial_relinks
                    .into_iter()
                    .collect::<HashSet<_>>(),
            )
        } else {
            (vec![], HashSet::new())
        };
        if matches!(request, JobRequest::Changes { .. }) {
            roots.extend(source_recovery.paths);
        }
        let active_roots = if matches!(request, JobRequest::Changes { .. }) {
            self.catalog.active_source_paths().await?
        } else {
            vec![]
        };
        // Files registered one by one (not as part of a folder) wait in
        // 「インポート」 when they are new to the library.
        let started = crate::inbox::now_ms();
        let mut loose = HashSet::new();
        match request {
            JobRequest::Register { paths }
            | JobRequest::RegisterToCollection { paths, .. }
            | JobRequest::Changes { paths } => {
                for raw in paths {
                    if cancel.load(Ordering::Relaxed) {
                        return Ok(());
                    }
                    match PathBuf::from(raw).canonicalize() {
                        Ok(path) => {
                            let path = if path.is_dir() && registering {
                                match self.catalog.register_source(Path::new(raw)).await {
                                    Ok(path) => path,
                                    Err(error) => {
                                        self.failure(id, raw.clone(), format!("{error:#}"));
                                        continue;
                                    }
                                }
                            } else {
                                path
                            };
                            if matches!(request, JobRequest::Changes { .. })
                                && !active_roots.iter().any(|root| path.starts_with(root))
                            {
                                let key = path.to_string_lossy();
                                let known: bool = if path.is_file() {
                                    sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM assets WHERE path=?) OR EXISTS(SELECT 1 FROM external_locations WHERE old_path=? AND retired=0)")
                                        .bind(key.as_ref()).bind(key.as_ref()).fetch_one(&self.catalog.db).await?
                                } else {
                                    false
                                };
                                if !known {
                                    continue;
                                }
                            }
                            if registering && path.is_file() {
                                loose.insert(path.clone());
                            }
                            roots.push(path);
                        }
                        Err(error) => {
                            if registering {
                                self.failure(id, raw.clone(), error.to_string());
                            }
                        }
                    }
                }
            }
            JobRequest::Rescan => {
                let registered_roots = self.catalog.active_source_paths().await?;
                roots.extend(registered_roots.iter().cloned());
                let mut known: HashSet<_> = roots.iter().cloned().collect();
                let files: Vec<String> = sqlx::query_scalar("SELECT path FROM assets UNION SELECT old_path FROM external_locations WHERE retired=0")
                    .fetch_all(&self.catalog.db)
                    .await?;
                for file in files {
                    let path = PathBuf::from(file);
                    if !registered_roots.iter().any(|root| path.starts_with(root))
                        && !path.is_dir()
                        && known.insert(path.clone())
                    {
                        roots.push(path);
                    }
                }
            }
            JobRequest::Refresh { ids } => {
                for asset_id in ids {
                    if let Some(path) =
                        sqlx::query_scalar::<_, String>("SELECT path FROM assets WHERE id=?")
                            .bind(asset_id)
                            .fetch_optional(&self.catalog.db)
                            .await?
                    {
                        let path = PathBuf::from(path);
                        if crate::documents::needs_thumbnail(&path) && !path.is_dir() {
                            roots.push(path);
                        }
                    }
                }
            }
            JobRequest::Duplicates => unreachable!(),
        }
        self.edit(id, |job| {
            job.state = JobState::Scanning;
            job.done = 0;
            job.total = 0;
        });
        let directory = self.catalog.directory.clone();
        let scan_cancel = cancel.clone();
        let catalog = self.catalog.clone();
        let (files, errors) = tokio::task::spawn_blocking(move || {
            let mut files = HashSet::new();
            let mut errors = vec![];
            for root in roots {
                if scan_cancel.load(Ordering::Relaxed) {
                    break;
                }
                if root.is_file() {
                    files.insert(root);
                    continue;
                }
                if !root.exists() {
                    continue;
                }
                for entry in walkdir::WalkDir::new(root)
                    .follow_links(false)
                    .into_iter()
                    .filter_entry(|e| {
                        !e.path().starts_with(&directory)
                            && !crate::storage::is_recycle_path(e.path())
                            && !crate::storage::is_paste_staging(e.path())
                    })
                {
                    if scan_cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    match entry {
                        Ok(e) => {
                            if e.file_type().is_file() {
                                files.insert(e.into_path());
                            }
                        }
                        Err(e) => errors.push((
                            e.path()
                                .map(|p| p.to_string_lossy().to_string())
                                .unwrap_or_default(),
                            e.to_string(),
                        )),
                    }
                }
            }
            let mut files: Vec<_> = files
                .into_iter()
                .filter(|p| {
                    !pending_serial_relinks.contains(p)
                        && !crate::storage::is_paste_staging(p)
                        && catalog.supports(p)
                })
                .collect();
            files.sort();
            (files, errors)
        })
        .await?;
        for (path, message) in errors {
            self.failure(id, path, message)
        }
        // Bound retained path lists across concurrent jobs. Discovery lanes are
        // released before indexing/rendering so new changes can proceed.
        ensure!(
            files.len() <= 200_000,
            "一度に処理できる画像は20万件までです。フォルダを分けて登録してください"
        );
        let budget = if urgent {
            &self.pending_changes
        } else {
            &self.pending_files
        };
        let _pending = loop {
            if cancel.load(Ordering::Relaxed) {
                return Ok(());
            }
            tokio::select! {
                permit = budget.acquire_many(files.len() as u32) => break permit?,
                _ = tokio::time::sleep(std::time::Duration::from_millis(25)) => {}
            }
        };
        drop(discovery_permit);
        let thumbnail_count = files.iter().filter(|path| crate::documents::needs_thumbnail(path)).count();
        self.edit(id, |j| {
            j.total = (files.len() + thumbnail_count).min(u32::MAX as usize) as u32;
            j.state = JobState::Indexing;
        });
        let mut scheduled = HashSet::new();
        let mut tasks = tokio::task::JoinSet::new();
        let collection_id = match request {
            JobRequest::RegisterToCollection { collection_id, .. } => Some(collection_id),
            _ => None,
        };
        let mut registered = Vec::new();
        // Visible images need not wait for the metadata pass over the whole library.
        for path in &files {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            match self.catalog.index(path.clone(), false).await {
                Err(error) => self.failure(id, path.to_string_lossy().into(), format!("{error:#}")),
                Ok(_) => {
                    if collection_id.is_some() {
                        registered.push(path);
                    }
                    if loose.contains(path) {
                        if let Err(error) = self.catalog.enter_inbox(path, started).await {
                            self.failure(id, path.to_string_lossy().into(), format!("{error:#}"));
                        }
                    }
                }
            }
            self.edit(id, |j| j.done += 1);
            while tasks.len() < 2 {
                let path = self
                    .priority
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .pop_front();
                let Some(path) = path else { break };
                if !scheduled.insert(path.clone()) {
                    continue;
                }
                let cat = self.catalog.clone();
                let cancelled = cancel.clone();
                tasks.spawn(async move {
                    let result = cat
                        .index_job(path.clone(), true, urgent, Some(cancelled))
                        .await;
                    (path, result)
                });
            }
            while let Some(result) = tasks.try_join_next() {
                self.rendered(id, result);
            }
        }
        if let Some(collection_id) = collection_id {
            let mut asset_ids = Vec::new();
            for chunk in registered.chunks(400) {
                let mut query = sqlx::QueryBuilder::new(
                    "SELECT id FROM assets WHERE missing=0 AND deleted_ms IS NULL AND purged=0 AND path IN (",
                );
                let mut list = query.separated(",");
                for path in chunk {
                    list.push_bind(path.to_string_lossy().into_owned());
                }
                query.push(")");
                asset_ids.extend(
                    query
                        .build_query_scalar::<String>()
                        .fetch_all(&self.catalog.db)
                        .await?,
                );
            }
            if !asset_ids.is_empty() {
                self.catalog
                    .assign_collection(collection_id.clone(), asset_ids, false)
                    .await?;
            }
        }
        self.edit(id, |j| j.state = JobState::Rendering);
        let mut pending: VecDeque<_> = files.into_iter().filter(|path| crate::documents::needs_thumbnail(path)).collect();
        loop {
            while tasks.len() < 2 && !cancel.load(Ordering::Relaxed) {
                let priority = self
                    .priority
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .pop_front();
                let Some(path) = priority.or_else(|| pending.pop_front()) else {
                    break;
                };
                if !scheduled.insert(path.clone()) {
                    continue;
                }
                let cat = self.catalog.clone();
                let cancelled = cancel.clone();
                tasks.spawn(async move {
                    let result = cat
                        .index_job(path.clone(), true, urgent, Some(cancelled))
                        .await;
                    (path, result)
                });
            }
            let Some(result) = tasks.join_next().await else {
                break;
            };
            self.rendered(id, result);
        }
        if !cancel.load(Ordering::Relaxed) {
            self.reconcile_missing(id, scope.as_ref(), cancel).await?;
        }
        Ok(())
    }
    fn rendered(
        &self,
        id: &str,
        result: std::result::Result<(PathBuf, Result<bool>), tokio::task::JoinError>,
    ) {
        match result {
            Ok((path, Err(error))) => {
                self.failure(id, path.to_string_lossy().into(), format!("{error:#}"))
            }
            Err(error) => self.failure(id, String::new(), error.to_string()),
            _ => {}
        }
        self.edit(id, |j| {
            j.done += 1;
            j.total = j.total.max(j.done);
        });
    }
    async fn reconcile_missing(
        &self,
        id: &str,
        scope: Option<&crate::recovery::ReferenceScope>,
        cancel: &AtomicBool,
    ) -> Result<()> {
        let report = self.catalog.reconcile_links(scope, cancel).await?;
        self.recovery_failures(id, &report);
        Ok(())
    }
    fn recovery_failures(&self, id: &str, report: &crate::recovery::RecoveryReport) {
        for (path, message) in &report.failures {
            self.failure(id, path.clone(), message.clone());
        }
        self.edit(id, |job| {
            job.failure_count = job.failure_count.saturating_add(
                report
                    .failure_count
                    .saturating_sub(report.failures.len() as u32),
            )
        });
    }
}
