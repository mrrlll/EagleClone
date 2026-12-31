use anyhow::Result;
use catalog::{
    capture,
    collections::Collection,
    operations::{OperationRequest, OperationState},
    search::{Filter, SearchRequest, Sort},
    selection::Selection,
    Catalog,
};
use image::{DynamicImage, RgbaImage};
use std::sync::Arc;

fn inbox() -> Filter {
    Filter::Inbox {}
}
async fn inbox_ids(cat: &Catalog) -> Result<Vec<String>> {
    Ok(cat
        .search(SearchRequest {
            filter: inbox(),
            sort: Sort::Imported,
            descending: true,
            ..Default::default()
        })
        .await?
        .items
        .into_iter()
        .map(|a| a.id)
        .collect())
}
fn ids(ids: &[&String]) -> Selection {
    Selection::Ids {
        filter: None,
        ids: ids.iter().map(|s| (*s).clone()).collect(),
    }
}

#[tokio::test]
async fn single_files_wait_in_imports_until_put_in_a_folder() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let loose = dir.path().join("一枚.png");
    let other = dir.path().join("二枚.png");
    let tree = dir.path().join("フォルダ");
    std::fs::create_dir(&tree)?;
    for path in [&loose, &other, &tree.join("中.png")] {
        RgbaImage::new(4, 4).save(path)?;
    }
    let cat = Catalog::open(&dir.path().join("data")).await?;
    // A dropped folder becomes a registered source, not an import.
    cat.register(vec![tree.to_string_lossy().into()]).await?;
    assert!(inbox_ids(&cat).await?.is_empty());
    cat.register(vec![loose.to_string_lossy().into()]).await?;
    std::thread::sleep(std::time::Duration::from_millis(5));
    cat.register(vec![other.to_string_lossy().into()]).await?;
    let arrived = inbox_ids(&cat).await?;
    assert_eq!(arrived.len(), 2);
    assert_eq!(cat.count(&inbox()).await?, 2);
    // Newest arrival first.
    assert_eq!(cat.asset(&arrived[0]).await?.name, "二枚.png");
    let (newest, oldest) = (arrived[0].clone(), arrived[1].clone());

    // Registering a file again does not bring it back once it has left.
    cat.leave_inbox(ids(&[&oldest])).await?;
    cat.register(vec![loose.to_string_lossy().into()]).await?;
    assert_eq!(inbox_ids(&cat).await?, vec![newest.clone()]);

    // Putting it in a folder sorts it out; taking it out again does not return it.
    let folder = cat
        .save_collection(Collection {
            id: String::new(),
            name: "整理先".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    cat.assign_selection(folder.id.clone(), ids(&[&newest]), false)
        .await?;
    assert!(inbox_ids(&cat).await?.is_empty());
    cat.assign_selection(folder.id, ids(&[&newest]), true)
        .await?;
    assert!(inbox_ids(&cat).await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn moving_into_a_registered_folder_sorts_an_import_but_renaming_does_not() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let loose = dir.path().join("取り込み.png");
    RgbaImage::new(4, 4).save(&loose)?;
    let destination = dir.path().join("整理先");
    std::fs::create_dir(&destination)?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    cat.register(vec![loose.to_string_lossy().into()]).await?;
    let id = inbox_ids(&cat).await?.remove(0);
    let plan = cat
        .plan_operation(OperationRequest::Rename {
            asset_id: id.clone(),
            filename: "名前を変えた.png".into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    assert_eq!(inbox_ids(&cat).await?, vec![id.clone()]);
    let plan = cat
        .plan_operation(OperationRequest::MoveSelection {
            selection: ids(&[&id]),
            directory: destination.to_string_lossy().into(),
        })
        .await?;
    assert_eq!(
        cat.execute_operation(&plan.id).await?.state,
        OperationState::Completed
    );
    assert!(destination.join("名前を変えた.png").exists());
    assert!(inbox_ids(&cat).await?.is_empty());
    Ok(())
}

#[tokio::test]
async fn saved_captures_arrive_in_imports() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cat = Catalog::open(&dir.path().join("data")).await?;
    let png = Arc::new(capture::encode_png(&DynamicImage::ImageRgba8(
        RgbaImage::new(3, 2),
    ))?);
    let saved = cat
        .save_capture_png(&dir.path().join("貼り付け.png"), png)
        .await?;
    assert_eq!(inbox_ids(&cat).await?, vec![saved.id]);
    Ok(())
}
