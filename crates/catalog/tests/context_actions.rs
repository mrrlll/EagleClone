use anyhow::Result;
use catalog::{Catalog,selection::Selection};
#[tokio::test]
async fn folder_creation_is_scoped_and_paths_match_selection()->Result<()> {
 let dir=tempfile::tempdir()?;let root=dir.path().join("root");std::fs::create_dir(&root)?;
 for name in ["a.png","b.png"] {image::RgbaImage::from_pixel(2,2,image::Rgba([20,40,60,255])).save(root.join(name))?;}
 let cat=Catalog::open(&dir.path().join("library")).await?;cat.register(vec![root.to_string_lossy().into()]).await?;
 let created=cat.create_subfolder(root.to_string_lossy().into(),"新しいサブフォルダ".into()).await?;assert!(std::path::Path::new(&created.path).is_dir());
 assert!(cat.create_subfolder(root.to_string_lossy().into(),"../escape".into()).await.is_err());
 assert!(cat.create_subfolder(root.to_string_lossy().into(),"新しいサブフォルダ".into()).await.is_err());
 assert!(cat.create_subfolder(dir.path().to_string_lossy().into(),"outside".into()).await.is_err());
 let assets=cat.query("".into(),0,None).await?.items;
 let paths=cat.selection_paths(Selection::Ids{filter:None,ids:vec![assets[1].id.clone()]}).await?;assert_eq!(paths,assets[1].path);assert!(root.join("a.png").exists());assert!(root.join("b.png").exists());Ok(())
}

#[tokio::test]
async fn numbered_subfolders_reserve_distinct_names_already_used_by_files() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("root");
    std::fs::create_dir(&root)?;
    let name = "新しいフォルダー";
    std::fs::write(root.join(name), b"untouched")?;
    let cat = Catalog::open(&dir.path().join("library")).await?;
    let root_path = root.to_string_lossy().into_owned();
    cat.register(vec![root_path.clone()]).await?;
    let create = || cat.create_subfolder_with_numbering(root_path.clone(), name.into(), true);
    let (a, b) = tokio::try_join!(create(), create())?;
    let mut actual = [a.name, b.name];
    actual.sort();
    assert_eq!(actual, [format!("{name} (2)"), format!("{name} (3)")]);
    assert!(std::path::Path::new(&a.path).is_dir());
    assert!(std::path::Path::new(&b.path).is_dir());
    assert_eq!(std::fs::read(root.join(name))?, b"untouched");
    Ok(())
}
