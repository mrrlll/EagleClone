import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";
import { showsSubfolders } from "../explorer/folderSubfolders";
import {
  useLocationHistory,
  type createLocationHistory,
  type ExplorerVisit,
} from "../explorer/useLocationHistory";

export type LibraryView =
  | "all"
  | "imports"
  | "uncategorized"
  | "untagged"
  | "recent"
  | "random"
  | "tags"
  | "missing"
  | "trash";

/** The extra rule each fixed sidebar view adds to the search. */
export const viewFilters: Partial<Record<LibraryView, Filter>> = {
  imports: { kind: "inbox" },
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

export const home: LibraryLocation = {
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
  if (location.libraryView === "imports") return "インポート";
  if (location.libraryView === "uncategorized") return "未分類";
  if (location.libraryView === "untagged") return "タグなし";
  if (location.libraryView === "missing") return "リンク切れ";
  if (location.libraryView === "recent") return "最近使用";
  if (location.libraryView === "random") return "ランダム";
  if (location.libraryView === "tags") return "すべてのタグ";
  if (location.libraryView === "trash") return "ゴミ箱";
  return "すべて";
}

const views = new Set<LibraryView>([
  "all",
  "imports",
  "uncategorized",
  "untagged",
  "recent",
  "random",
  "tags",
  "missing",
  "trash",
]);

/** Where the app was last time, so it reopens there. Anything odd is ignored. */
export function parseLocation(raw: unknown): LibraryLocation | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<LibraryLocation>;
  if (!views.has(value.libraryView as LibraryView)) return null;
  return {
    source: typeof value.source === "string" ? value.source : null,
    includeSubfolders: value.includeSubfolders === true,
    collection:
      value.collection && typeof value.collection.id === "string"
        ? value.collection
        : null,
    tag: typeof value.tag === "string" ? value.tag : null,
    libraryView: value.libraryView as LibraryView,
  };
}

export function locationKey(location: LibraryLocation) {
  return JSON.stringify([
    location.source,
    location.collection?.id,
    location.tag,
    location.libraryView,
  ]);
}

export function useLibraryLocation(
  location: LibraryLocation,
  useHistory: ReturnType<typeof createLocationHistory<LibraryLocation>>,
  change: (next: (previous: LibraryLocation) => LibraryLocation) => void,
  capture: () => ExplorerVisit | undefined,
) {
  const history = useLocationHistory(
    useHistory,
    location,
    locationKey(location),
    // A folder comes back the way it is set to be shown now, which may have
    // changed since (the setting is kept per folder).
    (visited) =>
      change(() =>
        visited.source
          ? { ...visited, includeSubfolders: showsSubfolders(visited.source) }
          : visited,
      ),
    capture,
  );
  function open(next: (previous: LibraryLocation) => LibraryLocation) {
    history.leave();
    change(next);
  }
  return {
    location,
    history,
    /** Replaces the whole location, e.g. after checking a restored one. */
    replace: (next: LibraryLocation) => change(() => next),
    goHome: () => open(() => home),
    showView: (libraryView: LibraryView) =>
      open((previous) => ({
        ...home,
        includeSubfolders: previous.includeSubfolders,
        libraryView,
      })),
    openFolder: (path: string, recursive = false) =>
      open(() => ({ ...home, source: path, includeSubfolders: recursive })),
    /** Follows a registered folder that was renamed or removed on disk. */
    replaceSource: (path: string | null) =>
      change((previous) => ({ ...previous, source: path })),
    openCollection: (collection: Collection | null) =>
      open((previous) => ({
        ...home,
        includeSubfolders: previous.includeSubfolders,
        collection,
      })),
    /** A tag narrows the current folder or collection instead of replacing it. */
    setTag: (tag: string | null) =>
      open((previous) => ({ ...previous, libraryView: "all", tag })),
  };
}
