import type { Collection } from "./generated/Collection";
import type { LibraryLocation } from "./app/useLibraryLocation";

export type ParentTarget =
  | { kind: "folder"; path: string; child: string }
  | { kind: "collection"; collection: Collection };

const trimEnd = (path: string) => path.replace(/[\\/]+$/, "");

/**
 * The place one level above the current one, or null at the top (a registered
 * root, a top-level collection) and in views that are not a folder.
 */
export function parentTarget(
  location: LibraryLocation,
  roots: { path: string }[],
  collections: Collection[],
): ParentTarget | null {
  if (location.tag || location.libraryView !== "all") return null;
  if (location.collection) {
    const parentId = location.collection.parent_id;
    const parent = parentId && collections.find((c) => c.id === parentId);
    return parent ? { kind: "collection", collection: parent } : null;
  }
  if (!location.source) return null;
  const path = trimEnd(location.source);
  const lower = path.toLowerCase();
  const root = roots
    .map((r) => trimEnd(r.path).toLowerCase())
    .find((r) => lower === r || lower.startsWith(r + "\\"));
  if (root === undefined || lower === root) return null;
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  if (cut <= 0) return null;
  return { kind: "folder", path: path.slice(0, cut), child: location.source };
}
