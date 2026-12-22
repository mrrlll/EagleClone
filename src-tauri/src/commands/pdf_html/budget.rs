use anyhow::{ensure, Result};
use std::{sync::LazyLock, time::Duration};
use tokio::sync::{watch, Mutex};

// A slot covers one canvas/PNG, codec workspace, and the verified result
// until the ordered writer consumes it. There is no additional page queue.
// Four maximum-size pages are the hard process-wide ceiling.
pub(super) const MAX_PAGES: usize = 4;
pub(super) const MIB: u64 = 1024 * 1024;
const SLOT_MIB: u64 = 512;
const HEADROOM_MIB: u64 = 1024;

pub(super) static PAGES: LazyLock<Budget> = LazyLock::new(Budget::default);

#[derive(Debug)]
pub(super) struct Budget {
    active: watch::Sender<usize>,
    admission: Mutex<()>,
}

impl Default for Budget {
    fn default() -> Self {
        Self {
            active: watch::channel(0).0,
            admission: Mutex::new(()),
        }
    }
}

pub(super) struct Slot(watch::Sender<usize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.send_modify(|active| *active -= 1);
    }
}

impl Budget {
    pub(super) async fn reserve(
        &self,
        cancel: &mut watch::Receiver<bool>,
        limit: impl Fn() -> usize,
    ) -> Result<Slot> {
        ensure!(!*cancel.borrow(), "書き出しが終了しました");
        // Tokio's FIFO mutex prevents a busy pane from taking every freed slot.
        let _front = tokio::select! {
            front = self.admission.lock() => front,
            _ = cancel.changed() => anyhow::bail!("書き出しが終了しました"),
        };
        let mut changed = self.active.subscribe();
        loop {
            ensure!(!*cancel.borrow(), "書き出しが終了しました");
            let capacity = limit();
            if self.active.send_if_modified(|active| {
                if *active >= capacity {
                    return false;
                }
                *active += 1;
                true
            }) {
                return Ok(Slot(self.active.clone()));
            }
            tokio::select! {
                _ = changed.changed() => {}
                _ = cancel.changed() => anyhow::bail!("書き出しが終了しました"),
                // RAM can become available even without an export finishing.
                _ = tokio::time::sleep(Duration::from_millis(250)) => {}
            }
        }
    }
}

fn limit_for(available_mib: u64, cpus: usize) -> usize {
    let pages = available_mib.saturating_sub(HEADROOM_MIB) / SLOT_MIB;
    (pages as usize).min((cpus / 2).max(1)).clamp(1, MAX_PAGES)
}

pub(super) fn capacity() -> usize {
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some() {
        if let Some(capacity) = std::env::var("EAGLECLONE_TEST_PDF_HTML_JOBS")
            .ok()
            .and_then(|value| value.parse::<usize>().ok())
        {
            return capacity.clamp(1, MAX_PAGES);
        }
    }
    let cpus = std::thread::available_parallelism().map_or(1, |count| count.get());
    limit_for(available_mib(), cpus)
}

#[cfg(windows)]
fn available_mib() -> u64 {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: the writable struct has the required size and initialization.
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        return 0;
    }
    status.ullAvailPhys.min(status.ullAvailPageFile) / MIB
}

#[cfg(not(windows))]
fn available_mib() -> u64 {
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn budget_drains_to_one_under_pressure_and_cancellation_wakes_waiters() -> Result<()> {
        let budget = Budget::default();
        let (cancel, mut job) = watch::channel(false);
        let first = budget.reserve(&mut job, || 2).await?;
        let second = budget.reserve(&mut job, || 2).await?;
        drop(second);
        assert_eq!(limit_for(1600, 20), 1);
        let waiting = budget.reserve(&mut job, || 1);
        tokio::pin!(waiting);
        assert!(tokio::time::timeout(Duration::from_millis(5), &mut waiting)
            .await
            .is_err());
        cancel.send_replace(true);
        assert!(waiting.await.is_err());
        drop(first);
        let (_job, mut next) = watch::channel(false);
        assert!(budget.reserve(&mut next, || 1).await.is_ok());
        Ok(())
    }
}
