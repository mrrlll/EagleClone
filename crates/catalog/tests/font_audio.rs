use anyhow::Result;
use catalog::{Catalog,MediaKind};
#[tokio::test]
async fn font_and_audio_are_indexed_and_served_without_modifying_sources()->Result<()>{
 let dir=tempfile::tempdir()?;let root=dir.path().join("sources");std::fs::create_dir(&root)?;
 let font=root.join("書体.ttf");std::fs::copy(std::path::Path::new("C:/Windows/Fonts/arial.ttf"),&font)?;
 let path=root.join("音声.wav");let mut wav=Vec::new();let count=16000u32;let length=count*2;
 wav.extend(b"RIFF");wav.extend((36+length).to_le_bytes());wav.extend(b"WAVEfmt ");wav.extend(16u32.to_le_bytes());wav.extend(1u16.to_le_bytes());wav.extend(1u16.to_le_bytes());wav.extend(8000u32.to_le_bytes());wav.extend(16000u32.to_le_bytes());wav.extend(2u16.to_le_bytes());wav.extend(16u16.to_le_bytes());wav.extend(b"data");wav.extend(length.to_le_bytes());wav.resize(44+length as usize,0);std::fs::write(&path,&wav)?;
 let original_font=std::fs::read(&font)?;
 let catalog=Catalog::open(&dir.path().join("library")).await?;catalog.register(vec![root.to_string_lossy().into()]).await?;
 let items=catalog.query("".into(),0,None).await?.items;assert_eq!(items.len(),2);
 let font=items.iter().find(|item|item.kind==MediaKind::Font).unwrap();assert!(font.thumbnail.is_some());let details=catalog.font_info(&font.id).await?;assert!(!details.family.is_empty());assert!(details.glyphs.contains('A'));
 let pixels=image::open(font.thumbnail.as_ref().unwrap())?.to_rgb8();assert!(pixels.pixels().filter(|p|p.0.iter().all(|n|*n<150)).count()>1000);
 let response=catalog.read_media(&font.id,false,None).await?;assert_eq!(response.content_type,"font/ttf");assert_eq!(response.data,original_font);
 let audio=items.iter().find(|item|item.kind==MediaKind::Audio).unwrap();assert!(audio.thumbnail.is_some());let details=catalog.audio_info(&audio.id).await?;assert_eq!(details.sample_rate,8000);assert!(details.duration_ms.unwrap()>1900.);
 let response=catalog.read_media(&audio.id,false,Some("bytes=0-43".into())).await?;assert_eq!(response.status,206);assert_eq!(response.content_type,"audio/wav");assert_eq!(response.data,wav[..44]);
 assert_eq!(std::fs::read(&path)?,wav);Ok(())
}
