import type { LibraryLocation } from "./useLibraryLocation";

export function emptyLibraryTitle(
  location: LibraryLocation,
  text: string,
  filtered: boolean,
  hasSources: boolean,
) {
  if (text) return `「${text}」に一致するファイルはありません`;
  if (filtered) return "条件に一致するファイルはありません";
  if (location.tag) return "このタグのファイルはありません";
  if (location.collection?.filter)
    return "このスマートフォルダのファイルはありません";
  if (location.collection || location.source)
    return "このフォルダにファイルはありません";
  switch (location.libraryView) {
    case "trash":
      return "ゴミ箱は空です";
    case "missing":
      return "リンク切れはありません";
    case "recent":
      return "最近使用したファイルはありません";
    case "imports":
      return "インポートしたファイルはありません";
    case "uncategorized":
      return "未分類のファイルはありません";
    case "untagged":
      return "タグのないファイルはありません";
    default:
      return hasSources ? "ファイルはありません" : "ファイルのある場所を追加";
  }
}
