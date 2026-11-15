import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../ipc";
import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";
import { showsSubfolders } from "../folderSubfolders";
import { useLocationHistory } from "../useLocationHistory";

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

/** Kept in the library database, so it follows the library. */
const STATE_KEY = "location";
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
function parseLocation(raw: string | null): LibraryLocation | null {
  try {
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<LibraryLocation>;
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
  } catch {
    return null;
  }
}

/** `onNavigate` runs on every location change so callers can reset paging. */
export function useLibraryLocation(onNavigate: () => void) {
  const [location, setLocation] = useState(home);
  // undefined while loading; null when there was nothing to restore.
  const [restored, setRestored] = useState<LibraryLocation | null>();
  const navigated = useRef(false);
  const change = useCallback(
    (next: (previous: LibraryLocation) => LibraryLocation) => {
      navigated.current = true;
      setLocation(next);
      onNavigate();
    },
    [onNavigate],
  );
  useEffect(() => {
    invoke("ui_state", { key: STATE_KEY })
      .catch(() => null)
      .then((raw) => {
        const saved = parseLocation(raw);
        // Somewhere the user already went in the meantime wins.
        if (saved && !navigated.current) {
          setLocation(saved);
          onNavigate();
        }
        setRestored(navigated.current ? null : saved);
      });
  }, []);
  useEffect(() => {
    // Not before loading, or the saved place would be overwritten by home.
    if (restored === undefined) return;
    invoke("save_ui_state", {
      key: STATE_KEY,
      value: JSON.stringify(location),
    }).catch(() => {
      // Not remembering the place is not worth an error.
    });
  }, [location, restored]);
  const history = useLocationHistory(
    location,
    JSON.stringify([
      location.source,
      location.collection?.id,
      location.tag,
      location.libraryView,
    ]),
    // A folder comes back the way it is set to be shown now, which may have
    // changed since (the setting is kept per folder).
    (visited) =>
      change(() =>
        visited.source
          ? { ...visited, includeSubfolders: showsSubfolders(visited.source) }
          : visited,
      ),
  );
  return {
    location,
    history,
    /** The location restored from the last session; undefined while loading. */
    restored,
    /** Replaces the whole location, e.g. after checking a restored one. */
    replace: (next: LibraryLocation) => change(() => next),
    goHome: () => change(() => home),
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
