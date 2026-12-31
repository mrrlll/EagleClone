import { queryKeys } from "../queryKeys";
import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { menuAction } from "../actions";
import { locationKey, type LibraryLocation } from "../app/useLibraryLocation";
import type { MenuItem } from "../ui/ContextMenu";
import { invoke } from "../ipc";
import { useRename } from "../rename/renameStore";
import { activeExplorerTab, useExplorerStore } from "./explorerStore";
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
      const slot = panes.find((entry) => entry.id === pane.id);
      const active = slot && activeExplorerTab(slot);
      return (
        activePaneId === pane.id &&
        active?.selection === pane.selectionStore &&
        locationKey(active.location) === key &&
        pane.root.current?.hidden === false
      );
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
        pane.useFolderPick.getState().editing ||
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
          void qc.invalidateQueries({ queryKey: queryKeys.folders() });
          if (!isCurrent() || useRename.getState().request) return;
          clearAssetPick();
          pane.useFolderPick.setState({
            path: created.path,
            editing: created.path,
          });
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
          void qc.invalidateQueries({ queryKey: queryKeys.collections() });
          if (!isCurrent() || useRename.getState().request) return;
          clearAssetPick();
          pane.useFolderPick.setState({
            collectionId: collection.id,
            editing: collection.id,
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
