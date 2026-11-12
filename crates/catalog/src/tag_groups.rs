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
    pub tags: Vec<String>,
}

impl Catalog {
    pub async fn tag_groups(&self) -> Result<Vec<TagGroup>> {
        let groups = sqlx::query("SELECT id,name,color FROM tag_groups ORDER BY position,name COLLATE NOCASE,id")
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
            sqlx::query("INSERT INTO tag_groups(id,name,color,position) VALUES(?,?,?,(SELECT coalesce(max(position),0)+1 FROM tag_groups))")
                .bind(&group.id).bind(&group.name).bind(&group.color)
                .execute(&self.db).await?;
        } else {
            let changed = sqlx::query("UPDATE tag_groups SET name=?,color=? WHERE id=?")
                .bind(&group.name).bind(&group.color).bind(&group.id)
                .execute(&self.db).await?.rows_affected();
            ensure!(changed == 1, "タググループが見つかりません");
        }
        group.tags = sqlx::query_scalar("SELECT tag FROM tag_group_members WHERE group_id=? ORDER BY tag COLLATE NOCASE")
            .bind(&group.id).fetch_all(&self.db).await?;
        Ok(group)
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
