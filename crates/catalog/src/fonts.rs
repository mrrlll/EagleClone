use crate::Catalog;
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::{fs::File, io::Read, path::Path};
#[derive(Clone, Serialize, ts_rs::TS)]
pub struct FontInfo {
    pub family: String,
    pub style: String,
    pub full_name: String,
    pub glyph_count: u32,
    pub units_per_em: u16,
    pub glyphs: String,
}
pub fn supported(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "ttf" | "otf"))
}
pub(crate) fn data(mut file: File) -> Result<Vec<u8>> {
    ensure!(
        file.metadata()?.len() <= 64 * 1024 * 1024,
        "フォントは64MiBまで表示できます"
    );
    let mut bytes = vec![];
    file.by_ref()
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() <= 64 * 1024 * 1024, "フォントが大きすぎます");
    Ok(bytes)
}
pub(crate) fn info(bytes: &[u8]) -> Result<FontInfo> {
    let face = ttf_parser::Face::parse(bytes, 0).context("フォントを解析できません")?;
    let name = |id| {
        face.names()
            .into_iter()
            .filter(|n| n.name_id == id)
            .find_map(|n| n.to_string())
            .unwrap_or_default()
    };
    let mut glyphs = String::new();
    for range in [0x20..=0x024f, 0x3040..=0x30ff, 0x4e00..=0x4eff] {
        for code in range {
            if let Some(ch) = char::from_u32(code) {
                if face.glyph_index(ch).is_some() {
                    glyphs.push(ch);
                }
            }
        }
    }
    Ok(FontInfo {
        family: name(1),
        style: name(2),
        full_name: name(4),
        glyph_count: u32::from(face.number_of_glyphs()),
        units_per_em: face.units_per_em(),
        glyphs,
    })
}
fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
pub(crate) fn thumbnail(file: File, target: &Path) -> Result<(i64, i64)> {
    let bytes = data(file)?;
    let details = info(&bytes)?;
    let face = ttf_parser::Face::parse(&bytes, 0)?;
    let cjk = face.glyph_index('永').is_some();
    drop(face);
    let mut options = resvg::usvg::Options::default();
    options.fontdb_mut().load_font_data(bytes);
    let family = options
        .fontdb
        .faces()
        .next()
        .and_then(|f| f.families.first())
        .map(|f| f.0.clone())
        .unwrap_or(details.family);
    let lines = if cjk {
        ["永和九年", "歳在癸丑", "AaBbCcDd", "01234567"]
    } else {
        ["AaBbCc", "DdEeFf", "GgHhIi", "01234567"]
    };
    let mut svg = String::from(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="8" fill="#f2f1ed"/>"##,
    );
    for (i, line) in lines.iter().enumerate() {
        svg.push_str(&format!(
            r##"<text x="35" y="{}" font-family="{}" font-size="{}" fill="#303437">{}</text>"##,
            110 + i * 108,
            escape(&family),
            if cjk && i < 2 { 85 } else { 72 },
            line
        ));
    }
    svg.push_str("</svg>");
    crate::media::render_svg(&svg, &options, target)?;
    Ok((512, 512))
}
impl Catalog {
    pub async fn font_info(&self, id: &str) -> Result<FontInfo> {
        let _guard = self.mutation_gate.read().await;
        let path = self.validated_view_source(id).await?;
        ensure!(supported(&path), "フォントではありません");
        let file = crate::video::open_source(&path)?;
        tokio::task::spawn_blocking(move || info(&data(file)?)).await?
    }
}
