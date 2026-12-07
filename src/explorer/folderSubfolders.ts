import { create } from "zustand";
import { persist } from "zustand/middleware";
import { invoke } from "../ipc";
import { queryKeys } from "../queryKeys";

export function subfolderQuery(path: string | null) {
  return {
    queryKey: queryKeys.folders(path),
    queryFn: () => invoke("list_folders", { path: path! }),
    staleTime: 30000,
  };
}

/**
 * Folders that open with the contents of their subfolders too
 * (「サブフォルダの内容を表示」). Kept per folder, like folder icons and
 * covers, so a folder opens the way it was last shown.
 */
export const useFolderSubfolders = create<{
  recursive: Record<string, true>;
  set: (path: string, recursive: boolean) => void;
}>()(
  persist(
    (set) => ({
      recursive: {},
      set: (path, recursive) =>
        set((state) => {
          const next = { ...state.recursive };
          if (recursive) next[path] = true;
          else delete next[path];
          return { recursive: next };
        }),
    }),
    { name: "eagleclone.folder-subfolders.v1" },
  ),
);

export const showsSubfolders = (path: string) =>
  useFolderSubfolders.getState().recursive[path] === true;
