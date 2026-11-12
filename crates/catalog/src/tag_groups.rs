//! Tag groups: named, coloured sets of tag names for organising the tag list.
//! A tag can be in several groups. Groups do not change which files carry a tag.
use crate::Catalog;
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::Row;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct TagGroup {
    pub id: String,
    pub name: String,
    /// "#rrggbb", or None for the default colour.
    pub color: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

impl Catalog {
    pub async fn tag_groups(&self) -> Result<Vec<TagGroup>> {
        let groups = sqlx::query("SELECT id,name,color,description FROM tag_groups ORDER BY position,name COLLATE NOCASE,id")
            .fetch_all(&self.db)
            .await?;
        let members = sqlx::query("SELECT group_id,tag FROM tag_group_members ORDER BY tag COLLATE NOCASE")
            .fetch_all(&self.db)
            .await?;
        Ok(groups
            .into_iter()
            .map(|row| {
                let id: String = row.get("id");
                TagGroup {
                    tags: members
                        .iter()
                        .filter(|m| m.get::<String, _>("group_id") == id)
                        .map(|m| m.get("tag"))
                        .collect(),
                    id,
                    name: row.get("name"),
                    color: row.get("color"),
                    description: row.get("description"),
                }
            })
            .collect())
    }
    /// Creates (empty id) or renames/recolours a group. Membership is unchanged.
    pub async fn save_tag_group(&self, mut group: TagGroup) -> Result<TagGroup> {
        let _guard = self.mutation_gate.write().await;
        group.name = group.name.trim().to_string();
        ensure!(
            !group.name.is_empty() && group.name.len() <= 256,
            "グループ名を入力してください"
        );
        ensure!(group.description.len() <= 4096, "説明が長すぎます");
        if let Some(color) = &group.color {
            ensure!(
                color.len() == 7
                    && color.starts_with('#')
                    && color[1..].chars().all(|c| c.is_ascii_hexdigit()),
                "色の指定が正しくありません"
            );
        }
        if group.id.is_empty() {
            group.id = uuid::Uuid::new_v4().to_string();
            sqlx::query("INSERT INTO tag_groups(id,name,color,description,position) VALUES(?,?,?,?,(SELECT coalesce(max(position),0)+1 FROM tag_groups))")
                .bind(&group.id).bind(&group.name).bind(&group.color).bind(&group.description)
                .execute(&self.db).await?;
        } else {
            let changed = sqlx::query("UPDATE tag_groups SET name=?,color=?,description=? WHERE id=?")
                .bind(&group.name).bind(&group.color).bind(&group.description).bind(&group.id)
                .execute(&self.db).await?.rows_affected();
            ensure!(changed == 1, "タググループが見つかりません");
        }
        group.tags = sqlx::query_scalar("SELECT tag FROM tag_group_members WHERE group_id=? ORDER BY tag COLLATE NOCASE")
            .bind(&group.id).fetch_all(&self.db).await?;
        Ok(group)
    }
    /// Puts the groups in the given order. Groups not listed keep their place after them.
    pub async fn reorder_tag_groups(&self, ids: Vec<String>) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        ensure!(ids.len() <= 10_000, "グループが多すぎます");
        let mut tx = self.db.begin().await?;
        sqlx::query("UPDATE tag_groups SET position=position+?")
            .bind(ids.len() as i64)
            .execute(&mut *tx)
            .await?;
        for (position, id) in ids.iter().enumerate() {
            sqlx::query("UPDATE tag_groups SET position=? WHERE id=?")
                .bind(position as i64)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        Ok(())
    }
    /// Favourite tags ("よく使うタグ"), by name.
    pub async fn tag_favorites(&self) -> Result<Vec<String>> {
        Ok(sqlx::query_scalar("SELECT tag FROM tag_favorites ORDER BY tag COLLATE NOCASE")
            .fetch_all(&self.db)
            .await?)
    }
    pub async fn set_tag_favorite(&self, tags: Vec<String>, favorite: bool) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        ensure!(tags.len() <= 10_000, "タグが多すぎます");
        let mut tx = self.db.begin().await?;
        for tag in tags {
            let tag = tag.trim().to_string();
            ensure!(!tag.is_empty() && !tag.contains(','), "タグ名が正しくありません");
            sqlx::query(if favorite {
                "INSERT OR IGNORE INTO tag_favorites(tag) VALUES(?)"
            } else {
                "DELETE FROM tag_favorites WHERE tag=?"
            })
            .bind(tag)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }
    pub async fn delete_tag_group(&self, id: String) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        sqlx::query("DELETE FROM tag_groups WHERE id=?")
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
    /// Adds tags to a group, or removes them with `remove`.
    pub async fn assign_tag_group(&self, id: String, tags: Vec<String>, remove: bool) -> Result<()> {
        let _guard = self.mutation_gate.write().await;
        ensure!(tags.len() <= 10_000, "タグが多すぎます");
        let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM tag_groups WHERE id=?)")
            .bind(&id).fetch_one(&self.db).await?;
        ensure!(exists, "タググループが見つかりません");
        let mut tx = self.db.begin().await?;
        for tag in tags {
            let tag = tag.trim().to_string();
            ensure!(!tag.is_empty() && !tag.contains(','), "タグ名が正しくありません");
            sqlx::query(if remove {
                "DELETE FROM tag_group_members WHERE group_id=? AND tag=?"
            } else {
                "INSERT OR IGNORE INTO tag_group_members(group_id,tag) VALUES(?,?)"
            })
            .bind(&id)
            .bind(tag)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }
}
