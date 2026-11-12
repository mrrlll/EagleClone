use std::{
    collections::HashSet,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tokio::sync::{mpsc, oneshot, OwnedSemaphorePermit, Semaphore};

struct Request {
    path: PathBuf,
    urgent: bool,
    reply: oneshot::Sender<OwnedSemaphorePermit>,
}

/// One decoder budget for the entire catalog, including concurrent jobs.
/// Choose priority when a slot becomes free, rather than when work was queued.
pub(crate) struct RenderQueue {
    sender: mpsc::UnboundedSender<Request>,
    visible: Arc<Mutex<HashSet<PathBuf>>>,
}

impl RenderQueue {
    pub fn new() -> Self {
        let (sender, mut receiver) = mpsc::unbounded_channel::<Request>();
        let visible = Arc::new(Mutex::new(HashSet::new()));
        let current = visible.clone();
        tokio::spawn(async move {
            let slots = Arc::new(Semaphore::new(2));
            let mut pending = Vec::<Request>::new();
            loop {
                pending.retain(|request| !request.reply.is_closed());
                if pending.is_empty() {
                    let Some(request) = receiver.recv().await else {
                        break;
                    };
                    pending.push(request);
                }
                let permit = slots.clone().acquire_owned().await.unwrap();
                while let Ok(request) = receiver.try_recv() {
                    pending.push(request);
                }
                pending.retain(|request| !request.reply.is_closed());
                let next = {
                    let visible = current.lock().unwrap_or_else(|e| e.into_inner());
                    pending
                        .iter()
                        .enumerate()
                        .min_by_key(|(_, request)| {
                            if visible.contains(&request.path) {
                                0
                            } else if request.urgent {
                                1
                            } else {
                                2
                            }
                        })
                        .map(|(index, _)| index)
                };
                if let Some(index) = next {
                    let request = pending.remove(index);
                    let _ = request.reply.send(permit);
                }
            }
        });
        Self { sender, visible }
    }

    pub fn visible(&self, paths: impl IntoIterator<Item = PathBuf>) {
        *self.visible.lock().unwrap_or_else(|e| e.into_inner()) = paths.into_iter().collect();
    }

    pub async fn acquire(
        &self,
        path: PathBuf,
        urgent: bool,
        cancel: Option<&AtomicBool>,
    ) -> Option<OwnedSemaphorePermit> {
        let (reply, mut result) = oneshot::channel();
        self.sender
            .send(Request {
                path,
                urgent,
                reply,
            })
            .ok()?;
        loop {
            if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                return None;
            }
            tokio::select! {
                permit = &mut result => return permit.ok(),
                _ = tokio::time::sleep(std::time::Duration::from_millis(25)), if cancel.is_some() => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn visible_then_changes_then_fifo_and_cancelled_requests_release_slots() {
        let queue = Arc::new(RenderQueue::new());
        let first = queue.acquire("first".into(), false, None).await.unwrap();
        let second = queue.acquire("second".into(), false, None).await.unwrap();
        let (sent, mut received) = mpsc::unbounded_channel();
        let mut tasks = Vec::new();
        for (path, urgent) in [("normal", false), ("changed", true), ("visible", false)] {
            let queue = queue.clone();
            let sent = sent.clone();
            tasks.push(tokio::spawn(async move {
                let permit = queue.acquire(path.into(), urgent, None).await.unwrap();
                sent.send((path, permit)).unwrap();
            }));
            tokio::task::yield_now().await;
        }
        queue.visible([PathBuf::from("visible")]);
        let flag = Arc::new(AtomicBool::new(false));
        let cancelled = {
            let queue = queue.clone();
            let flag = flag.clone();
            tokio::spawn(async move { queue.acquire("cancel".into(), true, Some(&flag)).await })
        };
        tokio::task::yield_now().await;
        flag.store(true, Ordering::Relaxed);
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(1), cancelled)
                .await
                .unwrap()
                .unwrap()
                .is_none()
        );
        assert!(received.try_recv().is_err(), "only two global slots");
        drop(first);
        let (path, permit) = received.recv().await.unwrap();
        assert_eq!(path, "visible");
        drop(permit);
        let (path, permit) = received.recv().await.unwrap();
        assert_eq!(path, "changed");
        drop(permit);
        let (path, permit) = received.recv().await.unwrap();
        assert_eq!(path, "normal");
        drop((permit, second));
        for task in tasks {
            task.await.unwrap();
        }
    }
}
