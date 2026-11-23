use crate::{duplicates::digest, normalized, search::asset_from_row, storage, Asset, Catalog};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
};
use ts_rs::TS;

mod external_move;
mod paste;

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
pub(crate) fn validate_filename(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty() && name != "." && name != ".." && name.encode_utf16().count() <= 255,
        "ファイル名の長さが正しくありません"
    );
    ensure!(
        !name.chars().any(|c| c < ' ' || "<>:\"/\\|?*".contains(c)) && !name.ends_with(['.', ' ']),
        "ファイル名に使えない文字が含まれています"
    );
    let stem = name.split('.').next().unwrap().to_ascii_uppercase();
    ensure!(
        ![
            "CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3",
            "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5",
            "LPT6", "LPT7", "LPT8", "LPT9"
        ]
        .contains(&stem.as_str()),
        "Windowsの予約名は使えません"
    );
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

impl Catalog {
    pub async fn asset(&self, id: &str) -> Result<Asset> {
        let row = sqlx::query("SELECT * FROM assets WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        Ok(asset_from_row(&row))
    }
    async fn save_item(&self, id: &str, ordinal: i64, item: &JournalItem) -> Result<()> {
        sqlx::query("UPDATE operation_items SET payload=? WHERE operation_id=? AND ordinal=?")
            .bind(serde_json::to_string(item)?)
            .bind(id)
            .bind(ordinal)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    async fn operation_state(&self, id: &str, state: OperationState) -> Result<()> {
        sqlx::query("UPDATE operations SET state=? WHERE id=?")
            .bind(state.db()?)
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    pub async fn operation(&self, id: &str) -> Result<OperationPlan> {
        let row = sqlx::query("SELECT * FROM operations WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        let total = sqlx::query_scalar("SELECT count(*) FROM operation_items WHERE operation_id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT payload FROM operation_items WHERE operation_id=? ORDER BY ordinal LIMIT 256",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        let items = rows
            .iter()
            .map(|s| serde_json::from_str::<JournalItem>(s).map(|j| j.public))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(OperationPlan {
            id: id.into(),
            kind: row.get("kind"),
            state: serde_json::from_str(&format!("\"{}\"", row.get::<String, _>("state")))?,
            created_ms: row.get("created_ms"),
            total,
            items,
        })
    }
    pub async fn pending_operations(&self) -> Result<Vec<OperationPlan>> {
        let ids:Vec<String>=sqlx::query_scalar("SELECT id FROM operations WHERE state NOT IN ('completed','cancelled') ORDER BY created_ms DESC LIMIT 100").fetch_all(&self.db).await?;
        let mut plans = vec![];
        for id in ids {
            plans.push(self.operation(&id).await?);
        }
        Ok(plans)
    }
    pub async fn move_change_paths(&self, id: &str) -> Result<Vec<String>> {
        // The dialog only fetches the first page of the operation. The scan
        // also needs old paths to follow any registered directory that moved.
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT payload FROM operation_items WHERE operation_id=?")
                .bind(id)
                .fetch_all(&self.db)
                .await?;
        let mut paths = Vec::new();
        for payload in rows {
            let item: JournalItem = serde_json::from_str(&payload)?;
            paths.push(item.public.source);
            paths.extend(item.public.target);
        }
        Ok(paths)
    }
    pub async fn cancel_operation(&self, id: &str) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        let plan = self.operation(id).await?;
        ensure!(
            matches!(
                plan.state,
                OperationState::Planned | OperationState::NeedsReview
            ),
            "実行中の操作は終了後に確認してください"
        );
        if plan.kind == "rename" && plan.state == OperationState::NeedsReview {
            // A failed catalog update can leave the file already at its destination.
            let payload: String = sqlx::query_scalar(
                "SELECT payload FROM operation_items WHERE operation_id=? LIMIT 1",
            )
            .bind(id)
            .fetch_one(&self.db)
            .await?;
            let item: JournalItem = serde_json::from_str(&payload)?;
            if let Some(target) = item.public.target.as_ref() {
                ensure!(
                    !rename_reached_target(&item, Path::new(target))?,
                    "ファイル名は変更済みです。未完了の操作から再試行してください"
                );
            }
        }
        if plan.kind == "copy" {
            self.cancel_paste_staging(id).await?;
        }
        self.operation_state(id, OperationState::Cancelled).await
    }
    pub async fn plan_operation(&self, request: OperationRequest) -> Result<OperationPlan> {
        let _guard = self.mutation_gate.read().await;
        let request = match request {
            OperationRequest::MovePaths { paths, directory } =>
                return self.plan_transfer(paths, directory, false, true).await,
            OperationRequest::PastePaths { paths, directory, cut } =>
                return self.plan_transfer(paths, directory, true, cut).await,
            other => other,
        };
        let (kind, ids, destination, filename) = match &request {
            OperationRequest::MovePaths { .. } | OperationRequest::PastePaths { .. } => unreachable!(),
            OperationRequest::MoveSelection {
                selection,
                directory,
            } => (
                "move",
                self.resolve_selection(selection).await?,
                Some(PathBuf::from(directory).canonicalize()?),
                None,
            ),
            OperationRequest::TrashSelection { selection } => (
                "trash",
                self.resolve_selection(selection).await?,
                None,
                None,
            ),
            OperationRequest::Rename { asset_id, filename } => {
                validate_filename(filename)?;
                (
                    "rename",
                    vec![asset_id.clone()],
                    None,
                    Some(filename.clone()),
                )
            }
            OperationRequest::Move {
                asset_ids,
                directory,
            } => (
                "move",
                asset_ids.clone(),
                Some(PathBuf::from(directory).canonicalize()?),
                None,
            ),
            OperationRequest::Trash { asset_ids } => ("trash", asset_ids.clone(), None, None),
            OperationRequest::Relink { asset_id, path } => (
                "relink",
                vec![asset_id.clone()],
                Some(PathBuf::from(path).canonicalize()?),
                None,
            ),
        };
        ensure!(!ids.is_empty(), "画像を選択してください");
        if kind == "move" {
            ensure!(
                destination.as_ref().unwrap().is_dir(),
                "移動先フォルダがありません"
            );
        }
        let mut seen = std::collections::HashSet::new();
        let mut targets = std::collections::HashSet::new();
        let mut planned = vec![];
        for id in ids {
            if !seen.insert(id.clone()) {
                continue;
            }
            let asset = self.asset(&id).await?;
            let source = if kind == "relink" {
                PathBuf::from(&asset.path)
            } else {
                self.validated_source(&id).await?
            };
            let target = match kind {
                "rename" => Some(
                    source
                        .parent()
                        .context("親フォルダがありません")?
                        .join(filename.as_ref().unwrap()),
                ),
                "move" => Some(
                    destination
                        .as_ref()
                        .unwrap()
                        .join(source.file_name().context("ファイル名がありません")?),
                ),
                "relink" => destination.clone(),
                _ => None,
            };
            let target = target.map(|p| p.to_string_lossy().to_string());
            let source_path = source.clone();
            let snapshot = if kind == "relink" {
                ensure!(
                    original_file_absent(&source)?,
                    "リンク先の変更はリンク切れの画像に対して行ってください"
                );
                None
            } else {
                Some(tokio::task::spawn_blocking(move || fingerprint(&source_path)).await??)
            };
            let mut target_snapshot = None;
            let mut merge_target = None;
            if let Some(raw) = &target {
                let target = PathBuf::from(raw);
                ensure!(
                    !target.starts_with(&self.directory) && !storage::is_recycle_path(&target),
                    "アプリの管理フォルダやごみ箱は指定できません"
                );
                ensure!(
                    targets.insert(raw.to_lowercase()),
                    "同じ移動先に複数のファイルが重なります"
                );
                if kind == "relink" {
                    ensure!(
                        crate::jobs::supported(&target),
                        "対応している画像ファイルを指定してください"
                    );
                    let input = target.clone();
                    target_snapshot =
                        Some(tokio::task::spawn_blocking(move || fingerprint(&input)).await??);
                    if let Some(row) = sqlx::query("SELECT * FROM assets WHERE path=? AND id<>?")
                        .bind(raw)
                        .bind(&id)
                        .fetch_optional(&self.db)
                        .await?
                    {
                        merge_target = Some(asset_from_row(&row));
                    }
                } else {
                    ensure!(&source != &target, "元の場所と移動先が同じです");
                    ensure!(
                        source
                            .extension()
                            .and_then(|s| s.to_str())
                            .map(str::to_lowercase)
                            == target
                                .extension()
                                .and_then(|s| s.to_str())
                                .map(str::to_lowercase),
                        "拡張子は変更できません"
                    );
                    let case_only = asset.path.eq_ignore_ascii_case(raw);
                    ensure!(
                        !target.try_exists()? || case_only,
                        crate::error::AppError::new(
                            crate::error::ErrorCode::AlreadyExists,
                            "移動先に同名のファイルがあります"
                        )
                    );
                    let occupied: i64 =
                        sqlx::query_scalar("SELECT count(*) FROM assets WHERE path=? AND id<>?")
                            .bind(raw)
                            .bind(&id)
                            .fetch_one(&self.db)
                            .await?;
                    ensure!(occupied == 0, "移動先は別の画像として登録済みです");
                }
            }
            planned.push(JournalItem {
                public: OperationItem {
                    asset_id: id,
                    source: asset.path,
                    target,
                    state: OperationState::Planned,
                    message: merge_target.as_ref().map(|_| {
                        "登録済みの再リンク先のタグ・メモ・フォルダを統合します".into()
                    }),
                },
                source_snapshot: snapshot,
                target_snapshot,
                copied_hash: None,
                staging: None,
                staging_identity: None,
                trash_confirmed: false,
                merge_target,
                external: None,
            });
        }
        self.store_operation(kind, planned).await
    }
    async fn store_operation(&self, kind: &str, planned: Vec<JournalItem>) -> Result<OperationPlan> {
        let id = uuid::Uuid::new_v4().to_string();
        self.store_operation_as(&id, kind, planned).await
    }
    async fn store_operation_as(&self, id: &str, kind: &str, planned: Vec<JournalItem>) -> Result<OperationPlan> {
        let mut tx = self.db.begin().await?;
        sqlx::query("INSERT INTO operations VALUES(?,?,?,?)")
            .bind(id)
            .bind(kind)
            .bind("planned")
            .bind(
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)?
                    .as_secs_f64()
                    * 1000.0,
            )
            .execute(&mut *tx)
            .await?;
        for (ordinal, item) in planned.into_iter().enumerate() {
            sqlx::query("INSERT INTO operation_items VALUES(?,?,?)")
                .bind(id)
                .bind(ordinal as i64)
                .bind(serde_json::to_string(&item)?)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        self.operation(id).await
    }
    pub async fn execute_operation(&self, id: &str) -> Result<OperationPlan> {
        let _guard = self.mutation_gate.write().await;
        let plan = self.operation(id).await?;
        if plan.state == OperationState::Completed {
            return Ok(plan);
        }
        ensure!(
            plan.state != OperationState::Cancelled,
            crate::error::AppError::new(
                crate::error::ErrorCode::Cancelled,
                "キャンセルされた操作です"
            )
        );
        self.operation_state(id, OperationState::Executing).await?;
        let rows = sqlx::query(
            "SELECT ordinal,payload FROM operation_items WHERE operation_id=? ORDER BY ordinal",
        )
        .bind(id)
        .fetch_all(&self.db)
        .await?;
        for row in rows {
            let ordinal: i64 = row.get("ordinal");
            let mut item: JournalItem = serde_json::from_str(&row.get::<String, _>("payload"))?;
            if item.public.state == OperationState::Completed {
                continue;
            }
            let result = self.execute_item(id, ordinal, &plan.kind, &mut item).await;
            if result.is_ok()
                && plan.kind == "move"
                && item.external.as_ref().is_none_or(|entry| entry.catalogued)
            {
                self.moved_out_of_inbox(&item.public.asset_id).await?;
            }
            if let Err(error) = result {
                item.public.state = OperationState::NeedsReview;
                item.public.message = Some(format!("{error:#}"));
                self.save_item(id, ordinal, &item).await?;
                self.operation_state(id, OperationState::NeedsReview)
                    .await?;
                return self.operation(id).await;
            }
        }
        self.operation_state(id, OperationState::Completed).await?;
        self.operation(id).await
    }
    async fn execute_item(
        &self,
        id: &str,
        ordinal: i64,
        kind: &str,
        item: &mut JournalItem,
    ) -> Result<()> {
        if let Some(external) = item.external.clone() {
            if kind == "copy" {
                return self.execute_copy_path(id, ordinal, item, external).await;
            }
            return self.execute_move_path(id, ordinal, item, external).await;
        }
        let source = PathBuf::from(&item.public.source);
        let target = item.public.target.as_ref().map(PathBuf::from);
        let current = self.asset(&item.public.asset_id).await?;
        if target.as_ref().is_some_and(|p| {
            current.path == p.to_string_lossy()
                && p.exists()
                && (kind == "relink" || owns_destination(item, p))
        }) {
            item.public.state = OperationState::Completed;
            item.public.message = None;
            self.save_item(id, ordinal, item).await?;
            return Ok(());
        }
        ensure!(
            current.path == item.public.source,
            "登録情報の場所が変更されています。操作内容を作り直してください"
        );
        if kind == "relink" {
            if self.asset(&item.public.asset_id).await?.path
                == item.public.target.as_ref().unwrap().as_str()
            {
                item.public.state = OperationState::Completed;
                item.public.message = None;
                self.save_item(id, ordinal, item).await?;
                return Ok(());
            }
            ensure!(
                original_file_absent(&source)?,
                "元の場所にファイルが復帰しています。再走査してください"
            );
            let path = target.as_ref().unwrap().clone();
            let expected = item.target_snapshot.clone().unwrap();
            tokio::task::spawn_blocking(move || unchanged(&path, &expected)).await??;
            self.apply_relink(item).await?;
        } else {
            let expected = item
                .source_snapshot
                .clone()
                .context("操作前の情報がありません")?;
            // An interrupted same-volume move can be identified without deleting any files.
            if let Some(target) = &target {
                let moved = !source.try_exists()? && target.try_exists()? && owns_destination(item, target);
                let case_only = kind == "rename" && source != *target
                    && source.to_string_lossy().eq_ignore_ascii_case(&target.to_string_lossy());
                if moved || (case_only && rename_reached_target(item, target)?) {
                    self.set_asset_path(&item.public.asset_id, target).await?;
                    item.public.state = OperationState::Completed;
                    item.public.message = None;
                    self.save_item(id, ordinal, item).await?;
                    return Ok(());
                }
            }
            if kind == "trash" && item.trash_confirmed && !source.try_exists()? {
                sqlx::query("UPDATE assets SET missing=1 WHERE id=?")
                    .bind(&item.public.asset_id)
                    .execute(&self.db)
                    .await?;
            } else {
                let path = source.clone();
                let snapshot = expected.clone();
                tokio::task::spawn_blocking(move || unchanged(&path, &snapshot)).await??;
                if kind == "trash" {
                    item.public.state = OperationState::Executing;
                    self.save_item(id, ordinal, item).await?;
                    let path = source.clone();
                    tokio::task::spawn_blocking(move || trash::delete(path)).await??;
                    ensure!(
                        !source.try_exists()?,
                        "ごみ箱への移動を完了できませんでした"
                    );
                    item.public.state = OperationState::Trashed;
                    item.trash_confirmed = true;
                    self.save_item(id, ordinal, item).await?;
                    sqlx::query("UPDATE assets SET missing=1 WHERE id=?")
                        .bind(&item.public.asset_id)
                        .execute(&self.db)
                        .await?;
                } else {
                    let target = target.as_ref().context("移動先がありません")?;
                    let occupied: i64 =
                        sqlx::query_scalar("SELECT count(*) FROM assets WHERE path=? AND id<>?")
                            .bind(target.to_string_lossy().as_ref())
                            .bind(&item.public.asset_id)
                            .fetch_one(&self.db)
                            .await?;
                    ensure!(
                        occupied == 0,
                        "移動先は別の画像として登録されています。操作内容を作り直してください"
                    );
                    ensure!(
                        target
                            .parent()
                            .context("移動先がありません")?
                            .canonicalize()?
                            == target.parent().unwrap(),
                        "移動先フォルダが変更されています"
                    );
                    if item.copied_hash.is_some() && target.try_exists()? {
                        self.finish_verified_copy(item, &source, target, &expected)
                            .await?;
                    } else {
                        ensure!(
                            !target.try_exists()?
                                || source
                                    .to_string_lossy()
                                    .eq_ignore_ascii_case(&target.to_string_lossy()),
                            crate::error::AppError::new(
                                crate::error::ErrorCode::AlreadyExists,
                                "移動先に同名のファイルがあります"
                            )
                        );
                        item.public.state = OperationState::Executing;
                        self.save_item(id, ordinal, item).await?;
                        let from = source.clone();
                        let to = target.clone();
                        let moved =
                            tokio::task::spawn_blocking(move || move_no_replace(&from, &to))
                                .await?;
                        if let Err(error) = moved {
                            if !same_volume_error(&error) {
                                return Err(error.into());
                            }
                            self.copy_across_volume(id, ordinal, item, &source, target, &expected)
                                .await?;
                        }
                    }
                    item.public.state = OperationState::Moved;
                    self.save_item(id, ordinal, item).await?;
                    self.set_asset_path(&item.public.asset_id, target).await?;
                }
            }
        }
        item.public.state = OperationState::Completed;
        item.public.message = None;
        self.save_item(id, ordinal, item).await
    }
    async fn copy_across_volume(
        &self,
        id: &str,
        ordinal: i64,
        item: &mut JournalItem,
        source: &Path,
        target: &Path,
        expected: &Fingerprint,
    ) -> Result<()> {
        let staging = target
            .parent()
            .unwrap()
            .join(format!(".eagleclone-{id}-{ordinal}.partial"));
        if staging.try_exists()? {
            ensure!(
                item.staging_identity.is_some()
                    && storage::identity(&staging) == item.staging_identity,
                "一時コピーの所有を確認できません。ファイルを保持しています"
            );
        }
        item.staging = Some(staging.to_string_lossy().into());
        self.save_item(id, ordinal, item).await?;
        let stage_path = staging.clone();
        let exists = staging.try_exists()?;
        let output = tokio::task::spawn_blocking(move || {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(!exists)
                .open(stage_path)
        })
        .await??;
        item.staging_identity = storage::identity(&staging);
        self.save_item(id, ordinal, item).await?;
        let from = source.to_path_buf();
        let stage = staging.clone();
        let snapshot = expected.clone();
        let hash = tokio::task::spawn_blocking(move || -> Result<String> {
            unchanged(&from, &snapshot)?;
            let mut input = std::fs::File::open(&from)?;
            let mut output = output;
            output.set_len(0)?;
            let mut buffer = [0; 65536];
            loop {
                let n = input.read(&mut buffer)?;
                if n == 0 {
                    break;
                }
                output.write_all(&buffer[..n])?;
            }
            output
                .set_times(std::fs::FileTimes::new().set_modified(input.metadata()?.modified()?))?;
            output.sync_all()?;
            drop(output);
            unchanged(&from, &snapshot)?;
            let original = digest(&from)?;
            ensure!(original == digest(&stage)?, "コピーの検証に失敗しました");
            Ok(original)
        })
        .await??;
        item.copied_hash = Some(hash);
        item.target_snapshot = Some(fingerprint(&staging)?);
        item.public.state = OperationState::Prepared;
        self.save_item(id, ordinal, item).await?;
        let stage = staging.clone();
        let to = target.to_path_buf();
        tokio::task::spawn_blocking(move || move_no_replace(&stage, &to)).await??;
        self.finish_verified_copy(item, source, target, expected)
            .await
    }
    async fn finish_verified_copy(
        &self,
        item: &JournalItem,
        source: &Path,
        target: &Path,
        expected: &Fingerprint,
    ) -> Result<()> {
        let copied = item
            .target_snapshot
            .as_ref()
            .context("コピー先の情報がありません")?;
        ensure!(
            copied.identity.is_some() && storage::identity(target) == copied.identity,
            "コピー先の所有を確認できません。両方のファイルを保持しています"
        );
        let original = source.to_path_buf();
        let copied_path = target.to_path_buf();
        let snapshot = expected.clone();
        let hash = item.copied_hash.clone().context("検証値がありません")?;
        let target_identity = copied.identity.clone();
        tokio::task::spawn_blocking(move || -> Result<()> {
            delete_verified_source(&original, &copied_path, &snapshot, &hash, &target_identity)
        })
        .await??;
        Ok(())
    }
    /// Moving a file into a registered folder sorts it out of 「インポート」.
    async fn moved_out_of_inbox(&self, id: &str) -> Result<()> {
        let mut connection = self.db.acquire().await?;
        crate::inbox::leave(&mut connection, &[id.to_owned()]).await
    }
    pub(crate) async fn set_asset_path(&self, id: &str, path: &Path) -> Result<()> {
        let asset = self.asset(id).await?;
        let text = path.to_string_lossy().to_string();
        // The shown name follows a renamed file unless it was given its own.
        let old_file = Path::new(&asset.path).file_name();
        let name = match (old_file, path.file_name()) {
            (Some(old), Some(new)) if old.to_string_lossy() == asset.name => {
                new.to_string_lossy().to_string()
            }
            _ => asset.name.clone(),
        };
        sqlx::query("UPDATE assets SET path=?,identity=?,missing=0,name=?,search=? WHERE id=?")
            .bind(&text)
            .bind(storage::identity(path))
            .bind(&name)
            .bind(normalized(&format!(
                "{} {} {} {}",
                name, text, asset.tags, asset.note
            )))
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    async fn apply_relink(&self, item: &JournalItem) -> Result<()> {
        let target = PathBuf::from(item.public.target.as_ref().unwrap());
        let original = self.asset(&item.public.asset_id).await?;
        let mut tx = self.db.begin().await?;
        let mut tags = original.tags;
        let mut note = original.note;
        let mut rating = original.rating;
        if let Some(snapshot) = &item.merge_target {
            let current = self.asset(&snapshot.id).await?;
            ensure!(
                (
                    &current.path,
                    &current.name,
                    &current.tags,
                    &current.note,
                    current.rating
                ) == (
                    &snapshot.path,
                    &snapshot.name,
                    &snapshot.tags,
                    &snapshot.note,
                    snapshot.rating
                ),
                "再リンク先の情報が変更されました。確認をやり直してください"
            );
            let mut unique = std::collections::HashSet::new();
            tags = format!("{tags},{}", current.tags)
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty() && unique.insert((*s).to_owned()))
                .collect::<Vec<_>>()
                .join(",");
            if !current.note.is_empty() && current.note != note {
                if !note.is_empty() {
                    note.push_str("\n\n--- 再リンク先のメモ ---\n");
                }
                note.push_str(&current.note);
            }
            rating = rating.max(current.rating);
            sqlx::query("INSERT OR IGNORE INTO collection_assets SELECT collection_id,? FROM collection_assets WHERE asset_id=?").bind(&original.id).bind(&current.id).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM collection_assets WHERE asset_id=?")
                .bind(&current.id)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM asset_colors WHERE asset_id=?")
                .bind(&current.id)
                .execute(&mut *tx)
                .await?;
            crate::annotations::transfer(&mut tx, &current.id, &original.id).await?;
            crate::collector::transfer(&mut tx, &current.id, &original.id).await?;
            sqlx::query("DELETE FROM assets WHERE id=?")
                .bind(&current.id)
                .execute(&mut *tx)
                .await?;
        }
        let path = target.to_string_lossy().to_string();
        sqlx::query("UPDATE assets SET path=?,identity=?,missing=0,modified='',thumbnail=NULL,duration_ms=NULL,video_codec=NULL,tags=?,note=?,rating=?,search=? WHERE id=?")
            .bind(&path).bind(storage::identity(&target)).bind(&tags).bind(&note).bind(rating).bind(normalized(&format!("{} {path} {tags} {note}",original.name))).bind(&original.id).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn recover_operations(&self) -> Result<()> {
        let ids: Vec<String> = sqlx::query_scalar(
            "SELECT id FROM operations WHERE state IN ('executing','needs_review')",
        )
        .fetch_all(&self.db)
        .await?;
        for id in ids {
            let kind: String = sqlx::query_scalar("SELECT kind FROM operations WHERE id=?")
                .bind(&id)
                .fetch_one(&self.db)
                .await?;
            let rows =
                sqlx::query("SELECT ordinal,payload FROM operation_items WHERE operation_id=?")
                    .bind(&id)
                    .fetch_all(&self.db)
                    .await?;
            for row in rows {
                let ordinal: i64 = row.get("ordinal");
                let mut item: JournalItem = serde_json::from_str(&row.get::<String, _>("payload"))?;
                if item.public.state == OperationState::Completed
                    || item.public.state == OperationState::Planned
                {
                    continue;
                }
                let source = PathBuf::from(&item.public.source);
                if self.asset(&item.public.asset_id).await.is_err()
                    || source.try_exists().is_err()
                    || item
                        .public
                        .target
                        .as_ref()
                        .is_some_and(|p| Path::new(p).try_exists().is_err())
                {
                    item.public.state = OperationState::NeedsReview;
                    item.public.message =
                        Some("登録情報またはファイルへのアクセスを確認してください".into());
                    self.save_item(&id, ordinal, &item).await?;
                    continue;
                }
                if kind == "relink"
                    && self.asset(&item.public.asset_id).await?.path
                        == item.public.target.as_deref().unwrap_or("")
                {
                    item.public.state = OperationState::Completed;
                    item.public.message = None;
                    self.save_item(&id, ordinal, &item).await?;
                    continue;
                }
                if let (Some(target), Some(_expected)) =
                    (&item.public.target, &item.source_snapshot)
                {
                    let target = PathBuf::from(target);
                    if !source.try_exists()?
                        && target.try_exists()?
                        && owns_destination(&item, &target)
                    {
                        match self.set_asset_path(&item.public.asset_id, &target).await {
                            Ok(()) => {
                                if kind == "move" {
                                    self.moved_out_of_inbox(&item.public.asset_id).await?;
                                }
                                item.public.state = OperationState::Completed;
                                item.public.message = None;
                            }
                            Err(error) => {
                                item.public.state = OperationState::NeedsReview;
                                item.public.message =
                                    Some(format!("移動先の登録情報を確認してください: {error:#}"));
                            }
                        }
                    } else {
                        item.public.state = OperationState::NeedsReview;
                        item.public.message = Some(
                            "中断した操作です。ファイルの状態を確認してから再実行してください"
                                .into(),
                        );
                    }
                } else if item.trash_confirmed && !source.try_exists()? {
                    sqlx::query("UPDATE assets SET missing=1 WHERE id=?")
                        .bind(&item.public.asset_id)
                        .execute(&self.db)
                        .await?;
                    item.public.state = OperationState::Completed;
                } else {
                    item.public.state = OperationState::NeedsReview;
                    item.public.message =
                        Some("中断した操作です。ファイルを確認してください".into());
                }
                self.save_item(&id, ordinal, &item).await?;
            }
            let unfinished:i64=sqlx::query_scalar("SELECT count(*) FROM operation_items WHERE operation_id=? AND json_extract(payload,'$.public.state')<>'completed'").bind(&id).fetch_one(&self.db).await?;
            self.operation_state(
                &id,
                if unfinished == 0 {
                    OperationState::Completed
                } else {
                    OperationState::NeedsReview
                },
            )
            .await?;
        }
        Ok(())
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
        let plan = cat.plan_operation(OperationRequest::Rename {
            asset_id: id.clone(), filename: "after.png".into(),
        }).await?;
        let target = PathBuf::from(plan.items[0].target.as_ref().unwrap());
        std::fs::rename(&source, &target)?;
        cat.operation_state(&plan.id, OperationState::NeedsReview).await?;
        assert!(cat.cancel_operation(&plan.id).await.is_err());
        assert_eq!(cat.execute_operation(&plan.id).await?.state, OperationState::Completed);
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
        let plan = cat.plan_operation(OperationRequest::Rename {
            asset_id: id, filename: "BEFORE.png".into(),
        }).await?;
        cat.operation_state(&plan.id, OperationState::NeedsReview).await?;
        cat.cancel_operation(&plan.id).await?;
        assert_eq!(cat.operation(&plan.id).await?.state, OperationState::Cancelled);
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
