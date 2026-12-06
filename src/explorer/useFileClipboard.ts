import { pathKey } from "../paths";
import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { LibraryLocation } from "../app/useLibraryLocation";
import { rememberUndo } from "../app/libraryUndo";
import { notifyError } from "../app/useNotifications";
import type { MenuItem } from "../ui/ContextMenu";
import type { FileClipboard } from "../generated/FileClipboard";
import type { OperationPlan } from "../generated/OperationPlan";
import type { Selection } from "../generated/Selection";
import { invoke } from "../ipc";
import { useOperationPlanner } from "../useOperationPlanner";

export type ClipboardSource = { selection: Selection } | { folder: string };
export type ClipboardAction = "copy" | "cut" | "paste";

const noPaths: ReadonlySet<string> = new Set();
const useCut = create<{ paths: ReadonlySet<string>; sequence: number | null }>(
  () => ({ paths: noPaths, sequence: null }),
);
export const useCutPaths = () => useCut((state) => state.paths);
export const isCutPath = (paths: ReadonlySet<string>, path: string) =>
  paths.size > 0 && paths.has(pathKey(path));
export const useCutPath = (path: string) => useCut((state) => isCutPath(state.paths, path));

function unsetCut(sequence: number) {
  if (useCut.getState().sequence === sequence)
    useCut.setState({ sequence: null, paths: noPaths });
}

function pasteAllowed(location: LibraryLocation) {
  return !location.tag && !location.collection?.filter && location.libraryView !== "tags";
}

const entries = [
  { id: "copy", label: "コピー", icon: "copy", shortcut: "Ctrl+C" },
  { id: "cut", label: "切り取り", icon: "cut", shortcut: "Ctrl+X" },
  { id: "paste", label: "貼り付け", icon: "paste", shortcut: "Ctrl+V" },
] as const;

export function useFileClipboard(
  showPlan: (plan: OperationPlan) => void,
  pasteImage: () => void,
) {
  const qc = useQueryClient();
  const busy = useRef(false);
  const pending = useRef<{ id: string; clipboard: FileClipboard } | null>(null);
  const preparePaste = useOperationPlanner(showPlan);
  const cutSequence = useCut((state) => state.sequence);
  useEffect(() => {
    if (cutSequence === null) return;
    const check = () => {
      void invoke("file_clipboard_sequence").then((current) => {
        if (current !== cutSequence) unsetCut(cutSequence);
      }).catch(() => {});
    };
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 750);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [cutSequence]);

  async function clearCut(sequence: number) {
    unsetCut(sequence);
    await invoke("clear_file_cut", { sequence }).catch((error) => notifyError(String(error)));
  }

  async function run(action: ClipboardAction, source: ClipboardSource | null, location: LibraryLocation) {
    if (busy.current || (action === "paste" ? !pasteAllowed(location) : !source)) return;
    busy.current = true;
    try {
      if (action !== "paste" && source) {
        const data = await invoke("write_file_clipboard", { ...source, cut: action === "cut" });
        useCut.setState(data.cut
          ? { paths: new Set(data.paths.map(pathKey)), sequence: data.sequence }
          : { paths: noPaths, sequence: null });
        return;
      }
      const data = await invoke("read_file_clipboard");
      if (!data.paths.length) {
        if (data.image) pasteImage();
        return;
      }
      if (location.source) {
        await preparePaste(
          {
            kind: "paste_paths",
            paths: data.paths,
            directory: location.source,
            cut: data.cut,
          },
          (plan) => {
            pending.current = { id: plan.id, clipboard: data };
          },
        );
      } else {
        await invoke("paste_registered_files", {
          paths: data.paths,
          collectionId: location.collection?.id,
        });
        if (data.cut && useCut.getState().sequence === data.sequence)
          await clearCut(data.sequence);
        void qc.invalidateQueries();
      }
    } finally {
      busy.current = false;
    }
  }

  return {
    run,
    menu(source: ClipboardSource | null, location: LibraryLocation): MenuItem[] {
      return entries.map((entry) => ({
        ...entry,
        disabled: entry.id === "paste" ? !pasteAllowed(location) : !source,
        run: () => run(entry.id, source, location),
      }));
    },
    completed(plan: OperationPlan) {
      const operation = pending.current;
      if (plan.id !== operation?.id) return;
      pending.current = null;
      if (operation.clipboard.cut) void clearCut(operation.clipboard.sequence);
      rememberUndo("ファイルを貼り付けました", "paste", async () => {
        await invoke("undo_file_paste", { id: plan.id });
        await qc.invalidateQueries();
      });
    },
  };
}
