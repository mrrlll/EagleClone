use anyhow::Result;
use catalog::{collector::*, Catalog};
use std::io::Cursor;

fn request(path: &std::path::Path) -> CollectorRequest {
    CollectorRequest {
        id: uuid::Uuid::new_v4().to_string(),
        file_path: path.to_string_lossy().into(),
        display_name: "収集した画像😀.png".into(),
        image_url: Some("https://example.test/image.png".into()),
        page_url: Some("https://example.test/gallery".into()),
        page_title: "画像のページ".into(),
        kind: CaptureKind::Image,
    }
}
#[test]
fn framing_and_message_validation_are_bounded() -> Result<()> {
    let mut bytes = vec![];
    write_frame(&mut bytes, br#"{"command":"status"}"#)?;
    assert_eq!(
        read_frame(&mut Cursor::new(bytes))?.unwrap(),
        br#"{"command":"status"}"#
    );
    assert!(read_frame(&mut Cursor::new(vec![]))?.is_none());
    assert!(read_frame(&mut Cursor::new(vec![1, 2])).is_err());
    assert!(read_frame(&mut Cursor::new((MAX_MESSAGE as u32 + 1).to_le_bytes())).is_err());
    assert!(read_frame(&mut Cursor::new(vec![5, 0, 0, 0, 1])).is_err());
    assert!(serde_json::from_str::<CollectorMessage>(
        r#"{"command":"status","file_path":"secret"}"#
    )
    .is_err());
    Ok(())
}
#[test]
fn concurrent_hosts_cannot_exceed_inbox_capacity_and_released_locks_recover() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let directory = temp.path().join("library");
    let inbox = directory.join("collector-inbox");
    std::fs::create_dir_all(&inbox)?;
    let path = temp.path().join("download.png");
    image::RgbImage::new(2, 3).save(&path)?;
    // Existing records count toward the cap, without needing 511 durable writes.
    for i in 0..511 {
        std::fs::write(inbox.join(format!("pending-{i}.json")), b"{}")?;
    }
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
    let handles: Vec<_> = (0..2)
        .map(|_| {
            let directory = directory.clone();
            let req = request(&path);
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                enqueue(&directory, req)
            })
        })
        .collect();
    barrier.wait();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(results
        .iter()
        .find_map(|r| r.as_ref().err())
        .unwrap()
        .to_string()
        .contains("受信待ち"));
    assert_eq!(std::fs::read_dir(&inbox)?.count(), 512);
    std::fs::remove_file(inbox.join("pending-0.json"))?;
    let held = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(directory.join("collector-inbox.lock"))?;
    held.lock()?;
    assert!(enqueue(&directory, request(&path))
        .unwrap_err()
        .to_string()
        .contains("混雑"));
    drop(held);
    enqueue(&directory, request(&path))?;
    assert_eq!(std::fs::read_dir(&inbox)?.count(), 512);
    Ok(())
}
#[tokio::test]
async fn queued_capture_restarts_imports_once_and_preserves_original_bytes() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let directory = temp.path().join("library");
    let path = temp.path().join("download.png");
    image::RgbImage::new(20, 30).save(&path)?;
    let bytes = std::fs::read(&path)?;
    let req = request(&path);
    enqueue(&directory, req.clone())?;
    enqueue(&directory, req.clone())?;
    assert_eq!(
        std::fs::read_dir(directory.join("collector-inbox"))?.count(),
        1
    );
    let cat = Catalog::open(&directory).await?;
    let batch = cat.process_collector().await?;
    assert_eq!(batch.paths.len(), 1);
    assert!(batch.warnings.is_empty());
    let entry = cat.collector_entries(None, 0).await?.items.remove(0);
    let id = entry.asset_id.unwrap();
    assert_eq!(
        entry.page_url.as_deref(),
        Some("https://example.test/gallery")
    );
    assert_eq!(cat.asset(&id).await?.name, "収集した画像😀.png");
    cat.update(
        id.clone(),
        "編集した名前".into(),
        "保持タグ".into(),
        "メモ".into(),
        4,
    )
    .await?;
    enqueue(&directory, req)?;
    assert!(cat.process_collector().await?.paths.is_empty());
    assert_eq!(cat.query("".into(), 0, None).await?.total, 1);
    assert_eq!(cat.asset(&id).await?.tags, "保持タグ");
    assert_eq!(cat.collector_entries(Some(&id), 0).await?.total, 1);
    cat.db.close().await;
    let reopened = Catalog::open(&directory).await?;
    assert_eq!(reopened.collector_entries(Some(&id), 0).await?.total, 1);
    assert_eq!(std::fs::read(path)?, bytes);
    Ok(())
}
#[tokio::test]
async fn changed_file_requires_explicit_retry_and_can_recover_after_another_restart() -> Result<()>
{
    let temp = tempfile::tempdir()?;
    let directory = temp.path().join("library");
    let path = temp.path().join("download.png");
    image::RgbImage::new(20, 30).save(&path)?;
    let req = request(&path);
    enqueue(&directory, req.clone())?;
    image::RgbImage::new(40, 50).save(&path)?;
    let bytes = std::fs::read(&path)?;
    let cat = Catalog::open(&directory).await?;
    assert!(cat.process_collector().await?.paths.is_empty());
    assert!(cat.collector_entries(None, 0).await?.items[0]
        .error
        .as_deref()
        .unwrap()
        .contains("変更"));
    assert_eq!(cat.query("".into(), 0, None).await?.total, 0);
    cat.retry_collector(&req.id).await?;
    cat.db.close().await;
    let reopened = Catalog::open(&directory).await?;
    assert_eq!(reopened.process_collector().await?.paths.len(), 1);
    assert!(reopened.collector_entries(None, 0).await?.items[0]
        .error
        .is_none());
    assert_eq!(std::fs::read(path)?, bytes);
    Ok(())
}
#[tokio::test]
async fn interrupted_discard_finishes_after_restart_with_or_without_the_inbox_file() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let directory = temp.path().join("library");
    let path = temp.path().join("download.png");
    image::RgbImage::new(2, 3).save(&path)?;
    let bytes = std::fs::read(&path)?;
    let requests = [request(&path), request(&path)];
    for req in &requests {
        enqueue(&directory, req.clone())?;
    }
    std::fs::remove_file(&path)?;
    let cat = Catalog::open(&directory).await?;
    assert!(cat.process_collector().await?.paths.is_empty());
    assert_eq!(cat.collector_entries(None, 0).await?.total, 2);
    // Both interruption boundaries: after intent, and after inbox removal.
    sqlx::query("UPDATE collector_imports SET error=?")
        .bind("\u{1}collector-discarded")
        .execute(&cat.db)
        .await?;
    std::fs::remove_file(
        directory
            .join("collector-inbox")
            .join(format!("{}.json", requests[1].id)),
    )?;
    std::fs::write(&path, &bytes)?;
    assert_eq!(cat.collector_entries(None, 0).await?.total, 0);
    assert!(cat.retry_collector(&requests[0].id).await.is_err());
    cat.db.close().await;
    let reopened = Catalog::open(&directory).await?;
    assert!(reopened.process_collector().await?.paths.is_empty());
    assert_eq!(reopened.query("".into(), 0, None).await?.total, 0);
    let remaining: i64 = sqlx::query_scalar("SELECT count(*) FROM collector_imports")
        .fetch_one(&reopened.db)
        .await?;
    assert_eq!(remaining, 0);
    assert_eq!(
        std::fs::read_dir(directory.join("collector-inbox"))?.count(),
        0
    );
    assert_eq!(std::fs::read(&path)?, bytes);
    Ok(())
}
#[tokio::test]
async fn invalid_messages_and_discarded_failures_never_change_originals() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let directory = temp.path().join("library");
    let path = temp.path().join("download.png");
    image::RgbImage::new(20, 30).save(&path)?;
    for url in [
        "file:///C:/private.png",
        "javascript:alert(1)",
        "https://user:password@example.test/image",
    ] {
        let mut req = request(&path);
        req.page_url = Some(url.into());
        assert!(enqueue(&directory, req).is_err());
    }
    let mut req = request(&path);
    req.id = "../../outside".into();
    assert!(enqueue(&directory, req).is_err());
    let req = request(&path);
    enqueue(&directory, req.clone())?;
    std::fs::remove_file(&path)?;
    let cat = Catalog::open(&directory).await?;
    cat.process_collector().await?;
    assert!(cat.collector_entries(None, 0).await?.items[0]
        .error
        .is_some());
    cat.discard_collector(&req.id).await?;
    assert_eq!(cat.collector_entries(None, 0).await?.total, 0);
    assert!(cat.process_collector().await?.paths.is_empty());
    Ok(())
}

#[tokio::test]
async fn relink_merges_capture_sources_and_path_reuse_keeps_them_with_the_physical_image(
) -> Result<()> {
    use catalog::{
        linking::LinkChoice,
        operations::{OperationRequest, OperationState},
    };
    let temp = tempfile::tempdir()?;
    let directory = temp.path().join("library");
    let first = temp.path().join("first.png");
    let second = temp.path().join("second.png");
    image::RgbImage::new(20, 30).save(&first)?;
    image::RgbImage::new(40, 50).save(&second)?;
    let a = request(&first);
    let b = request(&second);
    enqueue(&directory, a.clone())?;
    enqueue(&directory, b.clone())?;
    let cat = Catalog::open(&directory).await?;
    cat.process_collector().await?;
    cat.rescan().await?;
    let entries = cat.collector_entries(None, 0).await?.items;
    let old_id = entries
        .iter()
        .find(|e| e.id == a.id)
        .unwrap()
        .asset_id
        .clone()
        .unwrap();
    std::fs::remove_file(&first)?;
    let plan = cat
        .plan_operation(OperationRequest::Relink {
            asset_id: old_id.clone(),
            path: second.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    assert_eq!(cat.collector_entries(Some(&old_id), 0).await?.total, 2);
    let bytes = std::fs::read(&second)?;
    let moved = temp.path().join("moved.png");
    std::fs::rename(&second, &moved)?;
    cat.rescan().await?;
    image::RgbImage::new(60, 70).save(&second)?;
    let c = request(&second);
    enqueue(&directory, c.clone())?;
    cat.process_collector().await?;
    cat.rescan().await?;
    let review = cat.link_reviews(0).await?.items.remove(0);
    cat.resolve_link_review(review, LinkChoice::UseReplacement)
        .await?;
    let chosen = cat.collector_entries(Some(&old_id), 0).await?;
    assert_eq!(chosen.total, 1);
    assert_eq!(chosen.items[0].id, c.id);
    let previous = cat
        .query("".into(), 0, None)
        .await?
        .items
        .into_iter()
        .find(|a| a.path.ends_with("moved.png"))
        .unwrap();
    assert_eq!(cat.collector_entries(Some(&previous.id), 0).await?.total, 2);
    assert_eq!(std::fs::read(moved)?, bytes);
    Ok(())
}
