//! Text documents (txt, md, json) and sheets (csv, tsv, xlsx): which files
//! they are, how their text is decoded and encoded again, and thumbnails.
use crate::MediaKind;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::Read,
    path::Path,
    sync::{Arc, OnceLock},
};

pub const HTML: &[&str] = &["html", "htm"];
pub const TEXT: &[&str] = &["txt", "md", "markdown", "json"];
/// Sheets are a plugin: their files are registered only while it is on.
pub const SHEETS: &[&str] = &["csv", "tsv", "xlsx", "xlsm"];

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
pub fn is_html(path: &Path) -> bool {
    HTML.contains(&extension(path).as_str())
}

pub(crate) fn needs_thumbnail(path: &Path) -> bool {
    !is_html(path)
}

pub fn is_text(path: &Path) -> bool {
    TEXT.contains(&extension(path).as_str())
}
pub fn is_sheet(path: &Path) -> bool {
    SHEETS.contains(&extension(path).as_str())
}
pub fn is_csv(path: &Path) -> bool {
    matches!(extension(path).as_str(), "csv" | "tsv")
}
/// The kinds that enabled format plugins give their extensions, set when the
/// plugins change (`Catalog::apply_plugin_formats`). Process-wide, like the
/// app's own extension lists.
static PLUGIN_KINDS: std::sync::RwLock<std::collections::BTreeMap<String, MediaKind>> =
    std::sync::RwLock::new(std::collections::BTreeMap::new());
pub(crate) fn set_plugin_kinds(kinds: std::collections::BTreeMap<String, MediaKind>) {
    *PLUGIN_KINDS.write().unwrap_or_else(|e| e.into_inner()) = kinds;
}
/// Plugin extensions of `kind` (or, with `None`, of any kind but images).
pub(crate) fn plugin_extensions(kind: Option<&MediaKind>) -> Vec<String> {
    PLUGIN_KINDS
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .filter(|(_, k)| match kind {
            Some(kind) => *k == kind,
            None => **k != MediaKind::Image,
        })
        .map(|(extension, _)| extension.clone())
        .collect()
}

/// Whether the pop-out viewer window can show this file: PDFs, documents,
/// sheets and fonts (the readers of `src/app/readers.ts`).
pub fn opens_in_viewer_window(path: &Path) -> bool {
    matches!(
        kind_of(path),
        MediaKind::Font | MediaKind::Document | MediaKind::Sheet | MediaKind::Html
    ) || extension(path) == "pdf"
}

/// The kind of a file, from its extension (or the plugin that reads it).
pub fn kind_of(path: &Path) -> MediaKind {
    if is_html(path) {
        return MediaKind::Html;
    }
    if let Some(kind) = PLUGIN_KINDS
        .read()
        .unwrap_or_else(|e| e.into_inner())
        .get(&extension(path))
    {
        kind.clone()
    } else if crate::audio::supported(path) {
        MediaKind::Audio
    } else if crate::fonts::supported(path) {
        MediaKind::Font
    } else if crate::video::supported(path) {
        MediaKind::Video
    } else if is_text(path) {
        MediaKind::Document
    } else if is_sheet(path) {
        MediaKind::Sheet
    } else {
        MediaKind::Image
    }
}

/// Identifies one version of a file on disk: modified time and size.
pub fn revision(metadata: &std::fs::Metadata) -> String {
    let modified = metadata
        .modified()
        .ok()
        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    format!("{modified}-{}", metadata.len())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum TextEncoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    ShiftJis,
}
/// How a text file is laid out on disk, so a save writes it back the same way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TextLayout {
    pub encoding: TextEncoding,
    pub crlf: bool,
}
pub struct Decoded {
    /// With `\n` line endings.
    pub text: String,
    pub layout: TextLayout,
    /// Some bytes could not be decoded; saving would lose them.
    pub lossy: bool,
}
pub fn decode(bytes: &[u8]) -> Decoded {
    let (text, encoding, lossy) = if let Some(rest) = bytes.strip_prefix(b"\xEF\xBB\xBF") {
        let (text, _, lossy) = encoding_rs::UTF_8.decode(rest);
        (text.into_owned(), TextEncoding::Utf8Bom, lossy)
    } else if let Some(rest) = bytes.strip_prefix(b"\xFF\xFE") {
        let (text, lossy) = encoding_rs::UTF_16LE.decode_without_bom_handling(rest);
        (text.into_owned(), TextEncoding::Utf16Le, lossy)
    } else if let Some(rest) = bytes.strip_prefix(b"\xFE\xFF") {
        let (text, lossy) = encoding_rs::UTF_16BE.decode_without_bom_handling(rest);
        (text.into_owned(), TextEncoding::Utf16Be, lossy)
    } else if let Ok(text) = std::str::from_utf8(bytes) {
        (text.to_string(), TextEncoding::Utf8, false)
    } else {
        let (text, _, lossy) = encoding_rs::SHIFT_JIS.decode(bytes);
        if lossy {
            let (text, _, _) = encoding_rs::UTF_8.decode(bytes);
            (text.into_owned(), TextEncoding::Utf8, true)
        } else {
            (text.into_owned(), TextEncoding::ShiftJis, false)
        }
    };
    let crlf = text.contains("\r\n");
    Decoded {
        text: if crlf {
            text.replace("\r\n", "\n")
        } else {
            text
        },
        layout: TextLayout { encoding, crlf },
        lossy,
    }
}
pub fn encode(text: &str, layout: TextLayout) -> Result<Vec<u8>> {
    let text = text.replace("\r\n", "\n");
    let text = if layout.crlf {
        text.replace('\n', "\r\n")
    } else {
        text
    };
    Ok(match layout.encoding {
        TextEncoding::Utf8 => text.into_bytes(),
        TextEncoding::Utf8Bom => [b"\xEF\xBB\xBF".as_slice(), text.as_bytes()].concat(),
        TextEncoding::Utf16Le => [0xFF, 0xFE]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
            .collect(),
        TextEncoding::Utf16Be => [0xFE, 0xFF]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_be_bytes))
            .collect(),
        TextEncoding::ShiftJis => {
            let (bytes, _, unmappable) = encoding_rs::SHIFT_JIS.encode(&text);
            anyhow::ensure!(!unmappable, "Shift_JIS で保存できない文字が含まれています");
            bytes.into_owned()
        }
    })
}

/// Fonts for document thumbnails, loaded once: a few Japanese-capable fonts
/// rather than every installed one.
fn fonts() -> Arc<resvg::usvg::fontdb::Database> {
    static FONTS: OnceLock<Arc<resvg::usvg::fontdb::Database>> = OnceLock::new();
    FONTS
        .get_or_init(|| {
            let mut db = resvg::usvg::fontdb::Database::new();
            let windows = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
            for file in [
                "YuGothR.ttc",
                "YuGothB.ttc",
                "meiryo.ttc",
                "msgothic.ttc",
                "consola.ttf",
            ] {
                let _ = db.load_font_file(Path::new(&windows).join("Fonts").join(file));
            }
            if db.is_empty() {
                db.load_system_fonts();
            }
            Arc::new(db)
        })
        .clone()
}
fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
/// Cuts `text` to roughly `width` pixels at `size`, counting wide characters
/// as a full em and narrow ones as about half.
fn fit(text: &str, width: f32, size: f32) -> String {
    let mut used = 0.0;
    let mut out = String::new();
    for ch in text.chars() {
        let w = if ch.is_ascii() { 0.56 } else { 1.0 } * size;
        if used + w > width {
            out.push('…');
            break;
        }
        used += w;
        out.push(ch);
    }
    out
}
const SANS: &str = "'Yu Gothic', Meiryo, 'MS Gothic', sans-serif";
const MONO: &str = "Consolas, 'MS Gothic', monospace";
fn render(svg: &str, target: &Path) -> Result<(i64, i64)> {
    let mut options = resvg::usvg::Options::default();
    options.fontdb = fonts();
    crate::media::render_svg(svg, &options, target)?;
    Ok((512, 512))
}
fn head(mut file: File, limit: u64) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    file.by_ref().take(limit).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// A page with the first lines of the text. Markdown headings are bold and
/// larger; JSON is set in a monospaced font.
pub(crate) fn text_thumbnail(path: &Path, file: File, target: &Path) -> Result<(i64, i64)> {
    let decoded = decode(&head(file, 64 * 1024)?);
    let markdown = matches!(extension(path).as_str(), "md" | "markdown");
    let json = extension(path) == "json";
    let mut svg = String::from(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#fbfbf9"/>"##,
    );
    // Below the format badge the grid draws in the top-left corner.
    // `top` is the top of the next line, kept below the format badge.
    let mut top = 72.0;
    let mut in_code = false;
    for line in decoded.text.lines() {
        if top > 480.0 {
            break;
        }
        let line = line.replace('\t', "    ");
        let (text, size, bold, color, mono) = if markdown {
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") {
                in_code = !in_code;
                continue;
            }
            let level = trimmed.chars().take_while(|c| *c == '#').count();
            if !in_code && (1..=6).contains(&level) && trimmed[level..].starts_with(' ') {
                let size = [48.0, 42.0, 36.0, 32.0, 30.0, 30.0][level - 1];
                (
                    trimmed[level + 1..].to_string(),
                    size,
                    true,
                    "#1f2328",
                    false,
                )
            } else if !in_code && (trimmed.starts_with("- ") || trimmed.starts_with("* ")) {
                let indent = line.len() - trimmed.len();
                let task = trimmed[2..]
                    .strip_prefix("[ ] ")
                    .map(|t| format!("☐ {t}"))
                    .or_else(|| trimmed[2..].strip_prefix("[x] ").map(|t| format!("☑ {t}")))
                    .unwrap_or_else(|| format!("• {}", &trimmed[2..]));
                (
                    format!("{}{task}", " ".repeat(indent)),
                    28.0,
                    false,
                    "#30343a",
                    false,
                )
            } else {
                let plain = trimmed
                    .trim_start_matches("> ")
                    .replace("**", "")
                    .replace('`', "");
                (
                    plain,
                    28.0,
                    false,
                    if in_code { "#6b4e16" } else { "#30343a" },
                    in_code,
                )
            }
        } else {
            (
                line.clone(),
                if json { 24.0 } else { 28.0 },
                false,
                "#30343a",
                json,
            )
        };
        let fitted = fit(&text, 452.0, size);
        if !fitted.trim().is_empty() {
            svg.push_str(&format!(
                r##"<text x="30" y="{}" font-family="{}" font-size="{size}" font-weight="{}" fill="{color}" xml:space="preserve">{}</text>"##,
                top + size,
                if mono { MONO } else { SANS },
                if bold { 700 } else { 400 },
                escape(&fitted)
            ));
        }
        top += size * 1.5;
    }
    svg.push_str("</svg>");
    render(&svg, target)
}

/// The top-left corner of the first sheet as a small table.
pub(crate) fn sheet_thumbnail(path: &Path, file: File, target: &Path) -> Result<(i64, i64)> {
    let book = crate::sheets::Workbook::read(path, file).context("シートを読み込めません")?;
    // Few, large cells: the grid shows thumbnails at about a third of this size.
    let (rows, columns) = (9, 4);
    let (cell_w, cell_h, left) = (116.0, 52.0, 48.0);
    let mut svg = String::from(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#ffffff"/><rect width="512" height="52" fill="#f0f1f3"/><rect width="48" height="512" fill="#f0f1f3"/>"##,
    );
    for c in 0..columns {
        let x = left + c as f32 * cell_w;
        svg.push_str(&format!(
            r##"<text x="{}" y="34" text-anchor="middle" font-family="{SANS}" font-size="21" fill="#6b7078">{}</text><line x1="{x}" y1="0" x2="{x}" y2="512" stroke="#dcdfe3" stroke-width="1.5"/>"##,
            x + cell_w / 2.0,
            crate::sheets::column_name(c + 1)
        ));
    }
    for r in 0..rows {
        let y = (r + 1) as f32 * cell_h;
        svg.push_str(&format!(
            r##"<text x="24" y="{}" text-anchor="middle" font-family="{SANS}" font-size="20" fill="#6b7078">{}</text><line x1="0" y1="{y}" x2="512" y2="{y}" stroke="#dcdfe3" stroke-width="1.5"/>"##,
            y + 34.0,
            r + 1
        ));
        for c in 0..columns {
            let Some(cell) = book.preview_cell(0, r + 1, c + 1) else {
                continue;
            };
            if cell.text.is_empty() {
                continue;
            }
            let x = left + c as f32 * cell_w;
            let text = escape(&fit(&cell.text, cell_w - 14.0, 22.0));
            let (anchor, tx) = if cell.number {
                ("end", x + cell_w - 7.0)
            } else {
                ("start", x + 7.0)
            };
            if let Some(fill) = &cell.fill {
                svg.push_str(&format!(
                    r##"<rect x="{}" y="{}" width="{}" height="{}" fill="{}"/>"##,
                    x + 0.5,
                    y + 0.5,
                    cell_w - 1.0,
                    cell_h - 1.0,
                    escape(fill)
                ));
            }
            svg.push_str(&format!(
                r##"<text x="{tx}" y="{}" text-anchor="{anchor}" font-family="{SANS}" font-size="22" font-weight="{}" fill="#202326">{text}</text>"##,
                y + 34.0,
                if cell.bold { 700 } else { 400 }
            ));
        }
    }
    svg.push_str("</svg>");
    render(&svg, target)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn text_round_trips_in_its_own_encoding_and_line_endings() -> Result<()> {
        let samples: Vec<Vec<u8>> = vec![
            "a\nあ\n".as_bytes().to_vec(),
            b"\xEF\xBB\xBFa\r\n\xE3\x81\x82\r\n".to_vec(),
            encoding_rs::SHIFT_JIS
                .encode("日本語\r\nテキスト")
                .0
                .into_owned(),
            [0xFF, 0xFE]
                .into_iter()
                .chain("ab\nう".encode_utf16().flat_map(u16::to_le_bytes))
                .collect(),
        ];
        for bytes in samples {
            let decoded = decode(&bytes);
            assert!(!decoded.lossy);
            assert!(!decoded.text.contains('\r'));
            assert_eq!(encode(&decoded.text, decoded.layout)?, bytes);
        }
        assert_eq!(
            decode("日本語".as_bytes()).layout.encoding,
            TextEncoding::Utf8
        );
        let sjis = decode(&encoding_rs::SHIFT_JIS.encode("全角").0);
        assert_eq!(
            (sjis.text.as_str(), sjis.layout.encoding),
            ("全角", TextEncoding::ShiftJis)
        );
        assert!(encode("😀", sjis.layout).is_err());
        Ok(())
    }
}
