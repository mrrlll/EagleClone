import { useCallback, useState } from "react";
import type { Collection } from "../generated/Collection";
import { useLocationHistory } from "../useLocationHistory";

export type LibraryView = "all" | "untagged" | "missing";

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
  if (location.libraryView === "untagged") return "タグなし";
  if (location.libraryView === "missing") return "リンク切れ";
  return "すべてのファイル";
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
