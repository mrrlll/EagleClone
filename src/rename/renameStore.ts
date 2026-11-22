import { create } from "zustand";
import type { Asset } from "../generated/Asset";
import type { Collection } from "../generated/Collection";
import { useFolderAppearance } from "../folderAppearance";
import { useFolderCovers } from "../folderCovers";
import { useFolderSubfolders } from "../folderSubfolders";

export type RenameRequest =
  | { kind: "file"; asset: Asset }
  | { kind: "folder"; path: string; afterCreate?: { restoreFocus: () => void } }
  | { kind: "collection"; collection: Collection; restoreFocus: () => void };

export const useRename = create<{ request: RenameRequest | null }>(() => ({
  request: null,
}));
export const renameAsset = (asset: Asset) =>
  useRename.setState({ request: { kind: "file", asset } });
export const renameFolder = (
  path: string,
  afterCreate?: { restoreFocus: () => void },
) => useRename.setState({ request: { kind: "folder", path, afterCreate } });

const trimmed = (path: string) => path.replace(/[\\/]+$/, "");

/** `path` is `folder` or inside it (Windows paths: case does not matter). */
export function isUnder(path: string, folder: string) {
  const p = path.toLowerCase(),
    f = trimmed(folder).toLowerCase();
  return p === f || p.startsWith(f + "\\") || p.startsWith(f + "/");
}

/** Where `path` is after `from` was renamed to `to`. */
export function movedPath(path: string, from: string, to: string) {
  return isUnder(path, from)
    ? trimmed(to) + path.slice(trimmed(from).length)
    : path;
}

function remap<T>(record: Record<string, T>, from: string, to: string) {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record))
    next[movedPath(key, from, to)] = value;
  return next;
}

/**
 * Settings kept per folder path (icon and colour, cover, 「サブフォルダの内容を
 * 表示」) move with a renamed folder and the folders inside it.
 */
export function followRenamedFolder(from: string, to: string) {
  useFolderAppearance.setState((s) => ({ items: remap(s.items, from, to) }));
  useFolderCovers.setState((s) => ({ covers: remap(s.covers, from, to) }));
  useFolderSubfolders.setState((s) => ({
    recursive: remap(s.recursive, from, to),
  }));
}

/** The subfolder card picked with a single click (Explorer-like). */
export const createFolderPick = () =>
  create<{ path: string | null; collectionId: string | null }>(() => ({
    path: null,
    collectionId: null,
  }));
