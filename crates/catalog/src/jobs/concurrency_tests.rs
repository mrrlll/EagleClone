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
async fn changes_run_during_background_rendering_and_rescan_requests_are_not_lost() -> Result<()> {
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
