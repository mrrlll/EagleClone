use anyhow::Result;
use catalog::{
    jobs::{JobManager, JobRequest, JobState},
    Catalog,
};
use std::{sync::Arc, time::Duration};
#[tokio::test]
async fn visible_thumbnail_is_generated_before_metadata_scan_finishes() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let images = dir.path().join("images");
    std::fs::create_dir(&images)?;
    let first = images.join("0000.png");
    image::RgbaImage::new(20, 30).save(&first)?;
    for i in 1..256 {
        std::fs::copy(&first, images.join(format!("{i:04}.png")))?;
    }
    let cat = Arc::new(Catalog::open(&dir.path().join("data")).await?);
    let manager = JobManager::new(cat.clone());
    let job = manager.submit(JobRequest::Register {
        paths: vec![images.to_string_lossy().into()],
    })?;
    let asset = tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            let page = cat.query("0000".into(), 0, None).await.unwrap();
            if let Some(a) = page.items.into_iter().next() {
                break a;
            }
            tokio::task::yield_now().await;
        }
    })
    .await?;
    manager.prioritize(vec![asset.id.clone()]).await?;
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            if cat.asset(&asset.id).await.unwrap().thumbnail.is_some() {
                assert_eq!(
                    manager
                        .list()
                        .into_iter()
                        .find(|j| j.id == job)
                        .unwrap()
                        .state,
                    JobState::Indexing
                );
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await?;
    manager.cancel(&job)?;
    tokio::time::timeout(Duration::from_secs(15), async {
        loop {
            if manager.list().iter().find(|j| j.id == job).unwrap().state == JobState::Cancelled {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    assert!(first.exists());
    Ok(())
}
