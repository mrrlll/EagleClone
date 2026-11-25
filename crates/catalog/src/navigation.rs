use crate::Catalog;
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::path::PathBuf;
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct FolderEntry {
    pub path: String,
    pub name: String,
    /// The folder has subfolders of its own (the tree shows a toggle).
    pub has_children: bool,
    /// How many subfolders it has directly.
    pub subfolders: u32,
    /// How many files shown in the library it holds directly.
    pub files: u32,
    /// Thumbnails of the first few files inside, subfolders included.
    pub previews: Vec<String>,
}

/// A plain (not linked) directory outside the app's own folder.
fn plain_dir(path: &std::path::Path, directory: &std::path::Path) -> bool {
    if crate::storage::is_paste_staging(path) {
        return false;
    }
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        return false;
    };
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse = meta.file_type().is_symlink();
    meta.is_dir() && !reparse && !path.starts_with(directory)
}

fn count_subfolders(path: &std::path::Path, directory: &std::path::Path) -> u32 {
    std::fs::read_dir(path).map_or(0, |entries| {
        entries
            .flatten()
            .filter(|entry| plain_dir(&entry.path(), directory))
            .count() as u32
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn navigation_lists_nested_empty_folders_and_omits_catalog_data() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("登録先");
        let child = root.join("資料");
        let leaf = child.join("空フォルダ");
        let data = root.join("catalog-data");
        std::fs::create_dir_all(&leaf)?;
        let cat = Catalog::open(&data).await?;
        let root = cat
            .register_source(&root)
            .await?
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            cat.navigation_folders().await?,
            [
                root,
                child.canonicalize()?.to_string_lossy().into_owned(),
                leaf.canonicalize()?.to_string_lossy().into_owned(),
            ],
        );
        Ok(())
    }
}
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct TagEntry {
    pub name: String,
    pub count: u32,
}
impl Catalog {
    /// Separate clipboard paths already covered by the catalogue from paths that need importing.
    pub async fn clipboard_membership(
        &self,
        paths: Vec<String>,
    ) -> Result<(Vec<String>, Vec<String>)> {
        let roots = self.active_source_paths().await?;
        let mut ids = std::collections::HashSet::new();
        let mut external = Vec::new();
        for raw in paths {
            let Ok(path) = tokio::fs::canonicalize(&raw).await else {
                external.push(raw);
                continue;
            };
            let text = path.to_string_lossy();
            if path.is_dir() && roots.iter().any(|root| path.starts_with(root)) {
                let prefix = format!("{}\\", text.trim_end_matches(['\\', '/']));
                let matched: Vec<String> = sqlx::query_scalar(
                    "SELECT id FROM assets WHERE path>=? AND path<? AND missing=0 AND deleted_ms IS NULL AND purged=0",
                )
                .bind(&prefix)
                .bind(format!("{}]", prefix.trim_end_matches('\\')))
                .fetch_all(&self.db)
                .await?;
                ids.extend(matched);
            } else {
                let id: Option<String> = sqlx::query_scalar(
                    "SELECT id FROM assets WHERE path=? AND missing=0 AND deleted_ms IS NULL AND purged=0",
                )
                .bind(text.as_ref())
                .fetch_optional(&self.db)
                .await?;
                if let Some(id) = id {
                    ids.insert(id);
                } else {
                    external.push(raw);
                }
            }
        }
        Ok((ids.into_iter().collect(), external))
    }

    /// A lightweight list of registered directories, including empty ones.
    pub async fn navigation_folders(&self) -> Result<Vec<String>> {
        let roots = self.active_source_paths().await?;
        let directory = self.directory.clone();
        Ok(tokio::task::spawn_blocking(move || {
            let mut paths = std::collections::BTreeSet::new();
            for root in roots {
                for entry in walkdir::WalkDir::new(root)
                    .follow_root_links(false)
                    .into_iter()
                    .filter_entry(|entry| {
                        entry.file_type().is_dir()
                            && !crate::storage::is_recycle_path(entry.path())
                            && plain_dir(entry.path(), &directory)
                    })
                    .filter_map(Result::ok)
                {
                    paths.insert(entry.path().to_string_lossy().into_owned());
                }
            }
            paths.into_iter().collect()
        })
        .await?)
    }

    pub async fn folders(&self, path: String) -> Result<Vec<FolderEntry>> {
        let path = PathBuf::from(path).canonicalize()?;
        let roots = self.active_source_paths().await?;
        ensure!(
            roots.iter().any(|s| path.starts_with(s)) && !path.starts_with(&self.directory),
            "登録済みフォルダの中から選んでください"
        );
        let directory = self.directory.clone();
        let mut folders = tokio::task::spawn_blocking(move || -> Result<Vec<FolderEntry>> {
            let mut folders = vec![];
            for entry in std::fs::read_dir(path)? {
                let entry = entry?;
                if plain_dir(&entry.path(), &directory) {
                    let subfolders = count_subfolders(&entry.path(), &directory);
                    folders.push(FolderEntry {
                        path: entry.path().to_string_lossy().into(),
                        name: entry.file_name().to_string_lossy().into(),
                        has_children: subfolders > 0,
                        subfolders,
                        files: 0,
                        previews: vec![],
                    });
                }
            }
            folders.sort_by(|a, b| {
                a.name
                    .to_lowercase()
                    .cmp(&b.name.to_lowercase())
                    .then(a.path.cmp(&b.path))
            });
            Ok(folders)
        })
        .await??;
        for folder in &mut folders {
            folder.previews = self.folder_previews(&folder.path).await?;
            folder.files = self.folder_file_count(&folder.path).await?;
        }
        Ok(folders)
    }

    /// Files shown in the library that sit directly in `folder`: within its
    /// path range (see `folder_previews`) with no further `\` after it.
    async fn folder_file_count(&self, folder: &str) -> Result<u32> {
        let folder = folder.trim_end_matches(['\\', '/']);
        let count: i64 = sqlx::query_scalar(
            r"SELECT COUNT(*) FROM assets WHERE path>? AND path<?
              AND instr(substr(path, ?), '\')=0
              AND deleted_ms IS NULL AND purged=0 AND missing=0
              AND format NOT IN (SELECT format FROM hidden_formats)",
        )
        .bind(format!(r"{folder}\"))
        .bind(format!("{folder}]"))
        .bind(folder.chars().count() as i64 + 2)
        .fetch_one(&self.db)
        .await?;
        Ok(count as u32)
    }

    /// Thumbnails of the first files (by path) anywhere under `folder`.
    /// A range on the path index: every path inside starts with `folder\`,
    /// and `]` is the character right after `\`.
    async fn folder_previews(&self, folder: &str) -> Result<Vec<String>> {
        let folder = folder.trim_end_matches(['\\', '/']);
        let rows: Vec<String> = sqlx::query_scalar(
            "SELECT thumbnail FROM assets WHERE path>? AND path<? AND thumbnail IS NOT NULL \
             AND deleted_ms IS NULL AND purged=0 AND missing=0 \
             AND format NOT IN (SELECT format FROM hidden_formats) ORDER BY path LIMIT 3",
        )
        .bind(format!(r"{folder}\"))
        .bind(format!("{folder}]"))
        .fetch_all(&self.db)
        .await?;
        Ok(rows)
    }
    pub async fn tags(&self) -> Result<Vec<TagEntry>> {
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT tags FROM assets WHERE tags<>'' AND deleted_ms IS NULL")
                .fetch_all(&self.db)
                .await?;
        tokio::task::spawn_blocking(move || {
            let mut counts = std::collections::BTreeMap::<String, u32>::new();
            for row in rows {
                let tags: std::collections::HashSet<_> = row
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                for tag in tags {
                    *counts.entry(tag.into()).or_default() += 1;
                }
            }
            Ok(counts
                .into_iter()
                .map(|(name, count)| TagEntry { name, count })
                .collect())
        })
        .await?
    }

    /// Tags that go with `tags`: those most often found on the same files,
    /// then the most used ones. Never one of `tags` itself.
    pub async fn related_tags(&self, tags: Vec<String>, limit: usize) -> Result<Vec<String>> {
        let rows: Vec<String> =
            sqlx::query_scalar("SELECT tags FROM assets WHERE tags<>'' AND deleted_ms IS NULL")
                .fetch_all(&self.db)
                .await?;
        tokio::task::spawn_blocking(move || {
            let given: std::collections::HashSet<&str> = tags.iter().map(|t| t.trim()).collect();
            // (files sharing a tag with `tags`, files overall) per tag.
            let mut scores = std::collections::HashMap::<String, (u32, u32)>::new();
            for row in &rows {
                let on_file: std::collections::HashSet<&str> = row
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                let related = on_file.iter().any(|t| given.contains(t));
                for tag in on_file.iter().filter(|t| !given.contains(*t)) {
                    let score = scores.entry((*tag).into()).or_default();
                    score.0 += related as u32;
                    score.1 += 1;
                }
            }
            let mut ranked: Vec<(String, (u32, u32))> = scores.into_iter().collect();
            ranked.sort_by(|(a, x), (b, y)| y.cmp(x).then_with(|| a.cmp(b)));
            Ok(ranked.into_iter().take(limit).map(|(tag, _)| tag).collect())
        })
        .await?
    }
}

impl Catalog {
    pub async fn validated_folder(&self, path: String) -> Result<PathBuf> {
        let original = PathBuf::from(path);
        for ancestor in original.ancestors() {
            if ancestor.as_os_str().is_empty() {
                continue;
            }
            let meta = std::fs::symlink_metadata(ancestor)?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                ensure!(
                    meta.file_attributes() & 0x400 == 0,
                    "リンクされたフォルダは操作できません"
                );
            }
            #[cfg(not(windows))]
            ensure!(
                !meta.file_type().is_symlink(),
                "リンクされたフォルダは操作できません"
            );
        }
        let path = original.canonicalize()?;
        let roots = self.active_source_paths().await?;
        ensure!(
            path.is_dir()
                && roots.iter().any(|root| path.starts_with(root))
                && !path.starts_with(&self.directory),
            "登録済みフォルダの中から選んでください"
        );
        Ok(path)
    }
    pub async fn create_subfolder(&self, parent: String, name: String) -> Result<FolderEntry> {
        self.create_subfolder_with_numbering(parent, name, false)
            .await
    }

    pub async fn create_subfolder_with_numbering(
        &self,
        parent: String,
        name: String,
        unique_name: bool,
    ) -> Result<FolderEntry> {
        let _write = self.mutation_gate.write().await;
        let parent = self.validated_folder(parent).await?;
        // create_dir reserves the name on disk, including when another program
        // is creating folders at the same time.
        for candidate in crate::naming::numbered_candidates(&name, "") {
            crate::naming::validate_filename(&candidate)?;
            let target = parent.join(&candidate);
            match tokio::fs::create_dir(&target).await {
                Ok(()) => {
                    return Ok(FolderEntry {
                        path: target.to_string_lossy().into(),
                        name: candidate,
                        has_children: false,
                        subfolders: 0,
                        files: 0,
                        previews: vec![],
                    });
                }
                Err(error) if unique_name && error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
        }
        unreachable!("folder name candidates are unbounded")
    }
    /// Renames a real folder inside a registered folder (or a registered folder
    /// itself) on disk. The library follows it the way it follows a folder
    /// renamed in Explorer: the caller hands both paths to a change job, which
    /// matches the files by their file IDs, so tags and IDs stay.
    /// Returns the new path in the form `path` was given.
    pub async fn rename_folder(&self, path: String, name: String) -> Result<String> {
        let _write = self.mutation_gate.write().await;
        crate::naming::validate_filename(&name)?;
        let folder = self.validated_folder(path.clone()).await?;
        let parent = folder
            .parent()
            .context("ドライブそのものの名前は変更できません")?;
        let target = parent.join(&name);
        let unchanged = folder
            .file_name()
            .is_some_and(|n| n.to_string_lossy() == name);
        if unchanged {
            return Ok(path);
        }
        // A change of case only is the same folder to Windows.
        let case_only = folder
            .file_name()
            .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(&name));
        ensure!(
            case_only || !target.try_exists()?,
            crate::error::AppError::new(
                crate::error::ErrorCode::AlreadyExists,
                "同じ名前のフォルダかファイルがすでにあります"
            )
        );
        ensure!(
            !target.starts_with(&self.directory),
            "アプリの管理フォルダは指定できません"
        );
        let (from, to) = (folder.clone(), target.clone());
        tokio::task::spawn_blocking(move||std::fs::rename(&from,&to)).await?.map_err(|e|{
     if e.raw_os_error()==Some(5)||e.raw_os_error()==Some(32){anyhow::anyhow!("フォルダが使用中のため名前を変更できません。中のファイルを開いているアプリを閉じてから再試行してください")}else{anyhow::Error::from(e).context("フォルダの名前を変更できませんでした")}
   })?;
        let given = PathBuf::from(&path);
        Ok(given
            .parent()
            .unwrap_or(parent)
            .join(&name)
            .to_string_lossy()
            .into())
    }
    pub async fn selection_paths(&self, selection: crate::selection::Selection) -> Result<String> {
        let ids = self.resolve_selection(&selection).await?;
        let mut paths = std::collections::HashMap::new();
        for chunk in ids.chunks(400) {
            let mut q =
                sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT id,path FROM assets WHERE id IN (");
            let mut values = q.separated(",");
            for id in chunk {
                values.push_bind(id);
            }
            values.push_unseparated(")");
            for (id, path) in q
                .build_query_as::<(String, String)>()
                .fetch_all(&self.db)
                .await?
            {
                paths.insert(id, path);
            }
        }
        let mut result = String::new();
        for id in ids {
            if let Some(path) = paths.get(&id) {
                ensure!(
                    result.len() + path.len() + 2 <= 32 * 1024 * 1024,
                    "コピーするパスが多すぎます。選択範囲を絞ってください"
                );
                if !result.is_empty() {
                    result.push_str("\r\n");
                }
                result.push_str(path);
            }
        }
        Ok(result)
    }
}
