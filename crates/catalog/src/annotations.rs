use crate::{storage, Catalog};
use anyhow::{ensure, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Row, Sqlite, Transaction};
use std::collections::HashSet;
use ts_rs::TS;

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct AnnotationPoint {
    pub x: f64,
    pub y: f64,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AnnotationGeometry {
    Rectangle {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    Stroke {
        points: Vec<AnnotationPoint>,
    },
    Label {
        x: f64,
        y: f64,
        text: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct AnnotationShape {
    pub id: String,
    pub color: String,
    pub thickness: u8,
    pub geometry: AnnotationGeometry,
}
#[derive(Clone, Debug, Serialize, Deserialize, TS)]
pub struct AnnotationLayer {
    pub id: String,
    pub asset_id: String,
    pub name: String,
    pub revision: u32,
    pub source_token: String,
    pub current_token: String,
    pub width: u32,
    pub height: u32,
    pub shapes: Vec<AnnotationShape>,
    pub stale: bool,
}
#[derive(Clone, Serialize, TS)]
pub struct AnnotationHeader {
    pub id: String,
    pub name: String,
    pub revision: u32,
    pub stale: bool,
}
#[derive(Serialize, TS)]
pub struct AnnotationPage {
    pub asset_id: String,
    pub current_token: String,
    pub total: i64,
    pub layers: Vec<AnnotationHeader>,
}

fn label_search(shapes: &[AnnotationShape]) -> String {
    let labels: Vec<_> = shapes
        .iter()
        .filter_map(|shape| match &shape.geometry {
            AnnotationGeometry::Label { text, .. } => Some(crate::normalized(text)),
            _ => None,
        })
        .collect();
    labels.join("\n")
}

pub(crate) async fn backfill_search(tx: &mut Transaction<'_, Sqlite>) -> Result<()> {
    let mut cursor = None::<String>;
    loop {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT id,shapes FROM annotations WHERE id > coalesce(?, '') ORDER BY id LIMIT 64",
        )
        .bind(&cursor)
        .fetch_all(&mut **tx)
        .await?;
        if rows.is_empty() {
            return Ok(());
        }
        for (id, shapes) in rows {
            // Older damaged layers must not prevent the catalog from opening.
            if let Ok(shapes) = serde_json::from_str::<Vec<AnnotationShape>>(&shapes) {
                sqlx::query("UPDATE annotations SET search=? WHERE id=?")
                    .bind(label_search(&shapes))
                    .bind(&id)
                    .execute(&mut **tx)
                    .await?;
            }
            cursor = Some(id);
        }
    }
}
fn coordinate(n: f64) -> bool {
    n.is_finite() && (0.0..=1.0).contains(&n)
}
fn validate(layer: &AnnotationLayer) -> Result<()> {
    ensure!(uuid::Uuid::parse_str(&layer.id).is_ok(), "注釈IDが不正です");
    ensure!(
        !layer.name.trim().is_empty() && layer.name.chars().count() <= 128,
        "注釈名は1〜128文字にしてください"
    );
    ensure!(
        (1..=65536).contains(&layer.width) && (1..=65536).contains(&layer.height),
        "画像の寸法が不正です"
    );
    ensure!(
        layer.shapes.len() <= 1000,
        "1つの注釈レイヤーは1000項目までです"
    );
    let mut ids = HashSet::new();
    let mut points = 0usize;
    for shape in &layer.shapes {
        ensure!(
            uuid::Uuid::parse_str(&shape.id).is_ok() && ids.insert(&shape.id),
            "注釈項目のIDが不正または重複しています"
        );
        ensure!(
            shape.color.len() == 7
                && shape.color.starts_with('#')
                && shape.color[1..].bytes().all(|n| n.is_ascii_hexdigit()),
            "注釈の色が不正です"
        );
        ensure!(
            (1..=16).contains(&shape.thickness),
            "線の太さは1〜16にしてください"
        );
        let valid = match &shape.geometry {
            AnnotationGeometry::Rectangle {
                x,
                y,
                width,
                height,
            } => {
                coordinate(*x)
                    && coordinate(*y)
                    && coordinate(*width)
                    && coordinate(*height)
                    && *width > 0.0
                    && *height > 0.0
                    && x + width <= 1.000000001
                    && y + height <= 1.000000001
            }
            AnnotationGeometry::Stroke { points: line } => {
                points += line.len();
                line.len() >= 2
                    && line
                        .iter()
                        .all(|point| coordinate(point.x) && coordinate(point.y))
            }
            AnnotationGeometry::Label { x, y, text } => {
                coordinate(*x)
                    && coordinate(*y)
                    && !text.trim().is_empty()
                    && text.chars().count() <= 2000
            }
        };
        ensure!(
            valid && points <= 100000,
            "注釈の座標・文字数・点数が不正です"
        );
    }
    ensure!(
        serde_json::to_vec(&layer.shapes)?.len() <= 1024 * 1024,
        "注釈が大きすぎます"
    );
    Ok(())
}

impl Catalog {
    async fn annotation_source(&self, id: &str) -> Result<(String, std::fs::File)> {
        let path = self.validated_source(id).await?;
        ensure!(!crate::documents::is_html(&path), "HTML に画像注釈は追加できません");
        ensure!(
            !crate::video::supported(&path)
                && !path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case("pdf")),
            "画像の注釈は動画・PDFには使用できません"
        );
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1);
        }
        let file = options
            .open(&path)
            .context("参照画像を読めません。画像を編集中のアプリを確認して再試行してください")?;
        let expected: Option<String> = sqlx::query_scalar("SELECT identity FROM assets WHERE id=?")
            .bind(id)
            .fetch_one(&self.db)
            .await?;
        #[cfg(windows)]
        let identity = storage::identity_file(&file);
        #[cfg(not(windows))]
        let identity = storage::identity(&path);
        ensure!(
            identity == expected,
            "画像の参照先が変わりました。再走査してください"
        );
        let meta = file.metadata()?;
        ensure!(meta.is_file(), "画像ファイルがありません");
        let token = format!(
            "{:x}",
            Sha256::digest(format!(
                "{:?}:{}:{:?}",
                identity,
                meta.len(),
                meta.modified()?
            ))
        );
        Ok((token, file))
    }

    pub async fn annotation_layers(&self, asset_id: &str, offset: i64) -> Result<AnnotationPage> {
        let _guard = self.mutation_gate.read().await;
        let (token, _file) = self.annotation_source(asset_id).await?;
        let total = sqlx::query_scalar("SELECT count(*) FROM annotations WHERE asset_id=?")
            .bind(asset_id)
            .fetch_one(&self.db)
            .await?;
        let rows = sqlx::query("SELECT id,name,revision,source_token FROM annotations WHERE asset_id=? ORDER BY (source_token=?) DESC,updated_ms DESC,id LIMIT 64 OFFSET ?")
            .bind(asset_id).bind(&token).bind(offset.max(0)).fetch_all(&self.db).await?;
        Ok(AnnotationPage {
            asset_id: asset_id.into(),
            current_token: token.clone(),
            total,
            layers: rows
                .into_iter()
                .map(|row| AnnotationHeader {
                    id: row.get("id"),
                    name: row.get("name"),
                    revision: row.get::<i64, _>("revision") as u32,
                    stale: row.get::<String, _>("source_token") != token,
                })
                .collect(),
        })
    }
    pub async fn annotation_layer(&self, asset_id: &str, id: &str) -> Result<AnnotationLayer> {
        let _guard = self.mutation_gate.read().await;
        let (token, _file) = self.annotation_source(asset_id).await?;
        let row = sqlx::query("SELECT * FROM annotations WHERE asset_id=? AND id=?")
            .bind(asset_id)
            .bind(id)
            .fetch_optional(&self.db)
            .await?
            .ok_or_else(|| {
                anyhow::anyhow!(
                    "指定した注釈が見つかりません。別のレイヤーを選ぶか、新しく作成してください"
                )
            })?;
        let source: String = row.get("source_token");
        let layer = AnnotationLayer {
            id: id.into(),
            asset_id: asset_id.into(),
            name: row.get("name"),
            revision: row.get::<i64, _>("revision") as u32,
            stale: source != token,
            source_token: source,
            current_token: token,
            width: row.get::<i64, _>("width") as u32,
            height: row.get::<i64, _>("height") as u32,
            shapes: serde_json::from_str(&row.get::<String, _>("shapes"))?,
        };
        validate(&layer)?;
        Ok(layer)
    }
    pub async fn save_annotation_layer(
        &self,
        layer: AnnotationLayer,
        accept_source_change: bool,
    ) -> Result<AnnotationLayer> {
        validate(&layer)?;
        let _guard = self.mutation_gate.read().await;
        let (token, _file) = self.annotation_source(&layer.asset_id).await?;
        ensure!(
            token == layer.current_token,
            crate::error::AppError::new(
                crate::error::ErrorCode::Conflict,
                "編集中に画像が変更されました。注釈を読み直してください"
            )
        );
        let next = layer
            .revision
            .checked_add(1)
            .ok_or_else(|| anyhow::anyhow!("注釈の版が上限に達しました"))?;
        let mut tx = self.db.begin().await?;
        let row =
            sqlx::query("SELECT revision,source_token FROM annotations WHERE asset_id=? AND id=?")
                .bind(&layer.asset_id)
                .bind(&layer.id)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(row) = row {
            ensure!(
                row.get::<i64, _>("revision") == layer.revision as i64,
                crate::error::AppError::new(
                    crate::error::ErrorCode::Conflict,
                    "注釈は別の編集で更新されています。読み直してください"
                )
            );
            ensure!(
                row.get::<String, _>("source_token") == token || accept_source_change,
                crate::error::AppError::new(
                    crate::error::ErrorCode::Conflict,
                    "参照画像が変更されています。位置を確認してから保存してください"
                )
            );
            let changed = sqlx::query("UPDATE annotations SET name=?,revision=?,source_token=?,width=?,height=?,shapes=?,search=?,updated_ms=? WHERE id=? AND asset_id=? AND revision=?")
                .bind(&layer.name).bind(next as i64).bind(&token).bind(layer.width).bind(layer.height)
                .bind(serde_json::to_string(&layer.shapes)?).bind(label_search(&layer.shapes)).bind(now()).bind(&layer.id).bind(&layer.asset_id).bind(layer.revision as i64)
                .execute(&mut *tx).await?.rows_affected();
            ensure!(
                changed == 1,
                crate::error::AppError::new(
                    crate::error::ErrorCode::Conflict,
                    "注釈の更新が競合しました。読み直してください"
                )
            );
        } else {
            ensure!(
                layer.revision == 0,
                "注釈が削除または移動されています。読み直してください"
            );
            sqlx::query("INSERT INTO annotations(id,asset_id,name,revision,source_token,width,height,shapes,search,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?)")
                .bind(&layer.id).bind(&layer.asset_id).bind(&layer.name).bind(next as i64).bind(&token).bind(layer.width).bind(layer.height)
                .bind(serde_json::to_string(&layer.shapes)?).bind(label_search(&layer.shapes)).bind(now()).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(AnnotationLayer {
            revision: next,
            source_token: token.clone(),
            current_token: token,
            stale: false,
            ..layer
        })
    }
    pub async fn delete_annotation_layer(
        &self,
        asset_id: &str,
        id: &str,
        revision: u32,
    ) -> Result<()> {
        let _guard = self.mutation_gate.read().await;
        let result =
            sqlx::query("DELETE FROM annotations WHERE asset_id=? AND id=? AND revision=?")
                .bind(asset_id)
                .bind(id)
                .bind(revision as i64)
                .execute(&self.db)
                .await?;
        ensure!(
            result.rows_affected() == 1,
            crate::error::AppError::new(
                crate::error::ErrorCode::Conflict,
                "注釈は変更または削除されています。読み直してください"
            )
        );
        Ok(())
    }
}
fn now() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
        * 1000.
}

pub(crate) async fn transfer(tx: &mut Transaction<'_, Sqlite>, from: &str, to: &str) -> Result<()> {
    sqlx::query("UPDATE annotations SET asset_id=? WHERE asset_id=?")
        .bind(to)
        .bind(from)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
