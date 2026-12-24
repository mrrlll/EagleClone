import { fileName } from "../paths";
import type { Filter } from "../generated/Filter";
import type { MediaKind } from "../generated/MediaKind";
import type { SetOp } from "../generated/SetOp";
import type { Shape } from "../generated/Shape";
import type { TextOp } from "../generated/TextOp";

/**
 * The smart-folder editor works on rows of "field / operator / value". This
 * module converts between those rows and the catalog's `Filter`, including
 * rules saved before the editor existed.
 */

export type FieldId =
  | "name"
  | "note"
  | "text"
  | "tags"
  | "folders"
  | "formats"
  | "kinds"
  | "shape"
  | "rating"
  | "width"
  | "height"
  | "size"
  | "duration"
  | "added"
  | "modified"
  | "color"
  | "missing"
  | "legacy";

export interface Row {
  type: "row";
  field: FieldId;
  op: string;
  /** Free text, or the hex colour for the colour field. */
  text: string;
  /** Tags, folder IDs, extensions, media kinds, or a single shape. */
  list: string[];
  /** Numbers are in the field's display unit (MB, seconds, days, Unix ms for dates). */
  min: number;
  max: number;
  /** A saved rule this editor cannot express. It is kept as is. */
  raw?: Filter;
}
export interface Group {
  type: "group";
  match: "all" | "any";
  /** "満たさない": the group selects files that do not match its conditions. */
  negate?: boolean;
  items: (Row | Group)[];
}

type NumericField = "rating" | "width" | "height" | "size" | "duration";
const numeric: Record<NumericField, { scale: number; cap: number }> = {
  rating: { scale: 1, cap: 5 },
  width: { scale: 1, cap: 1e9 },
  height: { scale: 1, cap: 1e9 },
  size: { scale: 1048576, cap: 1e15 },
  duration: { scale: 1000, cap: 1e12 },
};
const isNumeric = (field: FieldId): field is NumericField => field in numeric;

const textOps: [TextOp, string][] = [
  ["contains", "を含む"],
  ["not_contains", "を含まない"],
  ["equals", "と一致する"],
  ["starts_with", "で始まる"],
  ["ends_with", "で終わる"],
  ["empty", "が空"],
  ["not_empty", "が空でない"],
];
const numberOps: [string, string][] = [
  ["gte", "以上"],
  ["lte", "以下"],
  ["eq", "と等しい"],
  ["between", "の範囲"],
];
const dateOps: [string, string][] = [
  ["within", "日以内"],
  ["older", "日より前"],
  ["between", "の期間"],
];

export const fields: { id: FieldId; label: string; ops: [string, string][] }[] =
  [
    { id: "name", label: "名前", ops: textOps },
    { id: "note", label: "メモ", ops: textOps },
    { id: "text", label: "キーワード", ops: [["contains", "を含む"]] },
    {
      id: "tags",
      label: "タグ",
      ops: [
        ["any", "のいずれかを含む"],
        ["all", "をすべて含む"],
        ["none", "を含まない"],
        ["empty", "がない"],
        ["not_empty", "がある"],
      ],
    },
    {
      id: "folders",
      label: "フォルダ",
      ops: [
        ["any", "のいずれかに属する"],
        ["all", "のすべてに属する"],
        ["none", "に属さない"],
        ["empty", "未分類"],
        ["not_empty", "分類済み"],
      ],
    },
    {
      id: "formats",
      label: "拡張子",
      ops: [
        ["any", "のいずれか"],
        ["none", "以外"],
      ],
    },
    {
      id: "kinds",
      label: "種類",
      ops: [
        ["any", "のいずれか"],
        ["none", "以外"],
      ],
    },
    {
      id: "shape",
      label: "形状",
      ops: [
        ["is", "である"],
        ["is_not", "ではない"],
      ],
    },
    { id: "rating", label: "評価", ops: numberOps },
    { id: "width", label: "横幅 (px)", ops: numberOps },
    { id: "height", label: "高さ (px)", ops: numberOps },
    {
      id: "size",
      label: "ファイルサイズ (MB)",
      ops: numberOps.filter(([op]) => op !== "eq"),
    },
    {
      id: "duration",
      label: "長さ (秒)",
      ops: numberOps.filter(([op]) => op !== "eq"),
    },
    { id: "added", label: "追加日", ops: dateOps },
    { id: "modified", label: "更新日", ops: dateOps },
    { id: "color", label: "色", ops: [["near", "に近い"]] },
    {
      id: "missing",
      label: "リンク状態",
      ops: [
        ["missing", "リンク切れ"],
        ["available", "利用可能"],
      ],
    },
  ];

export const kindLabels: Record<MediaKind, string> = {
  html: "HTML",
  image: "画像",
  video: "動画",
  audio: "音声",
  font: "フォント",
  document: "ドキュメント",
  sheet: "シート",
};
export const shapeLabels: Record<Shape, string> = {
  landscape: "横長",
  portrait: "縦長",
  square: "正方形",
  panorama: "パノラマ",
};

const day = 86_400_000;

export function emptyGroup(match: "all" | "any" = "all"): Group {
  return { type: "group", match, items: [] };
}

export function newRow(field: FieldId): Row {
  const row: Row = {
    type: "row",
    field,
    op: fields.find((f) => f.id === field)?.ops[0][0] ?? "",
    text: "",
    list: [],
    min: 0,
    max: 0,
  };
  if (field === "rating") return { ...row, min: 3, max: 5 };
  if (field === "shape") return { ...row, list: ["landscape"] };
  if (field === "added" || field === "modified") {
    const now = Date.now();
    return { ...row, min: 7, max: now };
  }
  if (field === "color") return { ...row, text: "#4488cc", min: 30 };
  return row;
}

/** Switching the operator keeps the value where both operators share its meaning. */
export function withOp(row: Row, op: string): Row {
  if (row.field !== "added" && row.field !== "modified") return { ...row, op };
  const wasRange = row.op === "between";
  if ((op === "between") === wasRange) return { ...row, op };
  const now = Date.now();
  return op === "between"
    ? { ...row, op, min: now - 30 * day, max: now }
    : { ...row, op, min: 7, max: 0 };
}

/** Why a row cannot be searched yet, or null when it is complete. */
export function rowProblem(row: Row): string | null {
  if (row.field === "legacy") return null;
  const needsText =
    (row.field === "name" || row.field === "note") &&
    row.op !== "empty" &&
    row.op !== "not_empty";
  if ((needsText || row.field === "text") && !row.text.trim())
    return "文字を入力してください";
  if (row.field === "color" && !row.text) return "色を選んでください";
  if (
    row.field === "rating" &&
    row.op !== "between" &&
    !Number.isFinite(row.min)
  )
    return "評価を選んでください";
  const needsList =
    row.field === "kinds" ||
    row.field === "formats" ||
    ((row.field === "tags" || row.field === "folders") &&
      row.op !== "empty" &&
      row.op !== "not_empty");
  if (needsList && !row.list.length) return "値を1つ以上選んでください";
  if (
    (isNumeric(row.field) ||
      row.field === "added" ||
      row.field === "modified") &&
    (!Number.isFinite(row.min) ||
      !Number.isFinite(row.max) ||
      row.min < 0 ||
      (row.op === "between" && row.min > row.max))
  )
    return "数値の範囲を確認してください";
  return null;
}

export function groupProblem(group: Group): string | null {
  for (const item of group.items) {
    const problem =
      item.type === "group" ? groupProblem(item) : rowProblem(item);
    if (problem) return problem;
  }
  return null;
}

function rowFilter(row: Row): Filter {
  const not = (rule: Filter): Filter => ({ kind: "not", rule });
  switch (row.field) {
    case "legacy":
      return row.raw!;
    case "name":
    case "note":
      return { kind: row.field, op: row.op as TextOp, value: row.text.trim() };
    case "text":
      return { kind: "text", value: row.text.trim() };
    case "tags":
      return { kind: "tags", op: row.op as SetOp, values: row.list };
    case "folders":
      return { kind: "folders", op: row.op as SetOp, ids: row.list };
    case "formats":
      return { kind: "formats", op: row.op as SetOp, values: row.list };
    case "kinds": {
      const rule: Filter = { kind: "kinds", values: row.list as MediaKind[] };
      return row.op === "none" ? not(rule) : rule;
    }
    case "shape": {
      const rule: Filter = { kind: "shape", value: row.list[0] as Shape };
      return row.op === "is_not" ? not(rule) : rule;
    }
    case "color":
      return { kind: "color", hex: row.text, tolerance: row.min };
    case "missing":
      return { kind: "missing", value: row.op === "missing" };
    case "added":
    case "modified": {
      if (row.op === "between")
        return row.field === "added"
          ? { kind: "added", after: row.min, before: row.max }
          : { kind: "date", after: row.min, before: row.max };
      const recent: Filter = {
        kind: "recent",
        field: row.field,
        days: row.min,
      };
      return row.op === "older" ? not(recent) : recent;
    }
    default: {
      const { scale, cap } = numeric[row.field];
      const low = row.min * scale;
      const high = row.max * scale;
      const range =
        row.op === "gte"
          ? { min: low, max: cap }
          : row.op === "lte"
            ? { min: 0, max: low }
            : row.op === "eq"
              ? { min: low, max: low }
              : { min: low, max: high };
      return { kind: row.field, ...range };
    }
  }
}

export function toFilter(group: Group): Filter {
  const filter: Filter = {
    kind: group.match,
    rules: group.items.map((item) =>
      item.type === "group" ? toFilter(item) : rowFilter(item),
    ),
  };
  return group.negate ? { kind: "not", rule: filter } : filter;
}

function numericRow(field: NumericField, min: number, max: number): Row {
  const { scale, cap } = numeric[field];
  const row = newRow(field);
  if (max >= cap) return { ...row, op: "gte", min: min / scale, max: 0 };
  if (min <= 0) return { ...row, op: "lte", min: max / scale, max: 0 };
  if (min === max && field !== "size" && field !== "duration")
    return { ...row, op: "eq", min: min / scale, max: 0 };
  return { ...row, op: "between", min: min / scale, max: max / scale };
}

function filterRow(filter: Filter): Row | Group | null {
  const row = (field: FieldId, patch: Partial<Row>): Row => ({
    ...newRow(field),
    ...patch,
  });
  switch (filter.kind) {
    case "all":
    case "any": {
      const group = toRows(filter);
      // "Save the current search" used to wrap everything in always-true shells.
      return group.items.length ? group : null;
    }
    case "text":
      return filter.value.trim() ? row("text", { text: filter.value }) : null;
    case "name":
    case "note":
      return row(filter.kind, { op: filter.op, text: filter.value });
    case "tag":
      return filter.value
        ? row("tags", { op: "any", list: [filter.value] })
        : row("tags", { op: "empty" });
    case "tags":
      return row("tags", { op: filter.op, list: filter.values });
    case "collection":
      return row("folders", { op: "any", list: [filter.id] });
    case "folders":
      return row("folders", { op: filter.op, list: filter.ids });
    case "format":
      return row("formats", { op: "any", list: [filter.value] });
    case "formats":
      return row("formats", { op: filter.op, list: filter.values });
    case "kinds":
      return row("kinds", { op: "any", list: filter.values });
    case "shape":
      return row("shape", { op: "is", list: [filter.value] });
    case "rating":
    case "width":
    case "height":
    case "size":
    case "duration":
      return numericRow(filter.kind, filter.min, filter.max);
    case "date":
      return row("modified", {
        op: "between",
        min: filter.after,
        max: Math.min(filter.before, 4102444800000),
      });
    case "added":
      return row("added", {
        op: "between",
        min: filter.after,
        max: filter.before,
      });
    case "recent":
      return row(filter.field, { op: "within", min: filter.days });
    case "color":
      return row("color", { text: filter.hex, min: filter.tolerance });
    case "missing":
      return row("missing", { op: filter.value ? "missing" : "available" });
    case "not": {
      const inner = filter.rule;
      if (inner.kind === "all" || inner.kind === "any")
        return { ...toRows(inner), negate: true };
      if (inner.kind === "kinds")
        return row("kinds", { op: "none", list: inner.values });
      if (inner.kind === "shape")
        return row("shape", { op: "is_not", list: [inner.value] });
      if (inner.kind === "recent")
        return row(inner.field, { op: "older", min: inner.days });
      return row("legacy", { raw: filter });
    }
    default:
      return row("legacy", { raw: filter });
  }
}

export function toRows(filter: Filter | null | undefined): Group {
  if (!filter) return emptyGroup();
  if (
    filter.kind === "not" &&
    (filter.rule.kind === "all" || filter.rule.kind === "any")
  )
    return { ...toRows(filter.rule), negate: true };
  if (filter.kind !== "all" && filter.kind !== "any") {
    const only = filterRow(filter);
    return { ...emptyGroup(), items: only ? [only] : [] };
  }
  const items = filter.rules
    .map(filterRow)
    .filter((item): item is Row | Group => item !== null)
    // A nested group with the same meaning as its parent is just more rows.
    .flatMap((item) =>
      item.type === "group" &&
      !item.negate &&
      (item.match === filter.kind || item.items.length === 1)
        ? item.items
        : [item],
    );
  return { type: "group", match: filter.kind, items };
}

/** Plain-language summary of a rule the editor cannot change. */
export function describeLegacy(filter: Filter): string {
  switch (filter.kind) {
    case "source":
      return `参照元「${fileName(filter.path)}」以下（サブフォルダを含む）`;
    case "directory":
      return `参照元「${fileName(filter.path)}」の直下`;
    case "aspect_ratio":
      return `縦横比 ${filter.min}〜${filter.max}`;
    case "not":
      return `次を除外: ${describeLegacy(filter.rule)}`;
    default:
      return `保存済みの条件（${filter.kind}）`;
  }
}
