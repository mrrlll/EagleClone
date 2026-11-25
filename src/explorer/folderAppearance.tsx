import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Icon } from "../ui/Icon";
export const folderSymbols = [
  "folder",
  "collection",
  "star",
  "tag",
  "music",
  "library",
  "grid",
  "play",
  "search",
  "settings",
] as const;
export type FolderAppearance = {
  symbol: (typeof folderSymbols)[number];
  color: string;
  emoji?: string;
  /** Subfolders without their own appearance take this one. */
  subfolders?: boolean;
};
type Items = Record<string, FolderAppearance>;

export const useFolderAppearance = create<{
  items: Items;
  /**
   * Sets (or with null clears) a folder's appearance. `descendant` names the
   * keys of its subfolders: their own appearances are cleared too, so they
   * all look like it.
   */
  set: (
    key: string,
    value: FolderAppearance | null,
    descendant?: (key: string) => boolean,
  ) => void;
}>()(
  persist(
    (set) => ({
      items: {},
      set: (key, value, descendant) =>
        set((state) => {
          const items = { ...state.items };
          if (descendant)
            for (const other of Object.keys(items))
              if (other !== key && descendant(other)) delete items[other];
          if (value) items[key] = value;
          else delete items[key];
          return { items };
        }),
    }),
    { name: "eagleclone.folder-appearance.v1" },
  ),
);

const isCollection = (key: string) => key.startsWith("collection:");

/** The folders a path is in, nearest first (down to the drive). */
export function pathAncestors(path: string) {
  const out: string[] = [];
  let rest = path.replace(/[\\/]+$/, "");
  for (;;) {
    const cut = Math.max(rest.lastIndexOf("\\"), rest.lastIndexOf("/"));
    if (cut <= 0) break;
    rest = rest.slice(0, cut);
    // "C:" is the drive: its root is "C:\".
    out.push(/^[a-z]:$/i.test(rest) ? rest + "\\" : rest);
    if (/^[a-z]:$/i.test(rest)) break;
  }
  return out;
}

/** Paths compare without case, as on Windows. */
function lookup(items: Items, key: string) {
  if (items[key]) return items[key];
  if (isCollection(key)) return undefined;
  const lower = key.toLowerCase();
  for (const [other, value] of Object.entries(items))
    if (other.toLowerCase() === lower) return value;
  return undefined;
}

/**
 * A folder's own appearance, else that of the nearest folder above it set
 * for its subfolders too. `ancestors` (nearest first) default to the folders
 * of the path.
 */
export function resolveAppearance(
  items: Items,
  id: string,
  ancestors = isCollection(id) ? [] : pathAncestors(id),
) {
  const own = lookup(items, id);
  if (own) return own;
  for (const key of ancestors) {
    const value = lookup(items, key);
    if (value?.subfolders) return value;
  }
  return undefined;
}

/** The keys of the collections above `id`, nearest first. */
export function collectionAncestors(
  id: string,
  collections: { id: string; parent_id: string | null }[],
) {
  const parents = new Map(collections.map((c) => [c.id, c.parent_id]));
  const out: string[] = [];
  let at = parents.get(id) ?? null;
  while (at && !out.includes("collection:" + at)) {
    out.push("collection:" + at);
    at = parents.get(at) ?? null;
  }
  return out;
}

export function FolderSymbol({
  id,
  ancestors,
  fallback = "folder",
}: {
  id: string;
  /** Keys of the folders above it, nearest first (paths work them out). */
  ancestors?: string[];
  fallback?: (typeof folderSymbols)[number];
}) {
  const value = useFolderAppearance((state) =>
    resolveAppearance(state.items, id, ancestors),
  );
  return value?.emoji ? (
    <span className="folder-emoji" aria-hidden="true">
      {value.emoji}
    </span>
  ) : (
    <Icon
      name={value?.symbol ?? fallback}
      style={value ? { color: value.color } : undefined}
    />
  );
}
