use crate::{search::asset_from_row, storage, Asset, Catalog};
use anyhow::{ensure, Result};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::{
    collections::HashMap,
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct DuplicateGroup {
    pub hash: String,
    pub items: Vec<Asset>,
}
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct DuplicateItem {
    pub hash: String,
    pub group_size: u32,
    pub asset: Asset,
}
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct DuplicatePage {
    pub total_items: u32,
    pub total_groups: u32,
    pub offset: u32,
    pub skipped: u32,
    pub items: Vec<DuplicateItem>,
}
pub(crate) fn result_page(groups: &[DuplicateGroup], offset: u32, skipped: u32) -> DuplicatePage {
    let total = groups.iter().map(|g| g.items.len()).sum::<usize>();
    let offset = (offset as usize).min(total);
    let mut skip = offset;
    let mut items = Vec::with_capacity(256);
    for group in groups {
        if skip >= group.items.len() {
            skip -= group.items.len();
            continue;
        }
        let remaining = 256 - items.len();
        items.extend(
            group
                .items
                .iter()
                .skip(skip)
                .take(remaining)
                .map(|asset| DuplicateItem {
                    hash: group.hash.clone(),
                    group_size: group.items.len() as u32,
                    asset: asset.clone(),
                }),
        );
        skip = 0;
        if items.len() == 256 {
            break;
        }
    }
    DuplicatePage {
        total_items: total as u32,
        total_groups: groups.len() as u32,
        offset: offset as u32,
        skipped,
        items,
    }
}
fn check_cancel(cancel: Option<&AtomicBool>) -> Result<()> {
    ensure!(
        !cancel.is_some_and(|c| c.load(Ordering::Relaxed)),
        crate::error::AppError::new(
            crate::error::ErrorCode::Cancelled,
            "重複検出をキャンセルしました"
        )
    );
    Ok(())
}
fn hash_reader(reader: &mut impl Read, cancel: Option<&AtomicBool>) -> Result<String> {
    let mut hasher = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        check_cancel(cancel)?;
        let n = reader.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}
pub fn digest(path: &std::path::Path) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let before = file.metadata()?;
    let hash = hash_reader(&mut file, None)?;
    let after = file.metadata()?;
    anyhow::ensure!(
        before.len() == after.len() && before.modified()? == after.modified()?,
        "計算中にファイルが変更されました"
    );
    Ok(hash)
}
#[derive(Clone, PartialEq)]
struct Snapshot {
    path: String,
    size: i64,
    modified: String,
    identity: Option<String>,
}
impl Snapshot {
    fn from_row(row: &sqlx::sqlite::SqliteRow) -> Self {
        Self {
            path: row.get("path"),
            size: row.get("size"),
            modified: row.get("modified"),
            identity: row.get("identity"),
        }
    }
    fn matches_metadata(&self, meta: &std::fs::Metadata) -> bool {
        meta.is_file()
            && meta.len() as i64 == self.size
            && meta
                .modified()
                .is_ok_and(|t| format!("{t:?}") == self.modified)
    }
    fn current(&self) -> bool {
        let path = Path::new(&self.path);
        !storage::is_recycle_path(path)
            && std::fs::canonicalize(path).is_ok_and(|p| p == path)
            && std::fs::metadata(path).is_ok_and(|m| self.matches_metadata(&m))
            && storage::identity(path) == self.identity
    }
    fn hash(&self, cancel: &AtomicBool) -> Result<String> {
        check_cancel(Some(cancel))?;
        let path = Path::new(&self.path);
        ensure!(
            !storage::is_recycle_path(path),
            "ごみ箱内のファイルは照合できません"
        );
        ensure!(
            self.current(),
            "登録後にファイルが変更されています。再走査してください"
        );
        let mut file = std::fs::File::open(path)?;
        #[cfg(windows)]
        let identity = storage::identity_file(&file);
        #[cfg(not(windows))]
        let identity = storage::identity(path);
        ensure!(
            identity == self.identity && self.matches_metadata(&file.metadata()?),
            "登録後にファイルが変更されています。再走査してください"
        );
        let hash = hash_reader(&mut file, Some(cancel))?;
        ensure!(
            self.matches_metadata(&file.metadata()?) && self.current(),
            "計算中にファイルが変更されました。再走査してください"
        );
        Ok(hash)
    }
}
pub(crate) enum DuplicateEvent {
    Progress { done: u32, total: u32 },
    Failure { path: String, message: String },
}
impl Catalog {
    pub async fn duplicates(&self) -> Result<Vec<DuplicateGroup>> {
        let mut failures = vec![];
        let result = self
            .scan_duplicates(Arc::new(AtomicBool::new(false)), |event| {
                if let DuplicateEvent::Failure { path, message } = event {
                    failures.push(format!("{path}: {message}"));
                }
            })
            .await?;
        ensure!(
            failures.is_empty(),
            "一部のファイルを照合できません: {}",
            failures.join("\n")
        );
        Ok(result)
    }
    pub(crate) async fn scan_duplicates(
        &self,
        cancel: Arc<AtomicBool>,
        mut progress: impl FnMut(DuplicateEvent),
    ) -> Result<Vec<DuplicateGroup>> {
        let rows=sqlx::query("SELECT * FROM assets WHERE missing=0 AND deleted_ms IS NULL AND size IN (SELECT size FROM assets WHERE missing=0 AND deleted_ms IS NULL GROUP BY size HAVING count(*)>1) ORDER BY size,id").fetch_all(&self.db).await?;
        let total = rows.len() as u32;
        progress(DuplicateEvent::Progress { done: 0, total });
        let mut groups = HashMap::<String, Vec<(String, Snapshot)>>::new();
        for (done, row) in rows.into_iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                return Ok(vec![]);
            }
            let snapshot = Snapshot::from_row(&row);
            let input = snapshot.clone();
            let flag = cancel.clone();
            match tokio::task::spawn_blocking(move || input.hash(&flag)).await? {
                Ok(hash) => groups
                    .entry(hash)
                    .or_default()
                    .push((row.get("id"), snapshot)),
                Err(error) => {
                    if cancel.load(Ordering::Relaxed) {
                        return Ok(vec![]);
                    }
                    progress(DuplicateEvent::Failure {
                        path: snapshot.path,
                        message: format!("{error:#}"),
                    });
                }
            }
            progress(DuplicateEvent::Progress {
                done: done as u32 + 1,
                total,
            });
        }
        if cancel.load(Ordering::Relaxed) {
            return Ok(vec![]);
        }
        // Re-read associations once, so a relink/rename or metadata edit during
        // hashing cannot publish the earlier database row as a current item.
        let current = sqlx::query("SELECT * FROM assets WHERE missing=0")
            .fetch_all(&self.db)
            .await?
            .into_iter()
            .map(|r| (r.get::<String, _>("id"), r))
            .collect::<HashMap<_, _>>();
        let candidates = groups
            .into_iter()
            .filter(|(_, items)| items.len() > 1)
            .collect::<Vec<_>>();
        let flag = cancel.clone();
        let (mut result, failures) = tokio::task::spawn_blocking(move || {
            let mut result = vec![];
            let mut failures = vec![];
            for (hash, items) in candidates {
                let mut valid = vec![];
                for (id, snapshot) in items {
                    if flag.load(Ordering::Relaxed) {
                        return (vec![], failures);
                    }
                    if let Some(row) = current
                        .get(&id)
                        .filter(|r| Snapshot::from_row(r) == snapshot && snapshot.current())
                    {
                        valid.push(asset_from_row(row));
                    } else {
                        failures.push(snapshot.path);
                    }
                }
                if valid.len() > 1 {
                    result.push(DuplicateGroup { hash, items: valid });
                }
            }
            (result, failures)
        })
        .await?;
        for path in failures {
            progress(DuplicateEvent::Failure {
                path,
                message: "照合後にファイルまたは参照先が変更されたため、結果から除外しました"
                    .into(),
            });
        }
        result.sort_by(|a, b| a.hash.cmp(&b.hash));
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_stops_before_reading_the_next_chunk() {
        struct Reader<'a> {
            cancelled: &'a AtomicBool,
            reads: usize,
        }
        impl Read for Reader<'_> {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                self.reads += 1;
                buffer.fill(1);
                self.cancelled.store(true, Ordering::Relaxed);
                Ok(buffer.len())
            }
        }
        let cancel = AtomicBool::new(false);
        let mut reader = Reader {
            cancelled: &cancel,
            reads: 0,
        };
        let error = hash_reader(&mut reader, Some(&cancel)).unwrap_err();
        assert_eq!(
            crate::error::AppError::from(error).code,
            crate::error::ErrorCode::Cancelled
        );
        assert_eq!(reader.reads, 1);
    }
    #[tokio::test]
    async fn changed_objects_are_excluded_and_large_groups_are_paged() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let first = dir.path().join("原本.png");
        let second = dir.path().join("複製.png");
        image::RgbImage::from_pixel(20, 30, image::Rgb([70, 150, 200])).save(&first)?;
        let original = std::fs::read(&first)?;
        std::fs::copy(&first, &second)?;
        let cat = Catalog::open(&dir.path().join("library")).await?;
        cat.register(vec![
            first.to_string_lossy().into(),
            second.to_string_lossy().into(),
        ])
        .await?;
        let groups = cat.duplicates().await?;
        assert_eq!((groups.len(), groups[0].items.len()), (1, 2));
        let mut large = groups[0].clone();
        large.items = (0..600)
            .map(|i| {
                let mut asset = large.items[0].clone();
                asset.id = i.to_string();
                asset
            })
            .collect();
        let page = result_page(&[large.clone()], 256, 0);
        assert_eq!(
            (page.total_items, page.total_groups, page.items.len()),
            (600, 1, 256)
        );
        assert_eq!(page.items[0].asset.id, "256");
        let last = result_page(&[large], 512, 1);
        assert_eq!((last.items.len(), last.skipped), (88, 1));
        let canonical = std::fs::canonicalize(&first)?
            .to_string_lossy()
            .into_owned();
        let row = sqlx::query("SELECT * FROM assets WHERE path=?")
            .bind(canonical)
            .fetch_one(&cat.db)
            .await?;
        let snapshot = Snapshot::from_row(&row);
        let before = std::fs::metadata(&first)?.modified()?;
        let mut changed = false;
        let mut failures = vec![];
        let result = cat
            .scan_duplicates(Arc::new(AtomicBool::new(false)), |event| match event {
                DuplicateEvent::Progress { done, total }
                    if done == total && total > 0 && !changed =>
                {
                    changed = true;
                    std::fs::rename(&first, dir.path().join("改名後.png")).unwrap();
                    #[cfg(windows)]
                    {
                        std::fs::write(&first, &original).unwrap();
                        std::fs::File::options()
                            .write(true)
                            .open(&first)
                            .unwrap()
                            .set_times(std::fs::FileTimes::new().set_modified(before))
                            .unwrap();
                    }
                    #[cfg(not(windows))]
                    {
                        let _ = before;
                        std::fs::write(&first, b"new object").unwrap();
                    }
                }
                DuplicateEvent::Failure { path, .. } => failures.push(path),
                _ => {}
            })
            .await?;
        assert!(result.is_empty());
        assert_eq!(failures.len(), 1);
        assert!(snapshot.hash(&AtomicBool::new(false)).is_err());
        assert_eq!(std::fs::read(&second)?, original);
        assert_eq!(std::fs::read(dir.path().join("改名後.png"))?, original);
        Ok(())
    }
}
