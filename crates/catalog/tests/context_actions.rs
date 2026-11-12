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
 let paths=cat.selection_paths(Selection::Ids{ids:vec![assets[1].id.clone()]}).await?;assert_eq!(paths,assets[1].path);assert!(root.join("a.png").exists());assert!(root.join("b.png").exists());Ok(())
}
