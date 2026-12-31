use crate::{duplicates::digest, normalized, search::asset_from_row, storage, Asset, Catalog};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
};
use ts_rs::TS;

mod execute;
mod external_move;
mod journal;
mod paste;
mod plan;

#[derive(Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OperationRequest {
    PastePaths {
        paths: Vec<String>,
        directory: String,
        cut: bool,
    },
    MovePaths {
        paths: Vec<String>,
        directory: String,
    },
    MoveSelection {
        selection: crate::selection::Selection,
        directory: String,
    },
    TrashSelection {
        selection: crate::selection::Selection,
    },
    Rename {
        asset_id: String,
        filename: String,
    },
    Move {
        asset_ids: Vec<String>,
        directory: String,
    },
    Trash {
        asset_ids: Vec<String>,
    },
    Relink {
        asset_id: String,
        path: String,
    },
}
#[derive(Clone, Serialize, Deserialize, TS, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum OperationState {
    Planned,
    Executing,
    Prepared,
    Moved,
    Trashed,
    Completed,
    NeedsReview,
    Cancelled,
}
impl OperationState {
    fn db(&self) -> Result<String> {
        Ok(serde_json::to_string(self)?.trim_matches('"').to_owned())
    }
}
#[derive(Clone, Serialize, Deserialize, TS, Debug)]
pub struct OperationItem {
    pub asset_id: String,
    pub source: String,
    pub target: Option<String>,
    pub state: OperationState,
    pub message: Option<String>,
}
#[derive(Clone, Serialize, Deserialize, TS)]
pub struct OperationPlan {
    pub id: String,
    pub kind: String,
    pub state: OperationState,
    pub created_ms: f64,
    pub total: i64,
    pub items: Vec<OperationItem>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct Fingerprint {
    identity: Option<String>,
    size: u64,
    modified: String,
    hash: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
struct JournalItem {
    public: OperationItem,
    source_snapshot: Option<Fingerprint>,
    target_snapshot: Option<Fingerprint>,
    copied_hash: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    verified_source_removed: bool,
    staging: Option<String>,
    #[serde(default)]
    staging_identity: Option<String>,
    #[serde(default)]
    trash_confirmed: bool,
    merge_target: Option<Asset>,
    #[serde(default)]
    external: Option<ExternalMove>,
}

#[derive(Clone, Serialize, Deserialize)]
struct ExternalMove {
    directory: bool,
    catalogued: bool,
    destination_identity: Option<String>,
    #[serde(default)]
    paste: bool,
    #[serde(default)]
    original_parent_identity: Option<String>,
    #[serde(default)]
    undo: bool,
    #[serde(default)]
    result_signature: Option<String>,
    #[serde(default)]
    copy_undo_assets: Option<Vec<(String, String)>>,
}

fn fingerprint(path: &Path) -> Result<Fingerprint> {
    path_fingerprint(path, false)
}

fn path_fingerprint(path: &Path, directory: bool) -> Result<Fingerprint> {
    ensure!(
        !storage::is_recycle_path(path),
        "ごみ箱内のファイルは操作できません。先に復元してください"
    );
    let meta = std::fs::symlink_metadata(path)?;
    ensure!(
        if directory {
            crate::sources::plain_directory(path)
        } else {
            meta.is_file() && !meta.file_type().is_symlink()
        },
        "通常のファイルまたはフォルダのみ操作できます"
    );
    let identity = storage::identity(path);
    Ok(Fingerprint {
        hash: if identity.is_none() && !directory {
            Some(digest(path)?)
        } else {
            None
        },
        identity,
        size: meta.len(),
        modified: format!("{:?}", meta.modified()?),
    })
}
fn unchanged(path: &Path, expected: &Fingerprint) -> Result<()> {
    ensure!(
        &fingerprint(path)? == expected,
        "確認後にファイルが変更されました。操作内容を作り直してください: {}",
        path.display()
    );
    Ok(())
}
fn original_file_absent(path: &Path) -> Result<bool> {
    match std::fs::metadata(path) {
        // A directory can occupy the former filename without restoring the image.
        // Relinking only changes the catalog; it must leave that directory intact.
        Ok(metadata) => Ok(metadata.is_dir()),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(true)
        }
        Err(error) => Err(error.into()),
    }
}
fn owns_destination(item: &JournalItem, target: &Path) -> bool {
    let identity = storage::identity(target);
    identity.is_some()
        && (item
            .source_snapshot
            .as_ref()
            .is_some_and(|s| s.identity == identity)
            || item
                .target_snapshot
                .as_ref()
                .is_some_and(|s| item.copied_hash.is_some() && s.identity == identity))
}
fn rename_reached_target(item: &JournalItem, target: &Path) -> Result<bool> {
    if !target.try_exists()? || !owns_destination(item, target) {
        return Ok(false);
    }
    // Windows resolves both spellings of a case-only rename before and after
    // the move. Compare the directory entry's spelling, not lookup success.
    Ok(target.canonicalize()?.file_name() == target.file_name())
}

#[cfg(windows)]
fn delete_verified_source(
    source: &Path,
    target: &Path,
    expected: &Fingerprint,
    hash: &str,
    target_identity: &Option<String>,
) -> Result<()> {
    use sha2::{Digest, Sha256};
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
    };
    let mut original = std::fs::OpenOptions::new()
        .read(true)
        .access_mode(0x80000000 | 0x00010000)
        .share_mode(1)
        .open(source)?;
    let mut copied = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(target)?;
    let meta = original.metadata()?;
    ensure!(
        storage::identity_file(&original) == expected.identity
            && meta.len() == expected.size
            && format!("{:?}", meta.modified()?) == expected.modified,
        "コピー後に原本が変更されています"
    );
    ensure!(
        storage::identity_file(&copied) == *target_identity,
        "コピー先が変更されています"
    );
    let digest_handle = |file: &mut std::fs::File| -> Result<String> {
        let mut sha = Sha256::new();
        let mut buf = [0; 65536];
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            sha.update(&buf[..n]);
        }
        Ok(format!("{:x}", sha.finalize()))
    };
    ensure!(
        digest_handle(&mut original)? == hash && digest_handle(&mut copied)? == hash,
        "コピーの検証後にファイルが変更されています"
    );
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    ensure!(
        unsafe {
            SetFileInformationByHandle(
                original.as_raw_handle(),
                FileDispositionInfo,
                &disposition as *const _ as _,
                std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
        } != 0,
        "検証済み原本の削除に失敗しました: {}",
        std::io::Error::last_os_error()
    );
    drop(original);
    Ok(())
}
#[cfg(not(windows))]
fn delete_verified_source(
    source: &Path,
    target: &Path,
    expected: &Fingerprint,
    hash: &str,
    _target_identity: &Option<String>,
) -> Result<()> {
    unchanged(source, expected)?;
    ensure!(
        digest(source)? == hash && digest(target)? == hash,
        "ファイルが変更されています"
    );
    std::fs::remove_file(source)?;
    Ok(())
}
#[cfg(windows)]
pub(crate) fn move_no_replace(source: &Path, target: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let from: Vec<_> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<_> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe {
        windows_sys::Win32::Storage::FileSystem::MoveFileExW(from.as_ptr(), to.as_ptr(), 8)
    } == 0
    {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}
#[cfg(not(windows))]
pub(crate) fn move_no_replace(source: &Path, target: &Path) -> std::io::Result<()> {
    std::fs::hard_link(source, target)?;
    std::fs::remove_file(source)
}
pub(crate) fn same_volume_error(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        error.raw_os_error() == Some(17)
    }
    #[cfg(not(windows))]
    {
        error.raw_os_error() == Some(18)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rename_that_moved_on_disk_cannot_be_cancelled_and_can_resume() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("before.png");
        image::RgbaImage::new(20, 30).save(&source)?;
        let cat = Catalog::open(&dir.path().join("data")).await?;
        cat.register(vec![source.to_string_lossy().into()]).await?;
        let id = cat.query("".into(), 0, None).await?.items[0].id.clone();
        let plan = cat
            .plan_operation(OperationRequest::Rename {
                asset_id: id.clone(),
                filename: "after.png".into(),
            })
            .await?;
        let target = PathBuf::from(plan.items[0].target.as_ref().unwrap());
        std::fs::rename(&source, &target)?;
        cat.operation_state(&plan.id, OperationState::NeedsReview)
            .await?;
        assert!(cat.cancel_operation(&plan.id).await.is_err());
        assert_eq!(
            cat.execute_operation(&plan.id).await?.state,
            OperationState::Completed
        );
        assert_eq!(cat.asset(&id).await?.path, target.to_string_lossy());
        Ok(())
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn case_only_rename_can_cancel_until_the_directory_entry_changes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("before.png");
        image::RgbaImage::new(20, 30).save(&source)?;
        let cat = Catalog::open(&dir.path().join("data")).await?;
        cat.register(vec![source.to_string_lossy().into()]).await?;
        let id = cat.query("".into(), 0, None).await?.items[0].id.clone();
        let plan = cat
            .plan_operation(OperationRequest::Rename {
                asset_id: id,
                filename: "BEFORE.png".into(),
            })
            .await?;
        cat.operation_state(&plan.id, OperationState::NeedsReview)
            .await?;
        cat.cancel_operation(&plan.id).await?;
        assert_eq!(
            cat.operation(&plan.id).await?.state,
            OperationState::Cancelled
        );
        Ok(())
    }
    async fn prepared() -> Result<(
        tempfile::TempDir,
        Catalog,
        String,
        OperationPlan,
        JournalItem,
    )> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("copy.png");
        image::RgbaImage::new(20, 30).save(&source)?;
        let cat = Catalog::open(&dir.path().join("data")).await?;
        cat.register(vec![source.to_string_lossy().into()]).await?;
        let id = cat.query("".into(), 0, None).await?.items[0].id.clone();
        cat.update(id.clone(), "保持".into(), "タグ".into(), "メモ".into(), 4)
            .await?;
        let destination = dir.path().join("destination");
        std::fs::create_dir(&destination)?;
        let plan = cat
            .plan_operation(OperationRequest::Move {
                asset_ids: vec![id.clone()],
                directory: destination.to_string_lossy().into(),
            })
            .await?;
        cat.operation_state(&plan.id, OperationState::Executing)
            .await?;
        let payload: String =
            sqlx::query_scalar("SELECT payload FROM operation_items WHERE operation_id=?")
                .bind(&plan.id)
                .fetch_one(&cat.db)
                .await?;
        let item = serde_json::from_str(&payload)?;
        Ok((dir, cat, id, plan, item))
    }
    #[tokio::test]
    async fn verified_copy_and_recover_after_source_deleted() -> Result<()> {
        let (dir, cat, id, plan, mut item) = prepared().await?;
        let source = PathBuf::from(&item.public.source);
        let target = PathBuf::from(item.public.target.as_ref().unwrap());
        let snapshot = item.source_snapshot.clone().unwrap();
        // Exercise the exact copy/verify/delete branch without requiring a second physical volume.
        cat.copy_across_volume(&plan.id, 0, &mut item, &source, &target, &snapshot)
            .await?;
        assert!(!source.exists());
        assert!(target.exists());
        assert_eq!(digest(&target)?, item.copied_hash.unwrap());
        cat.db.close().await;
        let reopened = Catalog::open(&dir.path().join("data")).await?;
        assert_eq!(
            reopened.operation(&plan.id).await?.state,
            OperationState::Completed
        );
        assert_eq!(reopened.asset(&id).await?.note, "メモ");
        assert_eq!(PathBuf::from(reopened.asset(&id).await?.path), target);
        Ok(())
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn open_csv_survives_verified_copy_on_another_volume() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("source");
        let destination = dir.path().join("destination");
        std::fs::create_dir(&root)?;
        std::fs::create_dir(&destination)?;
        std::fs::write(root.join("table.csv"), "original\n")?;
        let library = dir.path().join("library");
        let cat = Catalog::open(&library).await?;
        let mut formats = cat.plugin_formats().clone();
        formats.hidden.remove("csv");
        cat.apply_plugin_formats(formats).await?;
        cat.register(vec![root.to_string_lossy().into(), destination.to_string_lossy().into()]).await?;
        let id = cat.search(crate::search::SearchRequest::default()).await?.items[0].id.clone();
        let old = cat.reader_file_identity(&id).await?.unwrap();
        let session = cat.sheet_open_for_window(&id, Some("viewer-test".into())).await?.session;
        cat.sheet_set(&session, 0, vec![crate::sheets::CellEdit {
            row: 1, column: 1, input: "unsaved edit".into(),
        }]).await?;

        let plan = cat.plan_operation(OperationRequest::Move {
            asset_ids: vec![id.clone()], directory: destination.to_string_lossy().into(),
        }).await?;
        cat.operation_state(&plan.id, OperationState::Executing).await?;
        let payload: String = sqlx::query_scalar("SELECT payload FROM operation_items WHERE operation_id=?")
            .bind(&plan.id).fetch_one(&cat.db).await?;
        let mut item: JournalItem = serde_json::from_str(&payload)?;
        let source = PathBuf::from(&item.public.source);
        let target = PathBuf::from(item.public.target.as_ref().unwrap());
        let snapshot = item.source_snapshot.clone().unwrap();
        // Exercise the same copy/verify/delete branch without a second physical drive.
        cat.copy_across_volume(&plan.id, 0, &mut item, &source, &target, &snapshot).await?;
        assert!(item.verified_source_removed);
        assert_eq!(cat.execute_operation(&plan.id).await?.state, OperationState::Completed);
        std::fs::write(&source, "unrelated file\n")?;
        cat.sheet_save(&session, false).await?;
        assert!(std::fs::read_to_string(&target)?.contains("unsaved edit"));
        assert_eq!(std::fs::read_to_string(&source)?, "unrelated file\n");
        cat.sheet_close_window("viewer-test");
        cat.db.close().await;

        let reopened = Catalog::open(&library).await?;
        let current = reopened.reader_file_identity(&id).await?.unwrap();
        assert_ne!(current, old);
        assert!(reopened.reader_identity_matches(&id, Some(&old), Some(&current)).await?);
        assert_eq!(reopened.restore_reader_file(&id, "tab", Some(&old)).await?.path, target.to_string_lossy());
        let selection = crate::selection::Selection::Ids { ids: vec![id.clone()], filter: None };
        let existing = serde_json::to_string(&(&id, &old))?;
        assert_eq!(reopened.count_new_reader_selection(selection, vec![existing.clone()]).await?, 0);
        assert_eq!(reopened.count_new_dropped_reader_files(
            vec![target.to_string_lossy().into_owned()], vec![existing],
        ).await?, 0);
        assert!(!reopened.reader_identity_matches(&id, Some(&old), Some("unverified")).await?);
        Ok(())
    }
    #[tokio::test]
    async fn interrupted_copy_preserves_both_until_resume_and_rejects_changed_copy() -> Result<()> {
        let (dir, cat, id, plan, mut item) = prepared().await?;
        let source = PathBuf::from(&item.public.source);
        let target = PathBuf::from(item.public.target.as_ref().unwrap());
        std::fs::copy(&source, &target)?;
        item.target_snapshot = Some(fingerprint(&target)?);
        item.copied_hash = Some(digest(&source)?);
        item.public.state = OperationState::Prepared;
        cat.save_item(&plan.id, 0, &item).await?;
        cat.db.close().await;
        let reopened = Catalog::open(&dir.path().join("data")).await?;
        assert_eq!(
            reopened.operation(&plan.id).await?.state,
            OperationState::NeedsReview
        );
        assert!(source.exists() && target.exists());
        assert_eq!(
            reopened.execute_operation(&plan.id).await?.state,
            OperationState::Completed
        );
        assert!(!source.exists());
        assert!(target.exists());
        assert_eq!(reopened.asset(&id).await?.note, "メモ");
        let (_dir, cat, _id, plan, mut item) = prepared().await?;
        let source = PathBuf::from(&item.public.source);
        let target = PathBuf::from(item.public.target.as_ref().unwrap());
        std::fs::copy(&source, &target)?;
        item.target_snapshot = Some(fingerprint(&target)?);
        item.copied_hash = Some(digest(&source)?);
        item.public.state = OperationState::Prepared;
        cat.save_item(&plan.id, 0, &item).await?;
        std::fs::write(&target, b"changed copy")?;
        assert_eq!(
            cat.execute_operation(&plan.id).await?.state,
            OperationState::NeedsReview
        );
        assert!(source.exists());
        assert_eq!(std::fs::read(target)?, b"changed copy");
        Ok(())
    }
}
