use anyhow::{ensure, Result};

#[derive(Debug, PartialEq, serde::Serialize, ts_rs::TS)]
pub struct PaletteColor {
    pub hex: String,
    pub weight: Option<f64>,
}

pub fn rgb_lab(rgb: [u8; 3]) -> [f64; 3] {
    let [r, g, b] = rgb.map(|v| {
        let s = f64::from(v) / 255.0;
        if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        }
    });
    let f = |v: f64| {
        if v > 0.008856 {
            v.cbrt()
        } else {
            7.787 * v + 16.0 / 116.0
        }
    };
    let x = f((r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047);
    let y = f(r * 0.2126729 + g * 0.7151522 + b * 0.0721750);
    let z = f((r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883);
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}
pub fn hex_lab(hex: &str) -> Result<[f64; 3]> {
    let s = hex.trim_start_matches('#');
    ensure!(
        s.len() == 6 && s.is_ascii(),
        "色は#RRGGBB形式で指定してください"
    );
    Ok(rgb_lab([
        u8::from_str_radix(&s[0..2], 16)?,
        u8::from_str_radix(&s[2..4], 16)?,
        u8::from_str_radix(&s[4..6], 16)?,
    ]))
}

fn lab_hex([l, a, b]: [f64; 3]) -> String {
    let y = (l + 16.0) / 116.0;
    let inverse = |v: f64| {
        if v.powi(3) > 0.008856 {
            v.powi(3)
        } else {
            (v - 16.0 / 116.0) / 7.787
        }
    };
    let x = inverse(y + a / 500.0) * 0.95047;
    let z = inverse(y - b / 200.0) * 1.08883;
    let y = inverse(y);
    let [r, g, b] = [
        x * 3.2404542 - y * 1.5371385 - z * 0.4985314,
        -x * 0.9692660 + y * 1.8760108 + z * 0.0415560,
        x * 0.0556434 - y * 0.2040259 + z * 1.0572252,
    ]
    .map(|v| {
        let s = if v <= 0.0031308 {
            v * 12.92
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        };
        (s.clamp(0.0, 1.0) * 255.0).round() as u8
    });
    format!("#{r:02X}{g:02X}{b:02X}")
}

impl crate::Catalog {
    pub async fn asset_palette(&self, id: &str) -> Result<Vec<PaletteColor>> {
        let colors: Vec<(f64, f64, f64, Option<String>)> =
            sqlx::query_as("SELECT c.l,c.a,c.b,a.thumbnail FROM asset_colors c JOIN assets a ON a.id=c.asset_id WHERE c.asset_id=? ORDER BY c.rowid")
                .bind(id)
                .fetch_all(&self.db)
                .await?;
        let weights = match colors.first().and_then(|row| row.3.clone()) {
            Some(path) => {
                tokio::task::spawn_blocking(move || {
                    let (bins, total) = color_bins(std::path::Path::new(&path)).ok()?;
                    Some(
                        bins.into_iter()
                            .map(|(rgb, count)| {
                                let [r, g, b] = rgb.map(|v| v * 32 + 16);
                                (
                                    format!("#{r:02X}{g:02X}{b:02X}"),
                                    f64::from(count) / f64::from(total),
                                )
                            })
                            .collect::<std::collections::HashMap<_, _>>(),
                    )
                })
                .await?
            }
            None => None,
        };
        Ok(colors
            .into_iter()
            .map(|(l, a, b, _)| {
                let hex = lab_hex([l, a, b]);
                let weight = weights
                    .as_ref()
                    .and_then(|values| values.get(&hex).copied());
                PaletteColor { hex, weight }
            })
            .collect())
    }
}

type ColorBin = ([u8; 3], u32);

fn color_bins(path: &std::path::Path) -> Result<(Vec<ColorBin>, u32)> {
    let img = image::open(path)?.thumbnail(64, 64).to_rgba8();
    let mut bins = std::collections::HashMap::<[u8; 3], u32>::new();
    for p in img.pixels().filter(|p| p[3] > 128) {
        *bins.entry([p[0] / 32, p[1] / 32, p[2] / 32]).or_default() += 1;
    }
    let mut bins: Vec<_> = bins.into_iter().collect();
    bins.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let total = bins.iter().map(|bin| bin.1).sum();
    Ok((bins, total))
}

pub fn dominant(path: &std::path::Path) -> Result<Vec<[f64; 3]>> {
    let (bins, _) = color_bins(path)?;
    Ok(bins
        .into_iter()
        .take(5)
        .map(|(rgb, _)| rgb_lab(rgb.map(|v| v * 32 + 16)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stored_palette_keeps_dominant_order_and_exact_filter_centers() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let cat = crate::Catalog::open(dir.path()).await?;
        sqlx::query("INSERT INTO assets(id,path,name) VALUES('image','image.png','image')")
            .execute(&cat.db)
            .await?;
        for hex in ["#F01050", "#1030D0"] {
            let [l, a, b] = hex_lab(hex)?;
            sqlx::query("INSERT INTO asset_colors VALUES('image',?,?,?)")
                .bind(l)
                .bind(a)
                .bind(b)
                .execute(&cat.db)
                .await?;
        }
        let palette = cat.asset_palette("image").await?;
        assert_eq!(
            palette
                .iter()
                .map(|color| color.hex.as_str())
                .collect::<Vec<_>>(),
            ["#F01050", "#1030D0"]
        );
        assert!(palette.iter().all(|color| color.weight.is_none()));
        assert!(cat.asset_palette("unknown").await?.is_empty());
        for PaletteColor { hex, .. } in palette {
            let filter = crate::search::Filter::Color {
                hex,
                tolerance: 0.1,
            };
            assert_eq!(cat.matching_ids(&filter).await?, ["image"]);
        }
        let thumbnail = dir.path().join("palette.png");
        image::RgbImage::from_fn(64, 64, |x, _| {
            image::Rgb(if x < 48 { [240, 16, 80] } else { [16, 48, 208] })
        })
        .save(&thumbnail)?;
        sqlx::query("UPDATE assets SET thumbnail=? WHERE id='image'")
            .bind(thumbnail.to_string_lossy().as_ref())
            .execute(&cat.db)
            .await?;
        let palette = cat.asset_palette("image").await?;
        assert_eq!(palette[0].weight, Some(0.75));
        assert_eq!(palette[1].weight, Some(0.25));
        for r in (16..=240).step_by(32) {
            for g in (16..=240).step_by(32) {
                for b in (16..=240).step_by(32) {
                    assert_eq!(
                        lab_hex(rgb_lab([r, g, b])),
                        format!("#{r:02X}{g:02X}{b:02X}")
                    );
                }
            }
        }
        Ok(())
    }
}
