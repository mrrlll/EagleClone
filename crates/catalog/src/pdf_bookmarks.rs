use crate::{
    error::{AppError, ErrorCode},
    Catalog,
};
use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use sqlx::{Row, Sqlite, Transaction};
use ts_rs::TS;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
pub struct PdfTextAnchor {
    pub page: u32,
    pub text: String,
    pub prefix: String,
    pub suffix: String,
}

#[derive(Debug, Serialize, TS)]
pub struct PdfBookmark {
    pub id: String,
    pub page: u32,
    pub name: String,
    pub anchors: Vec<PdfTextAnchor>,
}

fn bookmark_name(name: &str) -> Result<&str> {
    let name = name.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 128,
        AppError::new(
            ErrorCode::InvalidInput,
            "ブックマーク名は1〜128文字にしてください"
        )
    );
    Ok(name)
}

impl Catalog {
    pub async fn pdf_bookmarks(&self, asset_id: &str) -> Result<Vec<PdfBookmark>> {
        let rows = sqlx::query(
            "SELECT CAST(id AS TEXT) AS id,page,name,anchors
             FROM pdf_bookmarks WHERE asset_id=? ORDER BY page,id",
        )
        .bind(asset_id)
        .fetch_all(&self.db)
        .await?;
        rows.into_iter()
            .map(|row| {
                let anchors: String = row.try_get("anchors")?;
                Ok(PdfBookmark {
                    id: row.try_get("id")?,
                    page: row.try_get("page")?,
                    name: row.try_get("name")?,
                    anchors: serde_json::from_str(&anchors)?,
                })
            })
            .collect()
    }

    pub async fn add_pdf_bookmark(
        &self,
        asset_id: &str,
        page: u32,
        name: &str,
        anchors: Vec<PdfTextAnchor>,
    ) -> Result<PdfBookmark> {
        let name = bookmark_name(name)?;
        ensure!(
            page > 0,
            AppError::new(ErrorCode::InvalidInput, "ページ番号が不正です")
        );
        ensure!(
            anchors.first().is_none_or(|anchor| anchor.page == page)
                && anchors.windows(2).all(|pair| pair[0].page < pair[1].page)
                && anchors.iter().all(|anchor| !anchor.text.trim().is_empty()),
            AppError::new(ErrorCode::InvalidInput, "選択したテキストの位置が不正です")
        );
        let _guard = self.mutation_gate.read().await;
        let id = sqlx::query_scalar::<_, i64>(
            "INSERT INTO pdf_bookmarks(asset_id,page,name,anchors)
             SELECT id,?,?,? FROM assets WHERE id=? AND format='pdf' AND purged=0 RETURNING id",
        )
        .bind(page)
        .bind(name)
        .bind(serde_json::to_string(&anchors)?)
        .bind(asset_id)
        .fetch_optional(&self.db)
        .await?
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "PDFが見つかりません"))?;
        Ok(PdfBookmark {
            id: id.to_string(),
            page,
            name: name.into(),
            anchors,
        })
    }

    pub async fn rename_pdf_bookmark(&self, asset_id: &str, id: &str, name: &str) -> Result<()> {
        let _guard = self.mutation_gate.read().await;
        let result = sqlx::query("UPDATE pdf_bookmarks SET name=? WHERE asset_id=? AND id=?")
            .bind(bookmark_name(name)?)
            .bind(asset_id)
            .bind(id)
            .execute(&self.db)
            .await?;
        ensure!(
            result.rows_affected() == 1,
            AppError::new(ErrorCode::NotFound, "ブックマークが見つかりません")
        );
        Ok(())
    }

    pub async fn delete_pdf_bookmark(&self, asset_id: &str, id: &str) -> Result<()> {
        let _guard = self.mutation_gate.read().await;
        sqlx::query("DELETE FROM pdf_bookmarks WHERE asset_id=? AND id=?")
            .bind(asset_id)
            .bind(id)
            .execute(&self.db)
            .await?;
        Ok(())
    }
}

pub(crate) async fn transfer(tx: &mut Transaction<'_, Sqlite>, from: &str, to: &str) -> Result<()> {
    sqlx::query("UPDATE pdf_bookmarks SET asset_id=? WHERE asset_id=?")
        .bind(to)
        .bind(from)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
