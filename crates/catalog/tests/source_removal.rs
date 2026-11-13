use anyhow::Result;
use catalog::{collections::Collection, Catalog};
use std::path::Path;

fn png(path: &Path) {
    image::RgbImage::new(16, 12).save(path).unwrap();
}

#[tokio::test]
async fn removing_a_source_takes_its_files_out_but_leaves_the_disk_alone() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let parent = dir.path().join("親");
    let child = parent.join("子");
    let other = dir.path().join("別");
    std::fs::create_dir_all(&child)?;
    std::fs::create_dir_all(&other)?;
    png(&parent.join("親の画像.png"));
    png(&child.join("子の画像.png"));
    png(&other.join("別の画像.png"));
    // A folder whose name starts like the source must not be caught by it.
    let lookalike = dir.path().join("親2");
    std::fs::create_dir_all(&lookalike)?;
    png(&lookalike.join("似た名前.png"));
    let cat = Catalog::open(&dir.path().join("library")).await?;
    cat.register(vec![
        child.to_string_lossy().into(),
        other.to_string_lossy().into(),
        lookalike.to_string_lossy().into(),
    ])
    .await?;
    let sources: Vec<String> = cat.sources().await?.into_iter().map(|s| s.path).collect();
    let source_of = |dir: &Path| {
        let canonical = dir.canonicalize().unwrap().to_string_lossy().to_string();
        sources.iter().find(|s| **s == canonical).unwrap().clone()
    };
    let child_source = source_of(&child);
    let page = cat.query("".into(), 0, None).await?;
    assert_eq!(page.total, 3);
    let asset = page.items.iter().find(|a| a.name == "子の画像.png").unwrap();
    cat.update(asset.id.clone(), asset.name.clone(), "残らないタグ".into(), "メモ".into(), 4)
        .await?;
    let board = cat
        .save_collection(Collection {
            id: String::new(),
            name: "ボード".into(),
            parent_id: None,
            filter: None,
        })
        .await?;
    cat.assign_collection(board.id.clone(), vec![asset.id.clone()], false)
        .await?;
    let thumbnail = asset.thumbnail.clone().unwrap();
    assert!(Path::new(&thumbnail).exists());

    let plan = cat.source_removal(&child_source).await?;
    assert_eq!((plan.assets, plan.covered_by), (1, None));
    assert_eq!(cat.remove_source(&child_source).await?, 1);

    // Out of the library with its tags, memberships and thumbnail…
    let names: Vec<String> = cat
        .query("".into(), 0, None)
        .await?
        .items
        .into_iter()
        .map(|a| a.name)
        .collect();
    assert!(!names.contains(&"子の画像.png".to_string()), "{names:?}");
    assert!(names.contains(&"似た名前.png".to_string()));
    assert_eq!(cat.sources().await?.len(), 2);
    assert!(cat.asset(&asset.id).await.is_err());
    assert!(!Path::new(&thumbnail).exists());
    let counts = cat.collection_counts().await?;
    assert!(counts.iter().all(|c| c.id != board.id || c.count == 0), "{counts:?}");
    assert!(cat.query("残らないタグ".into(), 0, None).await?.items.is_empty());
    // …but never off the disk.
    assert!(child.join("子の画像.png").exists());
    assert!(cat.remove_source(&child_source).await.is_err(), "already removed");

    // Registering again brings the file back fresh.
    cat.register(vec![child.to_string_lossy().into()]).await?;
    let back = cat.query("子の画像".into(), 0, None).await?;
    assert_eq!(back.total, 1);
    assert_eq!(back.items[0].tags, "");

    // A child source inside a registered parent: its files stay registered.
    cat.register(vec![parent.to_string_lossy().into()]).await?;
    let sources: Vec<String> = cat.sources().await?.into_iter().map(|s| s.path).collect();
    let child_source = sources
        .iter()
        .find(|s| s.ends_with("子"))
        .unwrap()
        .clone();
    let plan = cat.source_removal(&child_source).await?;
    assert_eq!(plan.assets, 0);
    assert!(plan.covered_by.unwrap().ends_with("親"));
    assert_eq!(cat.remove_source(&child_source).await?, 0);
    assert_eq!(cat.query("子の画像".into(), 0, None).await?.total, 1);
    Ok(())
}
