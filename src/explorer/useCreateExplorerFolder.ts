import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { menuAction } from "../actions";
import { locationKey, type LibraryLocation } from "../app/useLibraryLocation";
import type { MenuItem } from "../ContextMenu";
import { invoke } from "../ipc";
import { renameFolder, useRename } from "../rename/renameStore";
import { useExplorerStore } from "./explorerStore";
import type { ExplorerPaneModel } from "./useExplorerPane";

const newFolderName = "新しいフォルダー";

function destination({ source, collection, tag, libraryView }: LibraryLocation) {
  if (tag || libraryView !== "all") return null;
  if (source) return { kind: "disk" as const, parent: source };
  if (collection && !collection.filter)
    return { kind: "collection" as const, parent: collection.id };
  return null;
}

export function useCreateExplorerFolder(explorerHidden: boolean) {
  const qc = useQueryClient();
  const creating = useRef(false);

  return (pane: ExplorerPaneModel) => {
    const location = pane.library.location;
    const folder = explorerHidden ? null : destination(location);
    const key = locationKey(location);
    const isCurrent = () => {
      const { activePaneId, panes } = useExplorerStore.getState();
      const active = panes.find((entry) => entry.id === pane.id);
      return (
        activePaneId === pane.id &&
        active?.selection === pane.selectionStore &&
        locationKey(active.location) === key &&
        pane.root.current?.hidden === false
      );
    };
    const restoreFocus = () => {
      if (!isCurrent()) return;
      const picked = pane.root.current?.querySelector<HTMLButtonElement>(
        '.subfolder-card[aria-pressed="true"]',
      );
      if (picked) picked.focus({ preventScroll: true });
      else pane.focusList({ preventScroll: true });
    };
    const clearAssetPick = () => {
      pane.selectionStore.getState().clear();
      pane.setSelected(null);
    };
    const run = async () => {
      if (
        !folder ||
        !isCurrent() ||
        creating.current ||
        useRename.getState().request
      )
        return;
      creating.current = true;
      try {
        if (folder.kind === "disk") {
          const created = await invoke("create_subfolder", {
            parent: folder.parent,
            name: newFolderName,
            uniqueName: true,
          });
          void qc.invalidateQueries({ queryKey: ["folders"] });
          if (!isCurrent() || useRename.getState().request) return;
          clearAssetPick();
          pane.useFolderPick.setState({ path: created.path });
          renameFolder(created.path, { restoreFocus });
        } else {
          const collection = await invoke("save_collection", {
            collection: {
              id: "",
              name: newFolderName,
              parent_id: folder.parent,
              filter: null,
            },
            uniqueName: true,
          });
          void qc.invalidateQueries({ queryKey: ["collections"] });
          if (!isCurrent() || useRename.getState().request) return;
          clearAssetPick();
          pane.useFolderPick.setState({ collectionId: collection.id });
          useRename.setState({
            request: { kind: "collection", collection, restoreFocus },
          });
        }
      } finally {
        creating.current = false;
      }
    };
    return {
      ...menuAction("newFolder", run),
      icon: "plus",
      disabled: !folder,
    } satisfies MenuItem;
  };
}
