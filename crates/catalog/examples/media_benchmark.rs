//! Real registration/thumbnail benchmark using generated, deliberately simple PNGs.
use anyhow::{ensure, Result};
use catalog::{
    jobs::{JobManager, JobRequest, JobState},
    search::SearchRequest,
    Catalog,
};
use serde_json::json;
use std::{
    io::Write,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().collect();
    let root = PathBuf::from(
        args.get(1)
            .expect("media_benchmark <fixture directory> [count]"),
    );
    let count: usize = args
        .get(2)
        .map(|s| s.parse())
        .transpose()?
        .unwrap_or(10_000);
    ensure!(
        (1..=1_000_000).contains(&count),
        "count must be between 1 and 1000000"
    );
    let marker = root.join(".eagleclone-generated-fixture");
    ensure!(
        !root.exists() || marker.exists(),
        "既存フォルダにはfixtureを作成しません"
    );
    std::fs::create_dir_all(&root)?;
    std::fs::write(
        &marker,
        "EagleClone generated media benchmark; no user originals",
    )?;
    let originals = root.join("日本語📷画像");
    let make = originals.clone();
    let start = Instant::now();
    tokio::task::spawn_blocking(move || -> Result<()> {
        std::fs::create_dir_all(&make)?;
        let mut patterns = vec![];
        for color in 0..8u8 {
            let image = image::RgbImage::from_fn(320, 200, |x, y| {
                image::Rgb([30 + color * 25, (x % 200) as u8, (y % 200) as u8])
            });
            let mut cursor = std::io::Cursor::new(vec![]);
            image.write_to(&mut cursor, image::ImageFormat::Png)?;
            patterns.push(cursor.into_inner());
        }
        for i in 0..count {
            let directory = make.join(format!("撮影{:03}", i / 1000));
            std::fs::create_dir_all(&directory)?;
            let path = directory.join(format!("写真素材{i:06}.png"));
            let bytes = &patterns[i % patterns.len()];
            match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)
            {
                Ok(mut file) => file.write_all(bytes)?,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => ensure!(
                    std::fs::read(path)? == *bytes,
                    "fixtureの既存内容が変わっています"
                ),
                Err(error) => return Err(error.into()),
            }
        }
        Ok(())
    })
    .await??;
    let generation_secs = start.elapsed().as_secs_f64();
    eprintln!("Generated {count} originals in {generation_secs:.1}s");
    let cat = Arc::new(Catalog::open(&root.join("library")).await?);
    let previous_assets: i64 = sqlx::query_scalar("SELECT count(*) FROM assets")
        .fetch_one(&cat.db)
        .await?;
    let previous_cache = cat.cache_stats().await?.files;
    let jobs = JobManager::new(cat.clone());
    let start = Instant::now();
    let id = jobs.submit(JobRequest::Register {
        paths: vec![originals.to_string_lossy().into()],
    })?;
    let mut first_page_secs = None;
    let mut metadata_secs = None;
    let mut first_thumbnail_secs = None;
    let mut last_log = Instant::now();
    let terminal;
    loop {
        let info = jobs.list().into_iter().find(|j| j.id == id).unwrap();
        if first_page_secs.is_none() && info.done > 0 {
            let page = cat.search(SearchRequest::default()).await?;
            if !page.items.is_empty() {
                first_page_secs = Some(start.elapsed().as_secs_f64());
                jobs.prioritize(page.items.into_iter().map(|a| a.id).collect())
                    .await?;
            }
        }
        if metadata_secs.is_none() && info.state == JobState::Rendering {
            metadata_secs = Some(start.elapsed().as_secs_f64());
        }
        if last_log.elapsed() >= Duration::from_secs(2) {
            if first_thumbnail_secs.is_none() && cat.cache_stats().await?.files > 0 {
                first_thumbnail_secs = Some(start.elapsed().as_secs_f64());
            }
            eprintln!(
                "{:?}: {}/{} ({:.1}s)",
                info.state,
                info.done,
                info.total,
                start.elapsed().as_secs_f64()
            );
            last_log = Instant::now();
        }
        if info.state.terminal() {
            terminal = info;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let seconds = start.elapsed().as_secs_f64();
    let page = cat.search(SearchRequest::default()).await?;
    ensure!(page.total == count as i64, "登録件数が一致しません");
    ensure!(
        terminal.failure_count == 0,
        "画像処理で失敗: {:?}",
        terminal.failures
    );
    let stats = cat.cache_stats().await?;
    ensure!(stats.files == count as u32, "キャッシュ件数が一致しません");
    let report = json!({"scope":"real generated 320x200 PNG files, 8 repeating pixel patterns", "debug":cfg!(debug_assertions), "previous_assets":previous_assets,"previous_cache_files":previous_cache,"count":count,"fixture_generation_secs":generation_secs,"first_metadata_page_secs":first_page_secs,"first_thumbnail_observed_secs":first_thumbnail_secs,"metadata_phase_secs":metadata_secs,"registration_and_thumbnails_secs":seconds,"images_per_sec":count as f64 / seconds,"cache_files":stats.files,"cache_bytes":stats.bytes,"failures":terminal.failure_count});
    tokio::fs::write(
        root.join("registration.json"),
        serde_json::to_vec_pretty(&report)?,
    )
    .await?;
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}
