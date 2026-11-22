use crate::{search::Filter, Catalog};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub filter: Option<Filter>,
}

/// How many files a folder shows.
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct CollectionCount {
    pub id: String,
    pub count: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn numbered_collections_only_consider_siblings() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cat = Catalog::open(dir.path()).await?;
        let folder = |name: &str, parent_id| Collection {
            id: String::new(),
            name: name.into(),
            parent_id,
            filter: None,
        };
        let name = "新しいフォルダー";
        let parent = cat.save_collection(folder(name, None)).await?;
        let create = || {
            cat.save_collection_with_numbering(folder(name, Some(parent.id.clone())), true)
        };
        let (a, b) = tokio::try_join!(create(), create())?;
        let mut actual = [a.name, b.name];
        actual.sort();
        assert_eq!(actual, [name.to_owned(), format!("{name} (2)")]);
        Ok(())
    }

    #[tokio::test]
    async fn membership_survives_rename_reparent_and_collection_deletion_keeps_original(
    ) -> Result<()> {
        let dir = tempfile::tempdir()?;
        let source = dir.path().join("原本.png");
        image::RgbImage::from_pixel(20, 12, image::Rgb([80, 120, 160])).save(&source)?;
        let original = std::fs::read(&source)?;
        let cat = Catalog::open(&dir.path().join("library")).await?;
        cat.register(vec![source.to_string_lossy().into()]).await?;
        let asset = cat.query("原本".into(), 0, None).await?.items.remove(0);
        cat.update(
            asset.id.clone(),
            asset.name,
            "タグ".into(),
            "メモ".into(),
            3,
        )
        .await?;
        let a = cat
            .save_collection(Collection {
                id: "".into(),
                name: "  資料  ".into(),
                parent_id: None,
                filter: None,
            })
            .await?;
        assert_eq!(a.name, "資料");
        let mut b = cat
            .save_collection(Collection {
                id: "".into(),
                name: "写真".into(),
                parent_id: Some(a.id.clone()),
                filter: None,
            })
            .await?;
        let smart = cat
            .save_collection(Collection {
                id: "".into(),
                name: "検索".into(),
                parent_id: None,
                filter: Some(Filter::All { rules: vec![] }),
            })
            .await?;
        cat.assign_collection(a.id.clone(), vec![asset.id.clone()], false)
            .await?;
        cat.assign_collection(b.id.clone(), vec![asset.id.clone()], false)
            .await?;
        assert!(cat
            .assign_collection(smart.id, vec![asset.id.clone()], false)
            .await
            .is_err());
        assert_eq!(cat.asset_collections(&asset.id).await?.len(), 2);
        let mut renamed = a.clone();
        renamed.name = "参考資料".into();
        cat.save_collection(renamed.clone()).await?;
        assert!(cat
            .asset_collections(&asset.id)
            .await?
            .iter()
            .any(|c| c.name == "参考資料"));
        renamed.parent_id = Some(b.id.clone());
        assert!(cat.save_collection(renamed).await.is_err());
        assert!(cat.delete_collection(a.id.clone()).await.is_err());
        b.parent_id = None;
        cat.save_collection(b.clone()).await?;
        cat.delete_collection(a.id).await?;
        let remaining = cat.asset_collections(&asset.id).await?;
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].id, b.id);
        cat.assign_collection(b.id, vec![asset.id.clone()], true)
            .await?;
        assert!(cat.asset_collections(&asset.id).await?.is_empty());
        let unchanged = cat.asset(&asset.id).await?;
        assert_eq!(
            (unchanged.tags, unchanged.note, unchanged.rating),
            ("タグ".into(), "メモ".into(), 3)
        );
        assert_eq!(std::fs::read(&source)?, original);
        Ok(())
    }
}
impl Catalog {
    pub async fn asset_collections(&self, asset_id: &str) -> Result<Vec<Collection>> {
        Ok(sqlx::query("SELECT c.id,c.name,c.parent_id FROM collections c JOIN collection_assets ca ON ca.collection_id=c.id WHERE ca.asset_id=? AND c.filter IS NULL ORDER BY c.name,c.id")
            .bind(asset_id).fetch_all(&self.db).await?.into_iter().map(|r| Collection {
                id: r.get("id"), name: r.get("name"), parent_id: r.get("parent_id"), filter: None,
            }).collect())
    }
    pub async fn collections(&self) -> Result<Vec<Collection>> {
        sqlx::query("SELECT * FROM collections ORDER BY name,id")
            .fetch_all(&self.db)
            .await?
            .into_iter()
            .map(|r| {
                let raw: Option<String> = r.get("filter");
                Ok(Collection {
                    id: r.get("id"),
                    name: r.get("name"),
                    parent_id: r.get("parent_id"),
                    filter: raw.map(|s| serde_json::from_str(&s)).transpose()?,
                })
            })
            .collect()
    }
    /// Counts for every folder. Ordinary folders include their subfolders; a
    /// smart folder whose saved rules no longer validate counts as zero.
    pub async fn collection_counts(&self) -> Result<Vec<CollectionCount>> {
        let mut counts = vec![];
        for collection in self.collections().await? {
            let filter = collection.filter.unwrap_or(Filter::Collection {
                id: collection.id.clone(),
            });
            counts.push(CollectionCount {
                id: collection.id,
                count: self.count(&filter).await.unwrap_or(0),
            });
        }
        Ok(counts)
    }
    pub async fn save_collection(&self, collection: Collection) -> Result<Collection> {
        self.save_collection_with_numbering(collection, false).await
    }

    pub async fn rename_collection(&self, id: String, name: String) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        ensure!(!name.trim().is_empty(), "フォルダ名を入力してください");
        crate::operations::validate_filename(&name)?;
        let (current, parent): (String, Option<String>) =
            sqlx::query_as("SELECT name,parent_id FROM collections WHERE id=? AND filter IS NULL")
                .bind(&id)
                .fetch_one(&self.db)
                .await?;
        if name == current {
            return Ok(());
        }
        let duplicate: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM collections WHERE parent_id IS ? AND id<>? AND name=? COLLATE NOCASE)",
        )
        .bind(parent)
        .bind(&id)
        .bind(&name)
        .fetch_one(&self.db)
        .await?;
        ensure!(!duplicate, "同じ名前のフォルダがあります");
        sqlx::query("UPDATE collections SET name=? WHERE id=?")
            .bind(name)
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }

    pub async fn save_collection_with_numbering(
        &self,
        mut collection: Collection,
        unique_name: bool,
    ) -> Result<Collection> {
        let _guard = self.mutation_gate.write().await;
        ensure!(
            !collection.name.trim().is_empty(),
            "フォルダ名を入力してください"
        );
        collection.name = collection.name.trim().to_string();
        if collection.id.is_empty() {
            if unique_name {
                let siblings: Vec<String> = sqlx::query_scalar(
                    "SELECT name FROM collections WHERE parent_id IS ?",
                )
                .bind(&collection.parent_id)
                .fetch_all(&self.db)
                .await?;
                let names: std::collections::HashSet<_> =
                    siblings.iter().map(String::as_str).collect();
                let name = crate::navigation::folder_name_candidates(&collection.name)
                    .find(|candidate| !names.contains(candidate.as_str()))
                    .expect("a finite set of siblings cannot use every name");
                collection.name = name;
            }
            collection.id = uuid::Uuid::new_v4().to_string();
        }
        if let Some(parent) = &collection.parent_id {
            ensure!(parent != &collection.id, "自分自身を親にできません");
            let mut cursor = Some(parent.clone());
            let mut visited = std::collections::HashSet::new();
            while let Some(id) = cursor {
                ensure!(
                    id != collection.id && visited.insert(id.clone()),
                    "フォルダ階層が循環しています"
                );
                let row = sqlx::query("SELECT parent_id,filter FROM collections WHERE id=?")
                    .bind(id)
                    .fetch_optional(&self.db)
                    .await?
                    .ok_or_else(|| anyhow::anyhow!("親フォルダがありません"))?;
                ensure!(
                    row.get::<Option<String>, _>("filter").is_none(),
                    "スマートフォルダの下には作成できません"
                );
                cursor = row.get("parent_id");
            }
        }
        if let Some(filter) = &collection.filter {
            let children: i64 =
                sqlx::query_scalar("SELECT count(*) FROM collections WHERE parent_id=?")
                    .bind(&collection.id)
                    .fetch_one(&self.db)
                    .await?;
            ensure!(
                children == 0,
                "サブフォルダがあるためスマートフォルダに変更できません"
            );
            self.search(crate::search::SearchRequest {
                filter: filter.clone(),
                ..Default::default()
            })
            .await?;
        }
        sqlx::query("INSERT INTO collections VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id,filter=excluded.filter")
            .bind(&collection.id).bind(collection.name.trim()).bind(&collection.parent_id).bind(collection.filter.as_ref().map(serde_json::to_string).transpose()?).execute(&self.db).await?;
        Ok(collection)
    }
    pub async fn assign_collection(
        &self,
        id: String,
        asset_ids: Vec<String>,
        remove: bool,
    ) -> Result<()> {
        self.assign_selection(
            id,
            crate::selection::Selection::Ids { ids: asset_ids },
            remove,
        )
        .await?;
        Ok(())
    }
    pub async fn delete_collection(&self, id: String) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        let count: i64 = sqlx::query_scalar("SELECT count(*) FROM collections WHERE parent_id=?")
            .bind(&id)
            .fetch_one(&self.db)
            .await?;
        ensure!(count == 0, "サブフォルダを移動または削除してください");
        let mut tx = self.db.begin().await?;
        sqlx::query("DELETE FROM collection_assets WHERE collection_id=?")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM collections WHERE id=?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
}
