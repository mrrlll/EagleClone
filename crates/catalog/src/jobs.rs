use crate::{
    duplicates::{DuplicateEvent, DuplicateGroup, DuplicatePage},
    recovery::{RecoveryReport, ReferenceScope},
    Catalog,
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::{
    collections::{BTreeMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tokio::sync::{mpsc, watch, Semaphore};
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum JobRequest {
    Register { paths: Vec<String> },
    RegisterToCollection { paths: Vec<String>, collection_id: String },
    Rescan,
    Refresh { ids: Vec<String> },
    Changes { paths: Vec<String> },
    Duplicates,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum JobKind {
    Register,
    Rescan,
    Refresh,
    Changes,
    Duplicates,
}
impl JobRequest {
    fn kind(&self) -> JobKind {
        match self {
            Self::Register { .. } | Self::RegisterToCollection { .. } => JobKind::Register,
            Self::Rescan => JobKind::Rescan,
            Self::Refresh { .. } => JobKind::Refresh,
            Self::Changes { .. } => JobKind::Changes,
            Self::Duplicates => JobKind::Duplicates,
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Queued,
    Checking,
    Scanning,
    Indexing,
    Rendering,
    Hashing,
    Completed,
    Cancelled,
    Failed,
}
impl JobState {
    pub fn terminal(&self) -> bool {
        matches!(self, Self::Completed | Self::Cancelled | Self::Failed)
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct JobFailure {
    pub path: String,
    pub message: String,
}
#[derive(Clone, Serialize, TS)]
pub struct JobInfo {
    pub id: String,
    pub kind: JobKind,
    pub created_ms: f64,
    pub state: JobState,
    pub done: u32,
    pub total: u32,
    pub failures: Vec<JobFailure>,
    pub failure_count: u32,
}
struct Record {
    info: JobInfo,
    request: JobRequest,
    cancel: Arc<AtomicBool>,
    duplicates: Vec<DuplicateGroup>,
}
pub struct JobManager {
    pub catalog: Arc<Catalog>,
    records: Mutex<BTreeMap<String, Record>>,
    sender: mpsc::UnboundedSender<String>,
    changes: watch::Sender<u64>,
    priority: Mutex<VecDeque<PathBuf>>,
    discovery: Semaphore,
    changes_discovery: Semaphore,
    pending_files: Semaphore,
    pending_changes: Semaphore,
    hashing: Semaphore,
    rescan_again: AtomicBool,
}
impl JobManager {
    pub fn new(catalog: Arc<Catalog>) -> Arc<Self> {
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let this = Arc::new(Self {
            catalog,
            records: Mutex::new(BTreeMap::new()),
            sender,
            changes: watch::channel(0).0,
            priority: Mutex::new(VecDeque::new()),
            discovery: Semaphore::new(1),
            changes_discovery: Semaphore::new(1),
            pending_files: Semaphore::new(200_000),
            pending_changes: Semaphore::new(200_000),
            hashing: Semaphore::new(1),
            rescan_again: AtomicBool::new(false),
        });
        let daily_owner = Arc::downgrade(&this);
        tokio::spawn(async move {
            loop {
                // Keep daily snapshots working even when the application stays
                // open for several days and no new jobs arrive.
                tokio::time::sleep(std::time::Duration::from_secs(60 * 60)).await;
                let Some(manager) = daily_owner.upgrade() else {
                    break;
                };
                if let Err(error) =
                    crate::storage::backup(&manager.catalog.db, &manager.catalog.directory, false)
                        .await
                {
                    manager.warning(format!("日次バックアップ: {error:#}"));
                }
            }
        });
        let weak = Arc::downgrade(&this);
        tokio::spawn(async move {
            if let Some(manager) = weak.upgrade() {
                if let Err(error) =
                    crate::storage::backup(&manager.catalog.db, &manager.catalog.directory, false)
                        .await
                {
                    manager.warning(format!("日次バックアップ: {error:#}"));
                }
                if let Err(error) = manager
                    .catalog
                    .maintain_cache(crate::cache::DEFAULT_LIMIT)
                    .await
                {
                    manager.warning(format!("キャッシュ整理: {error:#}"));
                }
            }
            while let Some(id) = receiver.recv().await {
                let Some(manager) = weak.upgrade() else { break };
                tokio::spawn(async move {
                    manager.run(id).await;
                });
            }
        });
        this
    }
    pub fn subscribe(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }
    fn changed(&self) {
        self.changes.send_modify(|revision| *revision = revision.wrapping_add(1));
    }
    pub fn list(&self) -> Vec<JobInfo> {
        let mut list: Vec<_> = self
            .records
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .values()
            .map(|r| r.info.clone())
            .collect();
        list.sort_by(|a, b| b.created_ms.total_cmp(&a.created_ms));
        list
    }
    pub fn submit(&self, request: JobRequest) -> Result<String> {
        let mut records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        if matches!(request, JobRequest::Rescan) {
            if let Some(r) = records
                .values()
                .find(|r| matches!(r.request, JobRequest::Rescan) && !r.info.state.terminal())
            {
                if r.info.state != JobState::Queued {
                    self.rescan_again.store(true, Ordering::Relaxed);
                }
                return Ok(r.info.id.clone());
            }
        }
        if records
            .values()
            .filter(|r| !r.info.state.terminal())
            .count()
            >= 100
        {
            if matches!(request, JobRequest::Rescan | JobRequest::Changes { .. }) {
                self.rescan_again.store(true, Ordering::Relaxed);
            }
            anyhow::bail!(crate::error::AppError::new(
                crate::error::ErrorCode::Busy,
                "処理待ちが多すぎます。完了を待って再実行してください"
            ));
        }
        if records.len() >= 100 {
            let old = records
                .iter()
                .filter(|(_, r)| r.info.state.terminal())
                .min_by(|(_, a), (_, b)| a.info.created_ms.total_cmp(&b.info.created_ms))
                .map(|(id, _)| id.clone());
            if let Some(id) = old {
                records.remove(&id);
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        records.insert(
            id.clone(),
            Record {
                info: JobInfo {
                    id: id.clone(),
                    kind: request.kind(),
                    created_ms: std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)?
                        .as_secs_f64()
                        * 1000.0,
                    state: JobState::Queued,
                    done: 0,
                    total: 0,
                    failures: vec![],
                    failure_count: 0,
                },
                cancel: Arc::new(AtomicBool::new(false)),
                request,
                duplicates: vec![],
            },
        );
        self.sender.send(id.clone())?;
        self.changed();
        Ok(id)
    }
    pub fn cancel(&self, id: &str) -> Result<()> {
        let mut records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        let record = records.get_mut(id).ok_or_else(|| {
            anyhow::anyhow!(crate::error::AppError::new(
                crate::error::ErrorCode::NotFound,
                "処理が見つかりません"
            ))
        })?;
        if !record.info.state.terminal() {
            record.cancel.store(true, Ordering::Relaxed);
            if record.info.state == JobState::Queued {
                record.info.state = JobState::Cancelled;
                self.changed();
            }
        }
        Ok(())
    }
    pub fn retry(&self, id: &str) -> Result<String> {
        let request = {
            let records = self.records.lock().unwrap_or_else(|e| e.into_inner());
            let record = records.get(id).ok_or_else(|| {
                anyhow::anyhow!(crate::error::AppError::new(
                    crate::error::ErrorCode::NotFound,
                    "処理が見つかりません"
                ))
            })?;
            ensure!(
                record.info.state.terminal(),
                crate::error::AppError::new(
                    crate::error::ErrorCode::Busy,
                    "処理が完了してから再試行してください"
                )
            );
            record.request.clone()
        };
        self.submit(request)
    }
    pub fn duplicate_result(&self, id: &str) -> Result<Vec<DuplicateGroup>> {
        let records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        let record = records.get(id).ok_or_else(|| {
            anyhow::anyhow!(crate::error::AppError::new(
                crate::error::ErrorCode::NotFound,
                "処理が見つかりません"
            ))
        })?;
        ensure!(
            record.info.state.terminal() && matches!(record.request, JobRequest::Duplicates),
            crate::error::AppError::new(
                crate::error::ErrorCode::Busy,
                "重複検出がまだ完了していません"
            )
        );
        Ok(record.duplicates.clone())
    }
    /// A group from the last successful duplicate scan in this session.
    pub fn recent_duplicates(&self, asset_id: &str) -> Vec<crate::Asset> {
        let records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        records
            .values()
            .filter(|record| matches!(record.request, JobRequest::Duplicates)
                && matches!(record.info.state, JobState::Completed))
            .max_by(|a, b| a.info.created_ms.total_cmp(&b.info.created_ms))
            .and_then(|record| record.duplicates.iter().find(|group| {
                group.items.iter().any(|item| item.id == asset_id)
            }))
            .map(|group| group.items.clone())
            .unwrap_or_default()
    }
    pub fn duplicate_page(&self, id: &str, offset: u32) -> Result<DuplicatePage> {
        let records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        let record = records.get(id).ok_or_else(|| {
            crate::error::AppError::new(
                crate::error::ErrorCode::NotFound,
                "検出結果がありません。重複検出を再実行してください",
            )
        })?;
        ensure!(
            record.info.state.terminal() && matches!(record.request, JobRequest::Duplicates),
            crate::error::AppError::new(
                crate::error::ErrorCode::Busy,
                "重複検出がまだ完了していません"
            )
        );
        ensure!(
            record.info.state != JobState::Cancelled,
            crate::error::AppError::new(
                crate::error::ErrorCode::Cancelled,
                "重複検出はキャンセルされています"
            )
        );
        Ok(crate::duplicates::result_page(
            &record.duplicates,
            offset,
            record.info.failure_count,
        ))
    }
    fn edit(&self, id: &str, f: impl FnOnce(&mut JobInfo)) {
        if let Some(r) = self
            .records
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(id)
        {
            f(&mut r.info);
            self.changed();
        }
    }
    fn failure(&self, id: &str, path: String, message: String) {
        self.edit(id, |info| {
            info.failure_count += 1;
            if info.failures.len() < 100 {
                info.failures.push(JobFailure { path, message });
            }
        })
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
    pub fn warning(&self, message: String) {
        // A diagnostic must never enter the execution channel: a concurrent
        // worker could otherwise start its empty Changes request as a rescan.
        let mut records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        if records
            .values()
            .any(|r| r.info.failures.iter().any(|f| f.message == message))
        {
            return;
        }
        if records.len() >= 100 {
            if let Some(old) = records
                .iter()
                .filter(|(_, r)| r.info.state.terminal())
                .min_by(|(_, a), (_, b)| a.info.created_ms.total_cmp(&b.info.created_ms))
                .map(|(id, _)| id.clone())
            {
                records.remove(&old);
            }
        }
        let id = uuid::Uuid::new_v4().to_string();
        records.insert(
            id.clone(),
            Record {
                info: JobInfo {
                    id,
                    kind: JobKind::Changes,
                    created_ms: std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_secs_f64()
                        * 1000.,
                    state: JobState::Failed,
                    done: 0,
                    total: 0,
                    failures: vec![JobFailure {
                        path: String::new(),
                        message,
                    }],
                    failure_count: 1,
                },
                request: JobRequest::Changes { paths: vec![] },
                cancel: Arc::new(AtomicBool::new(false)),
                duplicates: vec![],
            },
        );
        self.changed();
    }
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
    async fn run(self: &Arc<Self>, id: String) {
        let (request, cancel) = {
            let records = self.records.lock().unwrap_or_else(|e| e.into_inner());
            let Some(r) = records.get(&id) else { return };
            if r.info.state.terminal() {
                return;
            }
            (r.request.clone(), r.cancel.clone())
        };
        let result = if matches!(request, JobRequest::Duplicates) {
            let _hashing = self.hashing.acquire().await;
            self.hash_job(&id, &cancel).await
        } else {
            self.scan_job(&id, &request, &cancel).await
        };
        if let Err(error) = result {
            self.failure(&id, String::new(), format!("{error:#}"));
        }
        if let Err(error) = self.catalog.maybe_maintain_cache().await {
            self.failure(&id, String::new(), format!("キャッシュ整理: {error:#}"));
        }
        self.edit(&id, |j| {
            j.state = if cancel.load(Ordering::Relaxed) {
                JobState::Cancelled
            } else if j.failure_count > 0 {
                JobState::Failed
            } else {
                JobState::Completed
            }
        });
        if self.rescan_again.swap(false, Ordering::Relaxed) {
            if let Err(error) = self.submit(JobRequest::Rescan) {
                self.rescan_again.store(true, Ordering::Relaxed);
                self.warning(format!("再走査の再予約: {error:#}"));
            }
        }
    }
    async fn scan_job(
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
                        paths.push(PathBuf::from(path));
                    }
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
        let mut roots = if matches!(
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
            recovered.paths
        } else {
            vec![]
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
                        if !path.is_dir() {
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
                .filter(|p| !crate::storage::is_paste_staging(p) && catalog.supports(p))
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
        self.edit(id, |j| {
            j.total = (files.len() * 2).min(u32::MAX as usize) as u32;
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
                asset_ids.extend(query.build_query_scalar::<String>().fetch_all(&self.catalog.db).await?);
            }
            if !asset_ids.is_empty() {
                self.catalog
                    .assign_collection(collection_id.clone(), asset_ids, false)
                    .await?;
            }
        }
        self.edit(id, |j| j.state = JobState::Rendering);
        let mut pending: VecDeque<_> = files.into();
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
    async fn hash_job(&self, id: &str, cancel: &Arc<AtomicBool>) -> Result<()> {
        self.edit(id, |j| j.state = JobState::Hashing);
        let duplicates = self
            .catalog
            .scan_duplicates(cancel.clone(), |event| match event {
                DuplicateEvent::Progress { done, total } => self.edit(id, |j| {
                    j.done = done;
                    j.total = total;
                }),
                DuplicateEvent::Failure { path, message } => self.failure(id, path, message),
            })
            .await?;
        if cancel.load(Ordering::Relaxed) {
            return Ok(());
        }
        if let Some(r) = self
            .records
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get_mut(id)
        {
            r.duplicates = duplicates;
        }
        Ok(())
    }
}
pub fn supported(path: &Path) -> bool {
    crate::audio::supported(path)
        || crate::fonts::supported(path)
        || crate::video::supported(path)
        || crate::documents::is_text(path)
        || crate::documents::is_sheet(path)
        || path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
            [
                "jpg", "jpeg", "png", "apng", "webp", "gif", "bmp", "tif", "tiff", "svg", "ico", "psd",
                "avif", "pdf",
            ]
            .contains(&e.to_lowercase().as_str())
        })
}

#[cfg(test)]
mod concurrency_tests {
    use super::*;
    use std::time::Duration;

    async fn state(manager: &JobManager, id: &str, expected: JobState) {
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                let info = manager.list().into_iter().find(|job| job.id == id).unwrap();
                if info.state == expected {
                    return;
                }
                assert!(
                    !info.state.terminal(),
                    "expected {expected:?}, got {:?}: {:?}",
                    info.state,
                    info.failures
                );
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn an_overflowed_change_is_recovered_when_queue_capacity_returns() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("images");
        std::fs::create_dir(&root)?;
        let cat = Arc::new(Catalog::open(&temp.path().join("data")).await?);
        let manager = JobManager::new(cat.clone());
        let initial = manager.submit(JobRequest::Register {
            paths: vec![root.to_string_lossy().into()],
        })?;
        state(&manager, &initial, JobState::Completed).await;
        let added = root.join("満杯の間の追加.png");
        image::RgbaImage::new(27, 31).save(&added)?;
        // No await: the single-thread test runtime cannot consume these first.
        for _ in 0..100 {
            manager.submit(JobRequest::Refresh { ids: vec![] })?;
        }
        assert!(manager
            .submit(JobRequest::Changes {
                paths: vec![added.to_string_lossy().into()]
            })
            .is_err());
        manager.warning("test queue overflow".into());
        manager.warning("test queue overflow".into());
        assert_eq!(
            manager
                .list()
                .iter()
                .filter(|job| job
                    .failures
                    .iter()
                    .any(|failure| failure.message == "test queue overflow"))
                .count(),
            1
        );
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                let jobs = manager.list();
                if jobs.iter().all(|job| job.state.terminal())
                    && jobs
                        .iter()
                        .any(|job| job.kind == JobKind::Rescan && job.state == JobState::Completed)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await?;
        assert_eq!(
            cat.query("満杯の間の追加".into(), 0, None).await?.items[0].width,
            27
        );
        Ok(())
    }

    #[tokio::test]
    async fn changes_run_during_background_rendering_and_rescan_requests_are_not_lost() -> Result<()>
    {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("images");
        std::fs::create_dir(&root)?;
        let cat = Arc::new(Catalog::open(&temp.path().join("data")).await?);
        let manager = JobManager::new(cat.clone());
        let register = manager.submit(JobRequest::Register {
            paths: vec![root.to_string_lossy().into()],
        })?;
        state(&manager, &register, JobState::Completed).await;
        // Holding both decoder slots keeps the first batch pending, even
        // with a small set of fixtures on slower Windows hosts.
        for index in 0..24 {
            image::RgbaImage::new(32, 48).save(root.join(format!("background-{index:03}.png")))?;
        }
        let first = cat
            .render_queue
            .acquire("held-one".into(), false, None)
            .await
            .unwrap();
        let second = cat
            .render_queue
            .acquire("held-two".into(), false, None)
            .await
            .unwrap();
        let background = manager.submit(JobRequest::Rescan)?;
        state(&manager, &background, JobState::Rendering).await;
        let new_path = root.join("優先.png");
        image::RgbaImage::new(61, 43).save(&new_path)?;
        let change = manager.submit(JobRequest::Changes {
            paths: vec![new_path.to_string_lossy().into()],
        })?;
        state(&manager, &change, JobState::Rendering).await;
        let added = cat.query("優先".into(), 0, None).await?.items.remove(0);
        assert!(added.thumbnail.is_none(), "both decoder slots are held");
        assert_eq!(
            manager
                .list()
                .iter()
                .find(|job| job.id == background)
                .unwrap()
                .state,
            JobState::Rendering
        );
        manager.prioritize(vec![added.id.clone()]).await?;
        drop(first);
        state(&manager, &change, JobState::Completed).await;
        assert_eq!(cat.asset(&added.id).await?.width, 61);
        assert!(
            !manager
                .list()
                .iter()
                .find(|job| job.id == background)
                .unwrap()
                .state
                .terminal(),
            "the newly visible file must not wait for the older render batch"
        );

        // The initial walk already finished. A repeated rescan must schedule a
        // later walk, rather than merely return the active job's ID forever.
        let missed = root.join("次の走査.png");
        image::RgbaImage::new(17, 19).save(&missed)?;
        assert_eq!(manager.submit(JobRequest::Rescan)?, background);
        manager.cancel(&background)?;
        state(&manager, &background, JobState::Cancelled).await;
        drop(second);
        // This verifies the deferred walk, not decoder throughput. Debug image
        // generation can exceed 20s when the rest of the suite shares the CPU.
        tokio::time::timeout(Duration::from_secs(60), async {
            loop {
                if let Some(next) = manager
                    .list()
                    .into_iter()
                    .find(|job| job.kind == JobKind::Rescan && job.id != background)
                {
                    if next.state.terminal() {
                        assert_eq!(next.state, JobState::Completed, "{:?}", next.failures);
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .map_err(|error| {
            anyhow::anyhow!(
                "{error}; jobs={}",
                serde_json::to_string(&manager.list()).unwrap()
            )
        })?;
        assert_eq!(
            cat.query("次の走査".into(), 0, None).await?.items[0].width,
            17
        );
        Ok(())
    }
}
