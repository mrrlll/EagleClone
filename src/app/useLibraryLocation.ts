import { useCallback, useState } from "react";
import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";
import { useLocationHistory } from "../useLocationHistory";

export type LibraryView =
  | "all"
  | "uncategorized"
  | "untagged"
  | "recent"
  | "random"
  | "tags"
  | "missing"
  | "trash";

/** The extra rule each fixed sidebar view adds to the search. */
export const viewFilters: Partial<Record<LibraryView, Filter>> = {
  uncategorized: { kind: "folders", op: "empty", ids: [] },
  untagged: { kind: "tags", op: "empty", values: [] },
  missing: { kind: "missing", value: true },
  trash: { kind: "trash" },
  recent: { kind: "used" },
};

/** Where the user is browsing. Search text and advanced filters are separate. */
export interface LibraryLocation {
  source: string | null;
  includeSubfolders: boolean;
  collection: Collection | null;
  tag: string | null;
  libraryView: LibraryView;
}

const home: LibraryLocation = {
  source: null,
  includeSubfolders: false,
  collection: null,
  tag: null,
  libraryView: "all",
};

export function isHome(location: LibraryLocation) {
  return (
    !location.source &&
    !location.collection &&
    !location.tag &&
    location.libraryView === "all"
  );
}

export function locationTitle(location: LibraryLocation) {
  if (location.collection) return location.collection.name;
  if (location.source)
    return location.source.split(/[\\/]/).at(-1) ?? location.source;
  if (location.tag) return "# " + location.tag;
  if (location.libraryView === "uncategorized") return "未分類";
  if (location.libraryView === "untagged") return "タグなし";
  if (location.libraryView === "missing") return "リンク切れ";
  if (location.libraryView === "recent") return "最近使用";
  if (location.libraryView === "random") return "ランダム";
  if (location.libraryView === "tags") return "すべてのタグ";
  if (location.libraryView === "trash") return "ゴミ箱";
  return "すべて";
}

/** `onNavigate` runs on every location change so callers can reset paging. */
export function useLibraryLocation(onNavigate: () => void) {
  const [location, setLocation] = useState(home);
  const change = useCallback(
    (next: (previous: LibraryLocation) => LibraryLocation) => {
      setLocation(next);
      onNavigate();
    },
    [onNavigate],
  );
  const history = useLocationHistory(
    location,
    JSON.stringify([
      location.source,
      location.collection?.id,
      location.tag,
      location.libraryView,
      location.includeSubfolders,
    ]),
    (visited) => change(() => visited),
  );
  return {
    location,
    history,
    showView: (libraryView: LibraryView) =>
      change((previous) => ({
        ...home,
        includeSubfolders: previous.includeSubfolders,
        libraryView,
      })),
    openFolder: (path: string, recursive = false) =>
      change(() => ({ ...home, source: path, includeSubfolders: recursive })),
    /** Follows a registered folder that was renamed or removed on disk. */
    replaceSource: (path: string | null) =>
      change((previous) => ({ ...previous, source: path })),
    openCollection: (collection: Collection | null) =>
      change((previous) => ({
        ...home,
        includeSubfolders: previous.includeSubfolders,
        collection,
      })),
    /** A tag narrows the current folder or collection instead of replacing it. */
    setTag: (tag: string | null) =>
      change((previous) => ({ ...previous, libraryView: "all", tag })),
  };
}
