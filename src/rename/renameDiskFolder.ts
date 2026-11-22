import type { QueryClient } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { followRenamedFolder, isUnder } from "./renameStore";

export async function renameDiskFolder(
  qc: QueryClient,
  path: string,
  name: string,
  onRenamed: (from: string, to: string) => void,
) {
  const renamed = await invoke("rename_folder", { path, name });
  if (renamed === path) return;
  followRenamedFolder(path, renamed);
  // Cached queries for the old path would only fail on the next fetch.
  qc.removeQueries({
    predicate: (q) =>
      q.queryKey.some((part) => typeof part === "string" && isUnder(part, path)),
  });
  onRenamed(path, renamed);
  void qc.invalidateQueries();
}
