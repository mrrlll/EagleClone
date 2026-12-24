use anyhow::Result;
use catalog::{
    jobs::{JobManager, JobRequest, JobState},
    search::{Filter, SearchRequest},
    selection::Selection,
    Catalog, MediaKind,
};
use std::{path::Path, sync::Arc, time::Duration};

#[tokio::test]
async fn html_registration_search_and_watch_leave_thumbnails_empty() -> Result<()> {
    let root = tempfile::tempdir()?;
    let source = root.path().join("sources");
    std::fs::create_dir(&source)?;
    let catalog = Arc::new(Catalog::open(&root.path().join("library")).await?);
    catalog
        .register(vec![source.to_string_lossy().into_owned()])
        .await?;
    for name in ["one.HTML", "two.HtM", "three.xhtml", "four.html.exe"] {
        std::fs::write(source.join(name), b"<p>content-only-marker</p>")?;
    }
    image::RgbaImage::new(10, 10).save(source.join("image.png"))?;
    let jobs = JobManager::new(catalog.clone());
    let id = jobs.submit(JobRequest::Rescan)?;
    let finished = tokio::time::timeout(Duration::from_secs(30), async {
        loop {
            let job = jobs.list().into_iter().find(|job| job.id == id).unwrap();
            if job.state.terminal() {
                break job;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await?;
    assert_eq!(finished.state, JobState::Completed);
    assert_eq!((finished.done, finished.total), (4, 4));

    async fn count(catalog: &Catalog, filter: Filter) -> Result<i64> {
        Ok(catalog
            .search(SearchRequest {
                filter,
                ..Default::default()
            })
            .await?
            .total)
    }
    let html = Filter::Kinds {
        values: vec![MediaKind::Html],
    };
    assert_eq!(count(&catalog, html.clone()).await?, 2);
    assert_eq!(
        count(
            &catalog,
            Filter::Kinds {
                values: vec![MediaKind::Image]
            }
        )
        .await?,
        1
    );
    assert_eq!(
        count(
            &catalog,
            Filter::Not {
                rule: Box::new(html.clone())
            }
        )
        .await?,
        1
    );
    assert_eq!(
        count(&catalog, Filter::Width { min: 0, max: 100 }).await?,
        1
    );
    assert_eq!(
        catalog
            .query("content-only-marker".into(), 0, None)
            .await?
            .total,
        0
    );
    let page = catalog
        .search(SearchRequest {
            filter: html,
            ..Default::default()
        })
        .await?;
    let recover_id = page.items[0].id.clone();
    for asset in page.items {
        assert_eq!(asset.kind, MediaKind::Html);
        assert_eq!((asset.width, asset.height, asset.thumbnail), (0, 0, None));
        assert!(catalog
            .preview_page_info(&asset.id, false, 0)
            .await
            .is_err());
        assert!(catalog::documents::opens_in_viewer_window(Path::new(
            &asset.path
        )));
        jobs.prioritize(vec![asset.id]).await?;
    }
    assert_eq!(jobs.list().len(), 1);

    let _watch = catalog::watch::start(jobs)?;
    let added = source.join("later.hTm");
    std::fs::write(added, b"<!doctype html><title>late</title>")?;
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Some(asset) = catalog
                .query("later.hTm".into(), 0, None)
                .await
                .unwrap()
                .items
                .first()
            {
                assert_eq!(asset.kind, MediaKind::Html);
                assert_eq!(asset.thumbnail, None);
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await?;

    let data = catalog.directory.join("html-works").join(&recover_id);
    std::fs::create_dir_all(&data)?;
    std::fs::write(data.join("approval.json"), b"synthetic")?;
    let selection = Selection::Ids {
        ids: vec![recover_id],
    };
    catalog.trash_selection(selection.clone()).await?;
    assert!(data.exists());
    assert_eq!(catalog.purge_selection(selection).await?, 1);
    assert!(!data.exists());
    std::fs::create_dir_all(&data)?;
    catalog.recover_purged_html_data().await?;
    assert!(!data.exists());
    Ok(())
}
