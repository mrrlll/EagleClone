use crate::Catalog;
use anyhow::{ensure, Result};
use serde::Serialize;
use std::path::PathBuf;
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct FolderEntry {
    pub path: String,
    pub name: String,
}
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct TagEntry {
    pub name: String,
    pub count: u32,
}
impl Catalog {
    pub async fn folders(&self, path: String) -> Result<Vec<FolderEntry>> {
        let path = PathBuf::from(path).canonicalize()?;
        let roots = self.active_source_paths().await?;
        ensure!(
            roots.iter().any(|s| path.starts_with(s)) && !path.starts_with(&self.directory),
            "登録済みフォルダの中から選んでください"
        );
        let directory = self.directory.clone();
        tokio::task::spawn_blocking(move || -> Result<Vec<FolderEntry>> {
            let mut folders = vec![];
            for entry in std::fs::read_dir(path)? {
                let entry = entry?;
                let meta = std::fs::symlink_metadata(entry.path())?;
                #[cfg(windows)]
                let reparse = {
                    use std::os::windows::fs::MetadataExt;
                    meta.file_attributes() & 0x400 != 0
                };
                #[cfg(not(windows))]
                let reparse = meta.file_type().is_symlink();
                if meta.is_dir() && !reparse && !entry.path().starts_with(&directory) {
                    folders.push(FolderEntry {
                        path: entry.path().to_string_lossy().into(),
                        name: entry.file_name().to_string_lossy().into(),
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
        .await?
    }
    pub async fn tags(&self) -> Result<Vec<TagEntry>> {
        let rows: Vec<String> = sqlx::query_scalar("SELECT tags FROM assets WHERE tags<>'' AND deleted_ms IS NULL")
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
}

impl Catalog {
 pub async fn validated_folder(&self,path:String)->Result<PathBuf>{
   let original=PathBuf::from(path);
   for ancestor in original.ancestors(){if ancestor.as_os_str().is_empty(){continue;}let meta=std::fs::symlink_metadata(ancestor)?;
   #[cfg(windows)] {use std::os::windows::fs::MetadataExt;ensure!(meta.file_attributes() & 0x400 == 0,"リンクされたフォルダは操作できません");}
   #[cfg(not(windows))] ensure!(!meta.file_type().is_symlink(),"リンクされたフォルダは操作できません");}
   let path=original.canonicalize()?;let roots=self.active_source_paths().await?;
   ensure!(path.is_dir() && roots.iter().any(|root|path.starts_with(root)) && !path.starts_with(&self.directory),"登録済みフォルダの中から選んでください");Ok(path)
 }
 pub async fn create_subfolder(&self,parent:String,name:String)->Result<FolderEntry>{
   let _write=self.mutation_gate.write().await;
   crate::operations::validate_filename(&name)?;
   let parent=self.validated_folder(parent).await?;let target=parent.join(&name);
   tokio::fs::create_dir(&target).await?;
   Ok(FolderEntry{path:target.to_string_lossy().into(),name})
 }
 pub async fn selection_paths(&self,selection:crate::selection::Selection)->Result<String>{
   let ids=self.resolve_selection(&selection).await?;let mut paths=std::collections::HashMap::new();
   for chunk in ids.chunks(400){let mut q=sqlx::QueryBuilder::<sqlx::Sqlite>::new("SELECT id,path FROM assets WHERE id IN (");let mut values=q.separated(",");for id in chunk{values.push_bind(id);}values.push_unseparated(")");for (id,path) in q.build_query_as::<(String,String)>().fetch_all(&self.db).await?{paths.insert(id,path);}}
   let mut result=String::new();for id in ids{if let Some(path)=paths.get(&id){ensure!(result.len()+path.len()+2<=32*1024*1024,"コピーするパスが多すぎます。選択範囲を絞ってください");if !result.is_empty(){result.push_str("\r\n");}result.push_str(path);}}Ok(result)
 }
}
