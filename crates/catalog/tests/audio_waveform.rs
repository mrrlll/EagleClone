use anyhow::Result;
use catalog::{Catalog, MediaKind};
use std::path::Path;

/// A mono 16-bit WAV: silence for the first half, a tone for the second.
fn wav(path: &Path) -> Result<Vec<u8>> {
    let rate = 8000u32;
    let count = rate * 2;
    let mut bytes = Vec::new();
    bytes.extend(b"RIFF");
    bytes.extend((36 + count * 2).to_le_bytes());
    bytes.extend(b"WAVEfmt ");
    bytes.extend(16u32.to_le_bytes());
    bytes.extend(1u16.to_le_bytes());
    bytes.extend(1u16.to_le_bytes());
    bytes.extend(rate.to_le_bytes());
    bytes.extend((rate * 2).to_le_bytes());
    bytes.extend(2u16.to_le_bytes());
    bytes.extend(16u16.to_le_bytes());
    bytes.extend(b"data");
    bytes.extend((count * 2).to_le_bytes());
    for i in 0..count {
        let value = if i < count / 2 {
            0.
        } else {
            8000. * (i as f64 * 440. * std::f64::consts::TAU / rate as f64).sin()
        };
        bytes.extend((value as i16).to_le_bytes());
    }
    std::fs::write(path, &bytes)?;
    Ok(bytes)
}

#[tokio::test]
async fn sounds_without_artwork_get_a_waveform_thumbnail_and_peaks() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("sources");
    std::fs::create_dir(&root)?;
    let path = root.join("半分だけ鳴る.wav");
    let original = wav(&path)?;
    let catalog = Catalog::open(&dir.path().join("library")).await?;
    catalog
        .register(vec![root.to_string_lossy().into()])
        .await?;
    let audio = catalog.query("".into(), 0, None).await?.items.remove(0);
    assert_eq!(audio.kind, MediaKind::Audio);

    // The tile: bars across the width, flat (silent) on the left.
    let tile = image::open(audio.thumbnail.as_ref().unwrap())?.to_rgb8();
    let bar = |x: u32, y: u32| tile.get_pixel(x, y).0[2] > 150;
    assert!((380..460).any(|x| bar(x, 180)), "loud half reaches up");
    assert!(!(60..200).any(|x| bar(x, 220)), "silent half stays flat");

    // The player's peaks, from the cache the second time.
    let peaks = catalog.audio_waveform(&audio.id).await?;
    assert_eq!(peaks.len(), 100);
    assert!(peaks[..45].iter().all(|p| *p == 0));
    assert!(peaks[55..].iter().all(|p| *p > 200));
    assert_eq!(peaks.iter().max(), Some(&255));
    let cached: Vec<_> = std::fs::read_dir(dir.path().join("library"))?
        .flatten()
        .flat_map(|e| std::fs::read_dir(e.path()).into_iter().flatten().flatten())
        .filter(|e| e.file_name().to_string_lossy().ends_with(".waveform"))
        .collect();
    assert_eq!(cached.len(), 1);
    assert_eq!(catalog.audio_waveform(&audio.id).await?, peaks);
    assert!(catalog.cache_stats().await?.files >= 2);
    assert_eq!(std::fs::read(&path)?, original);
    Ok(())
}

#[tokio::test]
async fn upgrading_forgets_audio_thumbnails_only() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let root = dir.path().join("sources");
    std::fs::create_dir(&root)?;
    wav(&root.join("音.wav"))?;
    image::RgbImage::from_pixel(4, 4, image::Rgb([200, 10, 10])).save(root.join("絵.png"))?;
    let library = dir.path().join("library");
    let catalog = Catalog::open(&library).await?;
    catalog
        .register(vec![root.to_string_lossy().into()])
        .await?;
    let items = catalog.query("".into(), 0, None).await?.items;
    let image = items
        .iter()
        .find(|a| a.kind == MediaKind::Image)
        .unwrap()
        .clone();
    let audio = items
        .iter()
        .find(|a| a.kind == MediaKind::Audio)
        .unwrap()
        .clone();
    assert!(audio.thumbnail.is_some() && image.thumbnail.is_some());
    // Back to the previous version, as a library from before the waveform.
    sqlx::raw_sql("PRAGMA user_version=22;")
        .execute(&catalog.db)
        .await?;
    catalog.db.close().await;
    let catalog = Catalog::open(&library).await?;
    assert_eq!(catalog.asset(&audio.id).await?.thumbnail, None);
    assert_eq!(catalog.asset(&image.id).await?.thumbnail, image.thumbnail);
    let tracked: Vec<String> = sqlx::query_scalar("SELECT path FROM cache_files")
        .fetch_all(&catalog.db)
        .await?;
    assert!(!tracked.contains(audio.thumbnail.as_ref().unwrap()));
    assert!(tracked.contains(image.thumbnail.as_ref().unwrap()));
    // The next upkeep removes the old file; the asset and its source stay.
    catalog.maintain_cache(u64::MAX).await?;
    assert!(!Path::new(audio.thumbnail.as_ref().unwrap()).exists());
    assert!(!catalog.asset(&audio.id).await?.missing);
    Ok(())
}
