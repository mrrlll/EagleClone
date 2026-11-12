use anyhow::Result;
use catalog::{
    jobs::{JobManager, JobRequest, JobState},
    Catalog,
};
use std::{sync::Arc, time::Duration};
async fn finished(manager: &JobManager, id: &str) -> Result<catalog::jobs::JobInfo> {
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let info = manager.list().into_iter().find(|j| j.id == id).unwrap();
            if info.state.terminal() {
                return info;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .map_err(Into::into)
}
#[tokio::test]
async fn failures_cancellation_retry_and_read_while_indexing() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let images = dir.path().join("images");
    std::fs::create_dir(&images)?;
    for i in 0..24 {
        image::RgbaImage::new(30, 40).save(images.join(format!("{i}.png")))?;
    }
    let broken = images.join("破損.png");
    std::fs::write(&broken, b"invalid image")?;
    let cat = Arc::new(Catalog::open(&dir.path().join("data")).await?);
    let manager = JobManager::new(cat.clone());
    let first = manager.submit(JobRequest::Register {
        paths: vec![images.to_string_lossy().into()],
    })?;
    let cancelled = manager.submit(JobRequest::Rescan)?;
    manager.cancel(&cancelled)?;
    tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let state = manager
                .list()
                .into_iter()
                .find(|j| j.id == first)
                .unwrap()
                .state;
            if state == JobState::Rendering {
                let page =
                    tokio::time::timeout(Duration::from_secs(2), cat.query("".into(), 0, None))
                        .await
                        .unwrap()
                        .unwrap();
                assert_eq!(page.total, 25);
                break;
            }
            assert!(!state.terminal(), "描画中に閲覧できる状態が必要です");
            tokio::task::yield_now().await;
        }
    })
    .await?;
    let first = finished(&manager, &first).await?;
    assert_eq!(first.state, JobState::Failed);
    assert!(first.failures.iter().any(|f| f.path.ends_with("破損.png")));
    assert_eq!(
        finished(&manager, &cancelled).await?.state,
        JobState::Cancelled
    );
    assert_eq!(cat.query("".into(), 0, None).await?.total, 25);
    image::RgbaImage::new(30, 40).save(&broken)?;
    let retry = manager.retry(&first.id)?;
    assert_eq!(finished(&manager, &retry).await?.state, JobState::Completed);
    assert!(cat.query("破損".into(), 0, None).await?.items[0]
        .thumbnail
        .is_some());
    let id = cat.query("破損".into(), 0, None).await?.items[0].id.clone();
    let thumbnail = cat.query("破損".into(), 0, None).await?.items[0]
        .thumbnail
        .clone()
        .unwrap();
    std::fs::remove_file(thumbnail)?;
    manager.prioritize(vec![id]).await?;
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let page = cat.query("破損".into(), 0, None).await.unwrap();
            if page.items[0]
                .thumbnail
                .as_ref()
                .is_some_and(|p| std::path::Path::new(p).exists())
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await?;
    Ok(())
}
#[tokio::test]
async fn native_watch_add_rename_delete() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let images = dir.path().join("images");
    std::fs::create_dir(&images)?;
    let cat = Arc::new(Catalog::open(&dir.path().join("data")).await?);
    let manager = JobManager::new(cat.clone());
    let register = manager.submit(JobRequest::Register {
        paths: vec![images.to_string_lossy().into()],
    })?;
    assert_eq!(
        finished(&manager, &register).await?.state,
        JobState::Completed
    );
    let watcher = catalog::watch::start(manager.clone())?;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let file = images.join("監視.png");
    image::RgbaImage::new(20, 30).save(&file)?;
    async fn wait_for(cat: &Catalog, text: &str, missing: bool) -> Result<catalog::Asset> {
        Ok(tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                let page = cat.query(text.into(), 0, None).await.unwrap();
                if let Some(a) = page
                    .items
                    .into_iter()
                    .find(|a| a.missing == missing && (missing || a.thumbnail.is_some()))
                {
                    break a;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        })
        .await?)
    }
    let original = wait_for(&cat, "監視", false).await?;
    cat.update(
        original.id.clone(),
        "保持".into(),
        "タグ".into(),
        "メモ".into(),
        3,
    )
    .await?;
    let renamed = images.join("改名.png");
    std::fs::rename(&file, &renamed)?;
    let moved = wait_for(&cat, "改名", false).await?;
    assert_eq!(moved.id, original.id);
    assert_eq!(moved.note, "メモ");
    std::fs::remove_file(&renamed)?;
    assert!(wait_for(&cat, "メモ", true).await?.missing);
    std::fs::remove_dir(&images)?;
    tokio::time::sleep(Duration::from_millis(2500)).await;
    std::fs::create_dir(&images)?;
    image::RgbaImage::new(12, 14).save(images.join("復帰.png"))?;
    assert_eq!(wait_for(&cat, "復帰", false).await?.width, 12);
    watcher.shutdown().await;
    Ok(())
}
