use crate::{duplicates::DuplicateGroup, Catalog};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tokio::sync::{mpsc, watch, Semaphore};
use ts_rs::TS;

#[cfg(test)]
mod concurrency_tests;
mod duplicates;
mod scan;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum JobRequest {
    Register {
        paths: Vec<String>,
    },
    RegisterToCollection {
        paths: Vec<String>,
        collection_id: String,
    },
    Rescan,
    Refresh {
        ids: Vec<String>,
    },
    Changes {
        paths: Vec<String>,
    },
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
        self.changes
            .send_modify(|revision| *revision = revision.wrapping_add(1));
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
}
pub fn supported(path: &Path) -> bool {
    crate::audio::supported(path)
        || crate::fonts::supported(path)
        || crate::video::supported(path)
        || crate::documents::is_text(path)
        || crate::documents::is_html(path)
        || crate::documents::is_sheet(path)
        || path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
            [
                "jpg", "jpeg", "png", "apng", "webp", "gif", "bmp", "tif", "tiff", "svg", "ico",
                "psd", "avif", "pdf",
            ]
            .contains(&e.to_lowercase().as_str())
        })
}
