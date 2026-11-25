use super::{JobManager, JobRequest, JobState};
use crate::duplicates::{DuplicateEvent, DuplicatePage};
use anyhow::{ensure, Result};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

impl JobManager {
    /// A group from the last successful duplicate scan in this session.
    pub fn recent_duplicates(&self, asset_id: &str) -> Vec<crate::Asset> {
        let records = self.records.lock().unwrap_or_else(|e| e.into_inner());
        records
            .values()
            .filter(|record| {
                matches!(record.request, JobRequest::Duplicates)
                    && matches!(record.info.state, JobState::Completed)
            })
            .max_by(|a, b| a.info.created_ms.total_cmp(&b.info.created_ms))
            .and_then(|record| {
                record
                    .duplicates
                    .iter()
                    .find(|group| group.items.iter().any(|item| item.id == asset_id))
            })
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
    pub(super) async fn hash_job(&self, id: &str, cancel: &Arc<AtomicBool>) -> Result<()> {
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
