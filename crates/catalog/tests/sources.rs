#![cfg(windows)]
use anyhow::Result;
use catalog::{
    jobs::{JobManager, JobRequest, JobState},
    watch, Catalog,
};
use std::{path::PathBuf, sync::Arc, time::Duration};

async fn fixture() -> Result<(tempfile::TempDir, Catalog, PathBuf, String)> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("登録フォルダ📷");
    std::fs::create_dir(&root)?;
    image::RgbImage::new(20, 30).save(root.join("保持する画像.png"))?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![root.to_string_lossy().into()]).await?;
    let id = cat.query("".into(), 0, None).await?.items.remove(0).id;
    cat.update(
        id.clone(),
        "表示名".into(),
        "保持タグ".into(),
        "メモ".into(),
        3,
    )
    .await?;
    Ok((dir, cat, root, id))
}
async fn idle(manager: &JobManager) -> Result<()> {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let jobs = manager.list();
            if jobs.iter().all(|j| j.state.terminal()) {
                assert!(
                    jobs.iter().all(|j| j.state == JobState::Completed),
                    "{:?}",
                    jobs.iter().flat_map(|j| &j.failures).collect::<Vec<_>>()
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await?;
    Ok(())
}

#[tokio::test]
async fn offline_root_move_follows_its_identity_and_ignores_old_path_reuse() -> Result<()> {
    let (dir, cat, old, id) = fixture().await?;
    cat.db.close().await;
    drop(cat);
    let parent = dir.path().join("移動先");
    std::fs::create_dir(&parent)?;
    let moved = parent.join("外部改名されたフォルダ");
    std::fs::rename(&old, &moved)?;
    std::fs::create_dir(&old)?;
    image::RgbImage::new(31, 42).save(old.join("未登録の旧パス.png"))?;
    image::RgbImage::new(41, 32).save(moved.join("移動後の新規画像.png"))?;
    let cat = Arc::new(Catalog::open(&dir.path().join("data")).await?);
    let manager = JobManager::new(cat.clone());
    manager.submit(JobRequest::Rescan)?;
    idle(&manager).await?;
    assert_eq!(cat.sources().await?.len(), 1);
    assert_eq!(
        cat.sources().await?[0].path,
        moved.canonicalize()?.to_string_lossy()
    );
    let asset = cat.asset(&id).await?;
    assert_eq!(
        asset.path,
        moved
            .join("保持する画像.png")
            .canonicalize()?
            .to_string_lossy()
    );
    assert_eq!(asset.tags, "保持タグ");
    assert_eq!(cat.query("".into(), 0, None).await?.total, 2);
    assert_eq!(cat.query("未登録の旧パス".into(), 0, None).await?.total, 0);
    assert!(cat.folders(old.to_string_lossy().into()).await.is_err());
    assert!(cat.folders(moved.to_string_lossy().into()).await.is_ok());
    assert!(old.join("未登録の旧パス.png").exists());
    Ok(())
}

#[tokio::test]
async fn native_watch_continues_recursively_after_the_registered_root_moves() -> Result<()> {
    let (dir, cat, old, id) = fixture().await?;
    std::fs::create_dir(old.join("子フォルダ"))?;
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    let watcher = watch::start(manager.clone())?;
    idle(&manager).await?;
    let parent = dir.path().join("監視外の親");
    std::fs::create_dir(&parent)?;
    let moved = parent.join("新しいフォルダ名");
    std::fs::rename(&old, &moved)?;
    image::RgbImage::new(30, 40).save(moved.join("移動直後.png"))?;
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if cat.sources().await.unwrap()[0].path
                == moved.canonicalize().unwrap().to_string_lossy()
                && cat.query("移動直後".into(), 0, None).await.unwrap().total == 1
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;
    idle(&manager).await?;
    tokio::time::sleep(Duration::from_millis(2200)).await;
    idle(&manager).await?;
    image::RgbImage::new(40, 50).save(moved.join("子フォルダ/監視継続の証拠.png"))?;
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if cat
                .query("監視継続の証拠".into(), 0, None)
                .await
                .unwrap()
                .total
                == 1
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await?;
    assert!(cat
        .asset(&id)
        .await?
        .path
        .starts_with(moved.canonicalize()?.to_string_lossy().as_ref()));
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    watcher.shutdown().await;
    Ok(())
}

#[tokio::test]
async fn registering_the_new_root_again_does_not_duplicate_a_moved_registration() -> Result<()> {
    let (dir, cat, old, _id) = fixture().await?;
    let moved = dir.path().join("改名後");
    std::fs::rename(&old, &moved)?;
    cat.register(vec![moved.to_string_lossy().into()]).await?;
    cat.register(vec![moved.to_string_lossy().into()]).await?;
    assert_eq!(cat.sources().await?.len(), 1);
    assert_eq!(cat.query("".into(), 0, None).await?.total, 1);
    Ok(())
}

#[tokio::test]
async fn a_deleted_root_resumes_its_registered_location_without_reusing_image_metadata(
) -> Result<()> {
    let (_dir, cat, root, id) = fixture().await?;
    std::fs::remove_file(root.join("保持する画像.png"))?;
    std::fs::remove_dir(&root)?;
    std::fs::create_dir(&root)?;
    image::RgbImage::new(40, 50).save(root.join("別フォルダの画像.png"))?;
    cat.rescan().await?;
    assert!(cat.asset(&id).await?.missing);
    let added = cat
        .query("別フォルダ".into(), 0, None)
        .await?
        .items
        .remove(0);
    assert_ne!(added.id, id);
    assert_eq!(added.tags, "");
    cat.register(vec![root.to_string_lossy().into()]).await?;
    assert_eq!(cat.query("別フォルダ".into(), 0, None).await?.total, 1);
    assert_eq!(cat.sources().await?.len(), 1);
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    Ok(())
}

#[tokio::test]
async fn schema_eight_backfills_a_present_root_identity_before_a_later_move() -> Result<()> {
    let (dir, cat, old, id) = fixture().await?;
    sqlx::raw_sql("DROP TRIGGER watch_sources_update; ALTER TABLE sources DROP COLUMN identity; PRAGMA user_version=8;")
        .execute(&cat.db)
        .await?;
    cat.db.close().await;
    drop(cat);
    let cat = Catalog::open(&dir.path().join("data")).await?;
    let identity: Option<String> = sqlx::query_scalar("SELECT identity FROM sources")
        .fetch_one(&cat.db)
        .await?;
    assert!(identity.is_some());
    let moved = dir.path().join("移行後の改名");
    std::fs::rename(&old, &moved)?;
    cat.rescan().await?;
    assert_eq!(
        cat.sources().await?[0].path,
        moved.canonicalize()?.to_string_lossy()
    );
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    Ok(())
}

#[tokio::test]
async fn junction_roots_and_changes_through_nested_junctions_are_not_scanned() -> Result<()> {
    let (dir, cat, root, _id) = fixture().await?;
    let outside = dir.path().join("対象外");
    std::fs::create_dir(&outside)?;
    image::RgbImage::new(40, 50).save(outside.join("取り込まない.png"))?;
    let junction = root.join("ジャンクション");
    let output = std::process::Command::new("cmd.exe")
        .args(["/c", "mklink", "/J"])
        .arg(&junction)
        .arg(&outside)
        .output()?;
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(cat
        .register(vec![junction.to_string_lossy().into()])
        .await
        .is_err());
    cat.rescan().await?;
    assert_eq!(cat.query("取り込まない".into(), 0, None).await?.total, 0);
    let cat = Arc::new(cat);
    let manager = JobManager::new(cat.clone());
    manager.submit(JobRequest::Changes {
        paths: vec![junction.join("取り込まない.png").to_string_lossy().into()],
    })?;
    idle(&manager).await?;
    assert_eq!(cat.query("取り込まない".into(), 0, None).await?.total, 0);
    assert_eq!(cat.sources().await?.len(), 1);
    Ok(())
}

#[tokio::test]
async fn a_missing_legacy_root_resumes_only_its_registered_location_when_it_returns() -> Result<()>
{
    let (dir, cat, root, id) = fixture().await?;
    sqlx::raw_sql("DROP TRIGGER watch_sources_update; ALTER TABLE sources DROP COLUMN identity; PRAGMA user_version=8;")
        .execute(&cat.db)
        .await?;
    cat.db.close().await;
    drop(cat);
    std::fs::remove_file(root.join("保持する画像.png"))?;
    std::fs::remove_dir(&root)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    let identity: Option<String> = sqlx::query_scalar("SELECT identity FROM sources")
        .fetch_one(&cat.db)
        .await?;
    assert!(identity.is_none());
    std::fs::create_dir(&root)?;
    image::RgbImage::new(40, 50).save(root.join("未知の別画像.png"))?;
    cat.rescan().await?;
    let added = cat
        .query("未知の別画像".into(), 0, None)
        .await?
        .items
        .remove(0);
    assert_ne!(added.id, id);
    assert_eq!(added.tags, "");
    assert!(cat.asset(&id).await?.missing);
    cat.register(vec![root.to_string_lossy().into()]).await?;
    assert_eq!(cat.query("未知の別画像".into(), 0, None).await?.total, 1);
    Ok(())
}

#[tokio::test]
async fn nested_registered_roots_both_follow_the_parent_move_without_duplicate_assets() -> Result<()>
{
    let (dir, cat, old, id) = fixture().await?;
    let child = old.join("入れ子");
    std::fs::create_dir(&child)?;
    image::RgbImage::new(40, 50).save(child.join("子の画像.png"))?;
    cat.register(vec![child.to_string_lossy().into()]).await?;
    let moved = dir.path().join("親の改名後");
    std::fs::rename(&old, &moved)?;
    cat.register(vec![moved.to_string_lossy().into()]).await?;
    let mut paths = cat
        .sources()
        .await?
        .into_iter()
        .map(|source| source.path)
        .collect::<Vec<_>>();
    paths.sort();
    let mut expected = vec![
        moved.canonicalize()?.to_string_lossy().to_string(),
        moved
            .join("入れ子")
            .canonicalize()?
            .to_string_lossy()
            .to_string(),
    ];
    expected.sort();
    assert_eq!(paths, expected);
    assert_eq!(cat.query("".into(), 0, None).await?.total, 2);
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    Ok(())
}

#[tokio::test]
async fn case_only_root_rename_updates_the_path_without_path_reuse_review() -> Result<()> {
    let (dir, cat, old, id) = fixture().await?;
    let upper = dir.path().join("CASE");
    std::fs::rename(&old, &upper)?;
    cat.rescan().await?;
    let lower = dir.path().join("case");
    std::fs::rename(&upper, &lower)?;
    cat.rescan().await?;
    assert_eq!(
        cat.sources().await?[0].path,
        lower.canonicalize()?.to_string_lossy()
    );
    assert_eq!(
        cat.asset(&id).await?.path,
        lower
            .join("保持する画像.png")
            .canonicalize()?
            .to_string_lossy()
    );
    assert_eq!(cat.link_review_count().await?, 0);
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    Ok(())
}
