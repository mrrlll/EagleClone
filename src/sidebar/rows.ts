import type { LibraryView } from "../app/useLibraryLocation";

/** Fixed rows in Eagle's order. "count" says what the number beside it means. */
export const sidebarRows: {
  view: LibraryView;
  icon:
    | "library"
    | "download"
    | "collection"
    | "tag"
    | "clock"
    | "shuffle"
    | "missing"
    | "trash";
  label: string;
  count: "files" | "tags" | "none";
}[] = [
  { view: "all", icon: "library", label: "すべて", count: "files" },
  { view: "imports", icon: "download", label: "インポート", count: "files" },
  {
    view: "uncategorized",
    icon: "collection",
    label: "未分類",
    count: "files",
  },
  { view: "untagged", icon: "tag", label: "タグなし", count: "files" },
  { view: "recent", icon: "clock", label: "最近使用", count: "none" },
  { view: "random", icon: "shuffle", label: "ランダム", count: "none" },
  { view: "tags", icon: "tag", label: "すべてのタグ", count: "tags" },
  { view: "missing", icon: "missing", label: "リンク切れ", count: "files" },
  { view: "trash", icon: "trash", label: "ゴミ箱", count: "files" },
];
