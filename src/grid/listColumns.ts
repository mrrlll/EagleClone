import type { Asset } from "../generated/Asset";
import type { MediaKind } from "../generated/MediaKind";
import type { Sort } from "../generated/Sort";

export type ListColumnKey =
  | "dimensions"
  | "duration"
  | "kind"
  | "extension"
  | "size"
  | "rating"
  | "tags"
  | "folder"
  | "modified"
  | "added";

export interface ListColumn {
  key: ListColumnKey;
  label: string;
  width: number;
  sort?: Sort;
  /** Text columns read from the left; numbers and dates line up on the right. */
  align: "left" | "right";
  /**
   * `auto` follows the loaded files: 解像度 for pictures and 長さ for sound,
   * so an audio folder does not show an empty 解像度 column.
   */
  shown: boolean | "auto";
}

export const listColumns: readonly ListColumn[] = [
  {
    key: "dimensions",
    label: "解像度",
    width: 100,
    sort: "width",
    align: "right",
    shown: "auto",
  },
  { key: "duration", label: "長さ", width: 70, align: "right", shown: "auto" },
  { key: "kind", label: "種類", width: 84, align: "left", shown: false },
  { key: "extension", label: "拡張子", width: 58, align: "right", shown: true },
  {
    key: "size",
    label: "ファイルサイズ",
    width: 92,
    sort: "size",
    align: "right",
    shown: true,
  },
  {
    key: "rating",
    label: "評価",
    width: 76,
    sort: "rating",
    align: "left",
    shown: false,
  },
  { key: "tags", label: "タグ", width: 140, align: "left", shown: false },
  { key: "folder", label: "フォルダ", width: 140, align: "left", shown: false },
  {
    key: "modified",
    label: "更新日時",
    width: 142,
    sort: "modified",
    align: "right",
    shown: false,
  },
  {
    key: "added",
    label: "追加日",
    width: 142,
    sort: "added",
    align: "right",
    shown: true,
  },
];

/** What the viewer chose; columns left out follow their default. */
export interface ListColumnSettings {
  shown?: Partial<Record<ListColumnKey, boolean>>;
  /** The name column takes the rest of the row, so only these have widths. */
  widths?: Partial<Record<ListColumnKey, number>>;
}

export const minColumnWidth = 48;
export const maxColumnWidth = 600;

const pictures: readonly MediaKind[] = ["image", "video"];
const sounds: readonly MediaKind[] = ["audio", "video"];

export function visibleListColumns(
  settings: ListColumnSettings | undefined,
  items: readonly Pick<Asset, "kind">[],
): ListColumn[] {
  return listColumns.filter((column) => {
    const chosen = settings?.shown?.[column.key];
    if (chosen !== undefined) return chosen;
    if (column.shown !== "auto") return column.shown;
    // Before anything loads, keep the familiar 解像度 header.
    if (!items.length) return column.key === "dimensions";
    const kinds = column.key === "dimensions" ? pictures : sounds;
    return items.some((asset) => kinds.includes(asset.kind));
  });
}

export function columnWidth(
  settings: ListColumnSettings | undefined,
  key: ListColumnKey,
) {
  const saved = settings?.widths?.[key];
  return saved ?? listColumns.find((column) => column.key === key)!.width;
}

/** The grid template: thumbnail, name, then the chosen columns. */
export function listTemplate(
  settings: ListColumnSettings | undefined,
  columns: readonly ListColumn[],
  thumbnail: number,
) {
  return [
    `${thumbnail + 12}px`,
    "minmax(110px, 1fr)",
    ...columns.map((column) => `${columnWidth(settings, column.key)}px`),
  ].join(" ");
}

export function readListColumns(raw: unknown): ListColumnSettings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as Record<string, unknown>;
  const keys = new Set<string>(listColumns.map((column) => column.key));
  const shown: Partial<Record<ListColumnKey, boolean>> = {};
  for (const [key, on] of Object.entries(
    (value.shown as Record<string, unknown>) ?? {},
  ))
    if (keys.has(key) && typeof on === "boolean")
      shown[key as ListColumnKey] = on;
  const widths: Partial<Record<ListColumnKey, number>> = {};
  for (const [key, width] of Object.entries(
    (value.widths as Record<string, unknown>) ?? {},
  ))
    if (keys.has(key) && typeof width === "number" && Number.isFinite(width))
      widths[key as ListColumnKey] = clampWidth(width);
  return { shown, widths };
}

export const clampWidth = (width: number) =>
  Math.round(Math.min(maxColumnWidth, Math.max(minColumnWidth, width)));

const kindLabels: Record<MediaKind, string> = {
  html: "HTML",
  image: "画像",
  video: "動画",
  audio: "音声",
  font: "フォント",
  document: "ドキュメント",
  sheet: "シート",
};
export const kindLabel = (kind: MediaKind) => kindLabels[kind];
