//! Bounded history for the original files modified by the document editor.
use anyhow::{ensure, Context, Result};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub(crate) static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const RECENT: usize = 5;
const DAILY: usize = 7;
const LIMIT: u64 = 256 * 1024 * 1024;
const DAY_NS: u128 = 86_400_000_000_000;

#[derive(serde::Serialize, ts_rs::TS)]
pub struct DocumentBackup {
    pub version: String,
    pub created_ms: f64,
    pub bytes: u64,
    pub daily: bool,
}

struct Backup {
    asset: String,
    path: PathBuf,
    version: String,
    created_ns: u128,
    anchor: bool,
    bytes: u64,
}

fn collect(folder: &Path) -> Result<Vec<Backup>> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(error) => return Err(error.into()),
    };
    let mut backups = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(asset) = name.get(..36).filter(|id| Uuid::parse_str(id).is_ok()) else {
            continue;
        };
        let Some(suffix) = name.get(36..).and_then(|rest| rest.strip_prefix('-')) else {
            continue;
        };
        if !entry.file_type()?.is_file() {
            continue;
        }
        if let Some(nonce) = suffix.strip_suffix(".partial") {
            if Uuid::parse_str(nonce).is_ok() {
                fs::remove_file(entry.path())?;
                continue;
            }
        }
        let metadata = entry.metadata()?;
        let timestamp = suffix
            .get(1..)
            .and_then(|suffix| suffix.strip_suffix(".bak"))
            .and_then(|suffix| suffix.parse::<u128>().ok());
        let (created_ns, anchor) = match (suffix.as_bytes().first(), timestamp) {
            (Some(b'd'), Some(time)) => (time, true),
            (Some(b'v'), Some(time)) => (time, false),
            _ => (
                metadata
                    .modified()?
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos(),
                true, // The old single-generation copies remain usable.
            ),
        };
        backups.push(Backup {
            asset: asset.into(),
            path: entry.path(),
            version: name.into(),
            created_ns,
            anchor,
            bytes: metadata.len(),
        });
    }
    backups.sort_by(|a, b| {
        a.created_ns
            .cmp(&b.created_ns)
            .then_with(|| a.version.cmp(&b.version))
    });
    Ok(backups)
}

/// Each date's earliest snapshot is the state before the first save on that date.
fn daily_versions(backups: &[Backup]) -> HashSet<&str> {
    let mut seen = HashSet::<(&str, u128)>::new();
    let mut by_asset = HashMap::<&str, Vec<&Backup>>::new();
    for backup in backups.iter().filter(|backup| backup.anchor) {
        if seen.insert((&backup.asset, backup.created_ns / DAY_NS)) {
            by_asset.entry(&backup.asset).or_default().push(backup);
        }
    }
    let mut retained = HashSet::new();
    for versions in by_asset.values() {
        retained.extend(
            versions
                .iter()
                .rev()
                .take(DAILY)
                .map(|backup| backup.version.as_str()),
        );
    }
    retained
}

fn retention(backups: &[Backup], protect: &str, limit: u64) -> Result<()> {
    let daily = daily_versions(backups);
    let mut recent = HashMap::<&str, usize>::new();
    let mut kept = Vec::new();
    let mut total = 0u64;
    for backup in backups.iter().rev() {
        let count = recent.entry(&backup.asset).or_default();
        *count += 1;
        if *count <= RECENT || daily.contains(backup.version.as_str()) || backup.version == protect
        {
            kept.push(backup);
            total = total.saturating_add(backup.bytes);
        } else {
            fs::remove_file(&backup.path)?;
        }
    }
    // Oldest ordinary snapshots go first. Preserve the newly published
    // rollback copy and keep daily anchors as long as the shared budget permits.
    kept.sort_by_key(|backup| (daily.contains(backup.version.as_str()), backup.created_ns));
    for backup in kept {
        if total <= limit {
            break;
        }
        if backup.version == protect {
            continue;
        }
        fs::remove_file(&backup.path)?;
        total = total.saturating_sub(backup.bytes);
    }
    ensure!(total <= limit, "文書の控えを保存する容量が足りません");
    Ok(())
}

pub(crate) fn publish(folder: &Path, id: &str, bytes: &[u8]) -> Result<()> {
    publish_at(
        folder,
        id,
        bytes,
        SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos(),
        LIMIT,
    )
}

fn publish_at(folder: &Path, id: &str, bytes: &[u8], created_ns: u128, limit: u64) -> Result<()> {
    ensure!(
        Uuid::parse_str(id).is_ok(),
        "文書の識別子が正しくありません"
    );
    ensure!(
        (bytes.len() as u64) <= limit,
        "文書の控えを保存する容量が足りません"
    );
    fs::create_dir_all(folder)?;
    let mut backups = collect(folder)?;
    let first_of_day = !backups
        .iter()
        .any(|backup| backup.asset == id && backup.created_ns / DAY_NS == created_ns / DAY_NS);
    let prefix = if first_of_day { 'd' } else { 'v' };
    let version = format!("{id}-{prefix}{created_ns:020}.bak");
    let path = folder.join(&version);
    let partial = folder.join(format!("{id}-{}.partial", Uuid::new_v4()));
    let saved = (|| -> Result<()> {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&partial)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        ensure!(
            !path.exists(),
            "同じ時刻の控えがあります。再試行してください"
        );
        fs::rename(&partial, &path)?;
        backups.push(Backup {
            asset: id.to_owned(),
            path,
            version: version.clone(),
            created_ns,
            anchor: first_of_day,
            bytes: bytes.len() as u64,
        });
        backups.sort_by(|a, b| {
            a.created_ns
                .cmp(&b.created_ns)
                .then_with(|| a.version.cmp(&b.version))
        });
        retention(&backups, &version, limit)
    })();
    if saved.is_err() {
        // A failed temporary write must never be presented as a version.
        let _ = fs::remove_file(partial);
    }
    saved.context("文書の控えを作れませんでした")
}

pub(crate) fn list(folder: &Path, id: &str) -> Result<Vec<DocumentBackup>> {
    let backups = collect(folder)?;
    let daily = daily_versions(&backups);
    Ok(backups
        .iter()
        .rev()
        .filter(|backup| backup.asset == id)
        .map(|backup| DocumentBackup {
            version: backup.version.clone(),
            bytes: backup.bytes,
            created_ms: backup.created_ns as f64 / 1_000_000.,
            daily: daily.contains(backup.version.as_str()),
        })
        .collect())
}

pub(crate) fn read(folder: &Path, id: &str, version: &str) -> Result<Vec<u8>> {
    let backup = collect(folder)?
        .into_iter()
        .find(|backup| backup.asset == id && backup.version == version)
        .context("指定した文書の控えが見つかりません")?;
    Ok(fs::read(backup.path)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retains_recent_versions_daily_anchors_and_shared_budget() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let a = Uuid::new_v4().to_string();
        let b = Uuid::new_v4().to_string();
        for day in 0..8 {
            for edit in 1..=8 {
                let payload = [(day * 10 + edit) as u8];
                publish_at(dir.path(), &a, &payload, day * DAY_NS + edit, 256)?;
            }
        }
        let versions = list(dir.path(), &a)?;
        assert_eq!(versions.len(), RECENT + DAILY);
        assert_eq!(
            versions.iter().filter(|version| version.daily).count(),
            DAILY
        );
        assert_eq!(
            read(dir.path(), &a, &versions.last().unwrap().version)?,
            [11]
        );
        publish_at(dir.path(), &b, &[42; 3], 9 * DAY_NS, 7)?;
        let entries = collect(dir.path())?;
        assert!(entries.iter().map(|entry| entry.bytes).sum::<u64>() <= 7);
        let latest = list(dir.path(), &b)?;
        assert_eq!(read(dir.path(), &b, &latest[0].version)?, [42; 3]);
        assert!(read(dir.path(), &a, &latest[0].version).is_err());
        assert!(read(dir.path(), &a, "../outside").is_err());
        Ok(())
    }
}
