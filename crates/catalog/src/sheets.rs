//! CSV and Excel sheets, calculated with IronCalc.
//!
//! A sheet is opened into a session held in memory. Cells are read a window at
//! a time and edits recalculate the workbook. CSV files can be saved back;
//! Excel files cannot, because writing them would drop formatting, charts and
//! macros that the engine does not keep.
use crate::{
    documents::{self, TextLayout},
    Catalog,
};
use anyhow::{bail, ensure, Context, Result};
use ironcalc::base::{
    cell::CellValue,
    types::{CellType, Color, HorizontalAlignment},
    Model,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

const LOCALE: &str = "en";
const TIMEZONE: &str = "Asia/Tokyo";
const MAX_BYTES: u64 = 100 * 1024 * 1024;
const MAX_CELLS: usize = 2_000_000;

/// Sheets (by position) whose panes are frozen with state="frozenSplit":
/// `(sheet, rows, columns)`. Unreadable parts are skipped.
fn frozen_split_panes(xlsx: &[u8]) -> Vec<(u32, i32, i32)> {
    fn read(archive: &mut zip::ZipArchive<std::io::Cursor<&[u8]>>, name: &str) -> Option<String> {
        let mut entry = archive.by_name(name).ok()?;
        // Sheet views come first; very large sheets are not read whole.
        let mut text = String::new();
        entry.by_ref().take(64 * 1024 * 1024).read_to_string(&mut text).ok()?;
        Some(text)
    }
    let Ok(mut archive) = zip::ZipArchive::new(std::io::Cursor::new(xlsx)) else {
        return vec![];
    };
    let (Some(workbook), Some(rels)) = (
        read(&mut archive, "xl/workbook.xml"),
        read(&mut archive, "xl/_rels/workbook.xml.rels"),
    ) else {
        return vec![];
    };
    let (Ok(workbook), Ok(rels)) = (
        roxmltree::Document::parse(&workbook),
        roxmltree::Document::parse(&rels),
    ) else {
        return vec![];
    };
    let targets: HashMap<&str, &str> = rels
        .descendants()
        .filter(|n| n.has_tag_name("Relationship"))
        .filter_map(|n| Some((n.attribute("Id")?, n.attribute("Target")?)))
        .collect();
    let relationship = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    let mut found = vec![];
    for (index, sheet) in workbook
        .descendants()
        .filter(|n| n.has_tag_name("sheet"))
        .enumerate()
    {
        let Some(target) = sheet
            .attribute((relationship, "id"))
            .and_then(|id| targets.get(id))
        else {
            continue;
        };
        let path = match target.strip_prefix('/') {
            Some(absolute) => absolute.to_string(),
            None => format!("xl/{target}"),
        };
        let Some(xml) = read(&mut archive, &path) else {
            continue;
        };
        // Only the sheet views are needed; cut before the cell data.
        let head = xml
            .find("<sheetData")
            .map(|end| format!("{}</worksheet>", &xml[..end]))
            .unwrap_or(xml);
        let Ok(doc) = roxmltree::Document::parse(&head) else {
            continue;
        };
        let panes: Vec<_> = doc.descendants().filter(|n| n.has_tag_name("pane")).collect();
        if let [pane] = panes.as_slice() {
            if pane.attribute("state") == Some("frozenSplit") {
                let number = |name| {
                    pane.attribute(name)
                        .and_then(|v| v.parse::<f64>().ok())
                        .map_or(0, |v| v as i32)
                };
                found.push((index as u32, number("ySplit"), number("xSplit")));
            }
        }
    }
    found
}

pub fn column_name(mut column: i32) -> String {
    let mut name = String::new();
    while column > 0 {
        let rem = (column - 1) % 26;
        name.insert(0, (b'A' + rem as u8) as char);
        column = (column - 1) / 26;
    }
    name
}

struct Csv {
    delimiter: u8,
    layout: TextLayout,
    /// Cells as written in the file, so a save keeps values such as "007"
    /// and dates exactly as they were.
    raw: Vec<Vec<String>>,
    /// Rows or columns were inserted or deleted, so formulas are written from
    /// the engine (with their references moved) instead of from `raw`.
    restructured: bool,
}

pub struct Workbook {
    model: Model<'static>,
    csv: Option<Csv>,
}

/// What the thumbnail needs from a cell.
pub(crate) struct PreviewCell {
    pub text: String,
    pub number: bool,
    pub bold: bool,
    pub fill: Option<String>,
}

/// Text the engine should read literally: numbers with leading zeros and
/// long digit runs (IDs, phone numbers) would otherwise lose digits.
fn literal_input(value: &str) -> String {
    let digits = value.trim_start_matches(['-', '+']);
    let zero_padded = digits.len() > 1
        && digits.starts_with('0')
        && !digits.starts_with("0.")
        && digits.chars().all(|c| c.is_ascii_digit());
    let long = digits.len() > 15 && digits.chars().all(|c| c.is_ascii_digit());
    if zero_padded || long {
        format!("'{value}")
    } else {
        value.to_string()
    }
}

fn sniff_delimiter(path: &Path, text: &str) -> u8 {
    if path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("tsv"))
    {
        return b'\t';
    }
    let first = text.lines().next().unwrap_or("");
    [b',', b'\t', b';']
        .into_iter()
        .max_by_key(|d| first.matches(*d as char).count())
        .filter(|d| first.contains(*d as char))
        .unwrap_or(b',')
}

impl Workbook {
    pub fn read(path: &Path, file: File) -> Result<Self> {
        Self::from_bytes(path, &Self::read_bytes(file)?)
    }

    fn read_bytes(mut file: File) -> Result<Vec<u8>> {
        ensure!(
            file.metadata()?.len() <= MAX_BYTES,
            "シートは100MBまで開けます"
        );
        let mut bytes = vec![];
        file.read_to_end(&mut bytes)?;
        Ok(bytes)
    }
    fn from_bytes(path: &Path, bytes: &[u8]) -> Result<Self> {
        if documents::is_csv(path) {
            Self::from_csv(path, bytes)
        } else {
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default();
            let workbook =
                ironcalc::import::load_from_xlsx_bytes(bytes, &name, LOCALE, TIMEZONE)
                    .map_err(|e| anyhow::anyhow!("Excel ファイルを読み込めません: {e}"))?;
            let mut model = Model::from_workbook(workbook, LOCALE)
                .map_err(|e| anyhow::anyhow!("Excel ファイルを読み込めません: {e}"))?;
            // IronCalc reads only state="frozen"; Excel also writes
            // "frozenSplit" (freeze after a split), which looks the same.
            for (sheet, rows, columns) in frozen_split_panes(bytes) {
                if rows > 0 {
                    let _ = model.set_frozen_rows(sheet, rows);
                }
                if columns > 0 {
                    let _ = model.set_frozen_columns(sheet, columns);
                }
            }
            model.evaluate();
            Ok(Self { model, csv: None })
        }
    }
    fn from_csv(path: &Path, bytes: &[u8]) -> Result<Self> {
        let decoded = documents::decode(bytes);
        ensure!(!decoded.lossy, "文字コードを判定できません");
        let delimiter = sniff_delimiter(path, &decoded.text);
        let mut reader = csv::ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(delimiter)
            .from_reader(decoded.text.as_bytes());
        let mut raw = vec![];
        let mut cells = 0;
        for record in reader.records() {
            let record = record.context("CSV を読み込めません")?;
            cells += record.len();
            ensure!(cells <= MAX_CELLS, "セルが多すぎます（200万セルまで）");
            raw.push(record.iter().map(str::to_string).collect::<Vec<_>>());
        }
        let name = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Sheet1".into());
        let mut model = Model::new_empty("csv", LOCALE, TIMEZONE, LOCALE)
            .map_err(|e| anyhow::anyhow!(e))?;
        // Sheet names are limited to 31 characters and some symbols.
        let sheet_name: String = name
            .chars()
            .filter(|c| !"[]:*?/\\".contains(*c))
            .take(31)
            .collect();
        if !sheet_name.is_empty() {
            let _ = model.rename_sheet("Sheet1", &sheet_name);
        }
        for (r, row) in raw.iter().enumerate() {
            for (c, value) in row.iter().enumerate() {
                if !value.is_empty() {
                    model
                        .set_user_input(0, r as i32 + 1, c as i32 + 1, literal_input(value))
                        .map_err(|e| anyhow::anyhow!(e))?;
                }
            }
        }
        model.evaluate();
        Ok(Self {
            model,
            csv: Some(Csv {
                delimiter,
                layout: decoded.layout,
                raw,
                restructured: false,
            }),
        })
    }
    pub fn editable(&self) -> bool {
        self.csv.is_some()
    }
    fn color(&self, color: &Color) -> Option<String> {
        match color {
            Color::Rgb(hex) => Some(hex.clone()),
            Color::Theme(index, tint) => {
                let theme = &self.model.workbook.theme;
                let base = match index {
                    0 => &theme.lt1,
                    1 => &theme.dk1,
                    2 => &theme.lt2,
                    3 => &theme.dk2,
                    4 => &theme.accent1,
                    5 => &theme.accent2,
                    6 => &theme.accent3,
                    7 => &theme.accent4,
                    8 => &theme.accent5,
                    9 => &theme.accent6,
                    10 => &theme.hlink,
                    11 => &theme.fol_hlink,
                    _ => return None,
                };
                Some(ironcalc::base::colors::hex_with_tint_to_rgb(base, *tint))
            }
            Color::None => None,
        }
    }
    pub(crate) fn preview_cell(&self, sheet: u32, row: i32, column: i32) -> Option<PreviewCell> {
        let text = self.model.get_formatted_cell_value(sheet, row, column).ok()?;
        let style = self.model.get_style_for_cell(sheet, row, column).ok()?;
        Some(PreviewCell {
            number: matches!(
                self.model.get_cell_type(sheet, row, column),
                Ok(CellType::Number)
            ) && !text.is_empty(),
            text,
            bold: style.font.b,
            fill: self.color(&style.fill.color),
        })
    }
    fn info(&self) -> Vec<SheetInfo> {
        self.model
            .workbook
            .worksheets
            .iter()
            .enumerate()
            .map(|(index, sheet)| {
                let dimension = sheet.dimension();
                let (rows, columns) = if sheet.sheet_data.is_empty() {
                    (0, 0)
                } else {
                    (dimension.max_row, dimension.max_column)
                };
                let index = index as u32;
                let widths = (1..=(columns + 1).clamp(1, 1024))
                    .map(|c| {
                        let width = self.model.get_column_width(index, c).unwrap_or(90.0);
                        if width == 0.0 {
                            0.0
                        } else {
                            // IronCalc counts 9px per character; Excel shows about 7px + padding.
                            (width / 9.0 * 7.0 + 5.0).round()
                        }
                    })
                    .collect();
                let heights = sheet
                    .rows
                    .iter()
                    .filter(|r| r.custom_height || r.hidden)
                    .map(|r| RowHeight {
                        row: r.r,
                        height: if r.hidden { 0.0 } else { (r.height * 4.0 / 3.0).round() },
                    })
                    .collect();
                SheetInfo {
                    name: sheet.name.clone(),
                    rows,
                    columns,
                    frozen_rows: sheet.frozen_rows,
                    frozen_columns: sheet.frozen_columns,
                    widths,
                    heights,
                    merged: sheet
                        .merged_cells
                        .iter()
                        .map(|m| MergedRange {
                            row: m.row,
                            column: m.column,
                            rows: m.height,
                            columns: m.width,
                        })
                        .collect(),
                    hidden: !matches!(sheet.state, ironcalc::base::types::SheetState::Visible),
                }
            })
            .collect()
    }
    fn cell(&self, sheet: u32, row: i32, column: i32) -> Option<SheetCell> {
        let text = self.model.get_formatted_cell_value(sheet, row, column).ok()?;
        let formula = self
            .model
            .get_cell_formula(sheet, row, column)
            .ok()
            .flatten()
            .map(|f| f.replacen("=@", "=", 1));
        let empty = self.model.is_empty_cell(sheet, row, column).unwrap_or(true);
        let style = self.model.get_style_for_cell(sheet, row, column).ok()?;
        let fill = self.color(&style.fill.color);
        let color = self.color(&style.font.color);
        let styled = style.font.b
            || style.font.i
            || style.font.u
            || style.font.strike
            || fill.is_some()
            || color.as_deref().is_some_and(|c| !c.eq_ignore_ascii_case("#000000"))
            || style.alignment.is_some();
        if text.is_empty() && empty && !styled {
            return None;
        }
        let kind = match self.model.get_cell_type(sheet, row, column) {
            Ok(CellType::Number) => CellKind::Number,
            Ok(CellType::LogicalValue) => CellKind::Boolean,
            Ok(CellType::ErrorValue) => CellKind::Error,
            _ => CellKind::Text,
        };
        let input = match &formula {
            Some(formula) => formula.clone(),
            None => match (&self.csv, self.model.get_cell_value_by_index(sheet, row, column)) {
                (Some(csv), _) => csv
                    .raw
                    .get(row as usize - 1)
                    .and_then(|r| r.get(column as usize - 1))
                    .cloned()
                    .unwrap_or_default(),
                (None, Ok(CellValue::Number(n))) if !text.is_empty() => {
                    // Keep dates readable in the editor; plain numbers in full.
                    if style.num_fmt.contains('y') || style.num_fmt.contains('d') {
                        text.clone()
                    } else {
                        n.to_string()
                    }
                }
                (None, Ok(CellValue::Boolean(b))) => if b { "TRUE" } else { "FALSE" }.into(),
                _ => text.clone(),
            },
        };
        let align = style.alignment.as_ref().and_then(|a| match a.horizontal {
            HorizontalAlignment::Left => Some("left"),
            HorizontalAlignment::Right => Some("right"),
            HorizontalAlignment::Center | HorizontalAlignment::CenterContinuous => Some("center"),
            _ => None,
        });
        Some(SheetCell {
            row,
            column,
            text,
            input,
            kind,
            bold: style.font.b,
            italic: style.font.i,
            underline: style.font.u,
            strike: style.font.strike,
            color,
            fill,
            align: align.map(str::to_string),
            wrap: style.alignment.as_ref().is_some_and(|a| a.wrap_text),
        })
    }
    fn cells(&self, range: &CellRange) -> Result<Vec<SheetCell>> {
        ensure!(
            (range.sheet as usize) < self.model.workbook.worksheets.len(),
            "シートがありません"
        );
        let top = range.top.max(1);
        let left = range.left.max(1);
        let bottom = range.bottom.min(top + 400).min(1_048_576);
        let right = range.right.min(left + 200).min(16_384);
        let mut out = vec![];
        for row in top..=bottom {
            for column in left..=right {
                if let Some(cell) = self.cell(range.sheet, row, column) {
                    out.push(cell);
                }
            }
        }
        Ok(out)
    }
    fn set(&mut self, sheet: u32, row: i32, column: i32, input: &str) -> Result<()> {
        ensure!(row >= 1 && column >= 1, "セルの位置が正しくありません");
        if let Some(csv) = &mut self.csv {
            ensure!(sheet == 0, "シートがありません");
            let (r, c) = (row as usize - 1, column as usize - 1);
            if csv.raw.len() <= r {
                csv.raw.resize(r + 1, vec![]);
            }
            if csv.raw[r].len() <= c {
                csv.raw[r].resize(c + 1, String::new());
            }
            csv.raw[r][c] = input.to_string();
        }
        let value = if self.csv.is_some() {
            literal_input(input)
        } else {
            input.to_string()
        };
        self.model
            .set_user_input(sheet, row, column, value)
            .map_err(|e| anyhow::anyhow!(e))?;
        self.model.evaluate();
        Ok(())
    }
    fn restructure(&mut self, change: &Structure) -> Result<()> {
        let Some(csv) = &mut self.csv else {
            bail!("Excel ファイルの行や列は変更できません");
        };
        let model = &mut self.model;
        let error = |e: String| anyhow::anyhow!(e);
        match *change {
            Structure::InsertRows { at, count } => {
                model.insert_rows(0, at, count).map_err(error)?;
                let at = (at as usize - 1).min(csv.raw.len());
                csv.raw
                    .splice(at..at, std::iter::repeat_n(vec![], count as usize));
            }
            Structure::DeleteRows { at, count } => {
                model.delete_rows(0, at, count).map_err(error)?;
                let start = (at as usize - 1).min(csv.raw.len());
                let end = (start + count as usize).min(csv.raw.len());
                csv.raw.drain(start..end);
            }
            Structure::InsertColumns { at, count } => {
                model.insert_columns(0, at, count).map_err(error)?;
                for row in &mut csv.raw {
                    let at = (at as usize - 1).min(row.len());
                    row.splice(at..at, std::iter::repeat_n(String::new(), count as usize));
                }
            }
            Structure::DeleteColumns { at, count } => {
                model.delete_columns(0, at, count).map_err(error)?;
                for row in &mut csv.raw {
                    let start = (at as usize - 1).min(row.len());
                    let end = (start + count as usize).min(row.len());
                    row.drain(start..end);
                }
            }
        }
        csv.restructured = true;
        model.evaluate();
        Ok(())
    }
    /// The CSV text to write: cells as entered, formulas as formulas.
    fn csv_bytes(&self) -> Result<Vec<u8>> {
        let csv = self.csv.as_ref().context("Excel ファイルは保存できません")?;
        let mut builder = csv::WriterBuilder::new();
        builder
            .delimiter(csv.delimiter)
            .flexible(true)
            .terminator(csv::Terminator::Any(b'\n'));
        let mut out = vec![];
        // Trailing empty rows are not part of the data.
        let mut rows = csv.raw.clone();
        while rows.last().is_some_and(|r| r.iter().all(String::is_empty)) {
            rows.pop();
        }
        for (r, row) in rows.iter().enumerate() {
            let fields: Vec<String> = row
                .iter()
                .enumerate()
                .map(|(c, value)| {
                    if csv.restructured && value.starts_with('=') {
                        self.model
                            .get_cell_formula(0, r as i32 + 1, c as i32 + 1)
                            .ok()
                            .flatten()
                            .map(|f| f.replacen("=@", "=", 1))
                            .unwrap_or_else(|| value.clone())
                    } else {
                        value.clone()
                    }
                })
                .collect();
            if fields.iter().all(String::is_empty) {
                // An empty row stays an empty line rather than `""`.
                out.push(b'\n');
            } else {
                let mut writer = builder.from_writer(&mut out);
                writer.write_record(&fields)?;
                writer.flush()?;
            }
        }
        let text = String::from_utf8(out)?;
        documents::encode(&text, csv.layout)
    }
}

#[derive(Serialize, Debug, ts_rs::TS)]
pub struct MergedRange {
    pub row: i32,
    pub column: i32,
    pub rows: i32,
    pub columns: i32,
}
#[derive(Serialize, Debug, ts_rs::TS)]
pub struct RowHeight {
    pub row: i32,
    pub height: f64,
}
#[derive(Serialize, Debug, ts_rs::TS)]
pub struct SheetInfo {
    pub name: String,
    /// The used area; empty sheets have 0 rows and columns.
    pub rows: i32,
    pub columns: i32,
    pub frozen_rows: i32,
    pub frozen_columns: i32,
    /// Pixel widths of the first columns; later ones use the last width.
    pub widths: Vec<f64>,
    /// Rows whose height differs from the default.
    pub heights: Vec<RowHeight>,
    pub merged: Vec<MergedRange>,
    pub hidden: bool,
}
#[derive(Serialize, Debug, ts_rs::TS)]
pub struct SheetBook {
    pub session: String,
    /// CSV files can be saved; Excel files are calculated but never written.
    pub editable: bool,
    pub sheets: Vec<SheetInfo>,
    pub revision: String,
}
#[derive(Serialize, Debug, Clone, Copy, PartialEq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum CellKind {
    Text,
    Number,
    Boolean,
    Error,
}
#[derive(Serialize, Debug, ts_rs::TS)]
pub struct SheetCell {
    pub row: i32,
    pub column: i32,
    /// Formatted value, as shown in the grid.
    pub text: String,
    /// What the formula bar shows: the formula or the value as entered.
    pub input: String,
    pub kind: CellKind,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub color: Option<String>,
    pub fill: Option<String>,
    pub align: Option<String>,
    pub wrap: bool,
}
#[derive(Deserialize, Debug, ts_rs::TS)]
pub struct CellRange {
    pub sheet: u32,
    pub top: i32,
    pub left: i32,
    pub bottom: i32,
    pub right: i32,
}
#[derive(Deserialize, Debug, ts_rs::TS)]
pub struct CellEdit {
    pub row: i32,
    pub column: i32,
    pub input: String,
}
#[derive(Deserialize, Debug, ts_rs::TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Structure {
    InsertRows { at: i32, count: i32 },
    DeleteRows { at: i32, count: i32 },
    InsertColumns { at: i32, count: i32 },
    DeleteColumns { at: i32, count: i32 },
}

pub(crate) struct Session {
    asset_id: String,
    path: PathBuf,
    identity: Option<String>,
    book: Workbook,
    revision: String,
    _slot: tokio::sync::OwnedSemaphorePermit,
}
pub(crate) struct Sessions {
    open: Mutex<HashMap<String, OpenSession>>,
    slots: Arc<tokio::sync::Semaphore>,
}
struct OpenSession {
    session: Arc<Mutex<Session>>,
    owner: Option<String>,
}
const MAX_OPEN_SHEETS: usize = 4;
impl Default for Sessions {
    fn default() -> Self {
        Self {
            open: Mutex::default(),
            slots: Arc::new(tokio::sync::Semaphore::new(MAX_OPEN_SHEETS)),
        }
    }
}
impl Sessions {
    fn get(&self, id: &str) -> Result<Arc<Mutex<Session>>> {
        self.open
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .map(|entry| entry.session.clone())
            .context("シートを開き直してください")
    }
    fn insert(&self, id: String, session: Session, owner: Option<String>) {
        self.open.lock().unwrap_or_else(|e| e.into_inner()).insert(id, OpenSession {
            session: Arc::new(Mutex::new(session)),
            owner,
        });
    }
    pub(crate) fn in_use(&self) -> bool {
        self.slots.available_permits() < MAX_OPEN_SHEETS
    }
    fn remove(&self, id: &str) {
        self.open.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }
}
async fn blocking<T: Send + 'static>(
    session: Arc<Mutex<Session>>,
    work: impl FnOnce(&mut Session) -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(move || {
        let mut session = session.lock().unwrap_or_else(|e| e.into_inner());
        work(&mut session)
    })
    .await?
}

impl Catalog {
    pub async fn sheet_open(&self, id: &str) -> Result<SheetBook> {
        self.sheet_open_for_window(id, None).await
    }

    pub async fn sheet_open_for_window(&self, id: &str, owner: Option<String>) -> Result<SheetBook> {
        let guard = self.mutation_gate.read().await;
        let path = self.validated_view_source(id).await?;
        ensure!(documents::is_sheet(&path), "シートではありません");
        ensure!(self.sheets_enabled(), "CSV・Excel プラグインが無効です");
        let slot = self.sheet_sessions.slots.clone().try_acquire_owned().map_err(|_| {
            crate::error::AppError::new(
                crate::error::ErrorCode::ResourceLimit,
                "表は全ウィンドウで4冊まで開けます。別の表を閉じてから再試行してください",
            )
        })?;
        let file = crate::video::open_source(&path)?;
        let identity = crate::storage::identity_file(&file);
        if !crate::external::is_external_id(id) {
            let registered: Option<String> = sqlx::query_scalar("SELECT identity FROM assets WHERE id=?")
                .bind(id).fetch_one(&self.db).await?;
            ensure!(registered.is_none() || registered == identity, "登録した表とFile IDが異なります");
        }
        drop(guard);
        let reading = path.clone();
        let catalog = self.clone();
        let asset_id = id.to_owned();
        let (book, revision) = tokio::task::spawn_blocking(move || -> Result<_> {
            let bytes = Workbook::read_bytes(file)?;
            catalog.verify_view_bytes(&asset_id, &bytes)?;
            let book = Workbook::from_bytes(&reading, &bytes)?;
            Ok((book, documents::edit_revision(&bytes)))
        })
        .await??;
        let session = uuid::Uuid::new_v4().to_string();
        let result = SheetBook {
            session: session.clone(),
            editable: book.editable() && !crate::external::is_external_id(id),
            sheets: book.info(),
            revision: revision.clone(),
        };
        self.sheet_sessions.insert(
            session,
            Session {
                asset_id: id.to_string(),
                path,
                identity,
                book,
                revision,
                _slot: slot,
            },
            owner,
        );
        Ok(result)
    }
    pub async fn sheet_cells(&self, session: &str, range: CellRange) -> Result<Vec<SheetCell>> {
        blocking(self.sheet_sessions.get(session)?, move |s| s.book.cells(&range)).await
    }
    /// Sets cells and recalculates. Returns the sheets again, since the used
    /// area may have grown.
    pub async fn sheet_set(
        &self,
        session: &str,
        sheet: u32,
        edits: Vec<CellEdit>,
    ) -> Result<Vec<SheetInfo>> {
        blocking(self.sheet_sessions.get(session)?, move |s| {
            ensure!(!crate::external::is_external_id(&s.asset_id), "読み取り専用です");
            for edit in &edits {
                s.book.set(sheet, edit.row, edit.column, &edit.input)?;
            }
            Ok(s.book.info())
        })
        .await
    }
    pub async fn sheet_restructure(
        &self,
        session: &str,
        change: Structure,
    ) -> Result<Vec<SheetInfo>> {
        blocking(self.sheet_sessions.get(session)?, move |s| {
            ensure!(!crate::external::is_external_id(&s.asset_id), "読み取り専用です");
            s.book.restructure(&change)?;
            Ok(s.book.info())
        })
        .await
    }
    /// Writes a CSV session back to its file. Returns the new revision.
    pub async fn sheet_save(&self, session: &str, force: bool) -> Result<String> {
        let entry = self.sheet_sessions.get(session)?;
        let (id, path, identity, bytes, revision) = blocking(entry.clone(), |s| {
            ensure!(!crate::external::is_external_id(&s.asset_id), "読み取り専用です");
            Ok((
                s.asset_id.clone(),
                s.path.clone(),
                s.identity.clone(),
                s.book.csv_bytes()?,
                s.revision.clone(),
            ))
        })
        .await?;
        let saved = self
            .write_tracked_original(&id, &path, identity.as_deref(), (!force).then_some(revision.as_str()), |_| Ok(bytes))
            .await?;
        entry.lock().unwrap_or_else(|e| e.into_inner()).revision = saved.clone();
        Ok(saved)
    }
    pub fn sheet_close(&self, session: &str) {
        self.sheet_sessions.remove(session);
    }

    pub fn sheet_close_window(&self, owner: &str) {
        self.sheet_sessions.open.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, entry| {
            entry.owner.as_deref() != Some(owner)
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn csv(text: &str) -> Workbook {
        Workbook::from_csv(Path::new("a.csv"), text.as_bytes()).unwrap()
    }
    fn value(book: &Workbook, row: i32, column: i32) -> String {
        book.model.get_formatted_cell_value(0, row, column).unwrap()
    }
    #[test]
    fn csv_formulas_calculate_and_save_as_written() -> Result<()> {
        let mut book = csv("品名,数\nA,1\nB,2\n合計,=SUM(B2:B3)\nID,007\n");
        assert_eq!(value(&book, 4, 2), "3");
        assert_eq!(value(&book, 5, 2), "007");
        book.set(0, 2, 2, "10")?;
        assert_eq!(value(&book, 4, 2), "12");
        assert_eq!(
            String::from_utf8(book.csv_bytes()?)?,
            "品名,数\nA,10\nB,2\n合計,=SUM(B2:B3)\nID,007\n"
        );
        book.restructure(&Structure::InsertRows { at: 2, count: 1 })?;
        assert_eq!(
            String::from_utf8(book.csv_bytes()?)?,
            "品名,数\n\nA,10\nB,2\n合計,=SUM(B3:B4)\nID,007\n"
        );
        Ok(())
    }
    #[test]
    fn csv_keeps_delimiter_quotes_and_encoding() -> Result<()> {
        let bytes = encoding_rs::SHIFT_JIS
            .encode("名前;メモ\r\n山田;\"a;b\"\r\n")
            .0
            .into_owned();
        let book = Workbook::from_csv(Path::new("x.csv"), &bytes)?;
        assert_eq!(value(&book, 2, 2), "a;b");
        assert_eq!(book.csv_bytes()?, bytes);
        Ok(())
    }
    #[test]
    fn column_names() {
        assert_eq!(column_name(1), "A");
        assert_eq!(column_name(26), "Z");
        assert_eq!(column_name(27), "AA");
        assert_eq!(column_name(703), "AAA");
    }
}
