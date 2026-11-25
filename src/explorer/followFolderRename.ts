import { isUnder, movedPath } from "../rename/renameStore";
import { useExplorerStore } from "./explorerStore";

/** A renamed folder: the lists showing it (or a folder inside it) follow. */
export function followFolderRename(from: string, to: string) {
  const state = useExplorerStore.getState();
  for (const { id, location, folderPick } of state.panes) {
    if (folderPick.getState().path === from) folderPick.setState({ path: to });
    if (location.source && isUnder(location.source, from))
      state.updatePane(id, {
        location: {
          ...location,
          source: movedPath(location.source, from, to),
        },
      });
  }
}
