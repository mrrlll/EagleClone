/** Row and column positions for the sheet grid. */
import type { SheetInfo } from "../generated/SheetInfo";

export const ROW_HEIGHT = 20;
export const COLUMN_WIDTH = 64;
export const HEADER_HEIGHT = 22;
export const ROW_HEADER_WIDTH = 46;

export function columnName(column: number) {
  let name = "";
  for (let c = column; c > 0; c = Math.floor((c - 1) / 26))
    name = String.fromCharCode(65 + ((c - 1) % 26)) + name;
  return name;
}
export function cellName(row: number, column: number) {
  return `${columnName(column)}${row}`;
}

/** Prefix sums of sizes: offsets[i] is where item i+1 (1-based) starts. */
export class Axis {
  readonly offsets: Float64Array;
  constructor(
    readonly count: number,
    size: (index: number) => number,
  ) {
    this.offsets = new Float64Array(count + 1);
    for (let i = 1; i <= count; i++) this.offsets[i] = this.offsets[i - 1] + size(i);
  }
  start(index: number) {
    return this.offsets[Math.min(Math.max(index, 1), this.count + 1) - 1];
  }
  size(index: number) {
    return this.offsets[index] - this.offsets[index - 1];
  }
  get total() {
    return this.offsets[this.count];
  }
  /** The 1-based item at a pixel position. */
  at(position: number) {
    let low = 1;
    let high = this.count;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.offsets[mid] <= position) low = mid + 1;
      else high = mid;
    }
    return low;
  }
}

export function axes(info: SheetInfo) {
  const rows = Math.max(info.rows + 60, 100);
  const columns = Math.max(info.columns + 12, 26);
  const heights = new Map(info.heights.map((h) => [h.row, h.height]));
  const lastWidth = info.widths.length ? info.widths[info.widths.length - 1] : COLUMN_WIDTH;
  return {
    rows: new Axis(rows, (r) => heights.get(r) ?? ROW_HEIGHT),
    columns: new Axis(columns, (c) => info.widths[c - 1] ?? lastWidth),
  };
}

export type Cell = { row: number; column: number };
export type Area = { top: number; left: number; bottom: number; right: number };
export function area(a: Cell, b: Cell): Area {
  return {
    top: Math.min(a.row, b.row),
    left: Math.min(a.column, b.column),
    bottom: Math.max(a.row, b.row),
    right: Math.max(a.column, b.column),
  };
}

/** Number shown in the status bar for a selection. */
export function summarize(values: { text: string; kind: string }[]) {
  let count = 0;
  let numbers = 0;
  let sum = 0;
  for (const value of values) {
    if (value.text === "") continue;
    count++;
    if (value.kind === "number") {
      const n = Number(value.text.replace(/[,¥$%\s]/g, ""));
      if (Number.isFinite(n)) {
        numbers++;
        sum += value.text.trim().endsWith("%") ? n / 100 : n;
      }
    }
  }
  return { count, numbers, sum, average: numbers ? sum / numbers : 0 };
}

/** Tab-separated text for the clipboard, quoting cells that need it. */
export function toTsv(rows: string[][]) {
  return rows
    .map((row) =>
      row
        .map((text) =>
          /[\t\n"]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text,
        )
        .join("\t"),
    )
    .join("\n");
}
/** Clipboard text (from Excel or another sheet) as rows of cells. */
export function fromTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}
