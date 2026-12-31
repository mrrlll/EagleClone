import { isUnder, movedPath } from "../rename/renameStore";
import { locationKey } from "../app/useLibraryLocation";
import { useExplorerStore } from "./explorerStore";

/** A renamed folder: the lists showing it (or a folder inside it) follow. */
export function followFolderRename(from: string, to: string) {
  const state = useExplorerStore.getState();
  for (const { id, tabs } of state.panes) for (const { tabId, location, folderPick, history, runtime } of tabs) {
    if (folderPick.getState().path === from) folderPick.setState({ path: to });
    history.setState(({ entries }) => ({
      entries: entries.map((entry) => {
        if (!entry.location.source || !isUnder(entry.location.source, from)) return entry;
        const location = { ...entry.location, source: movedPath(entry.location.source, from, to) };
        return { ...entry, location, key: locationKey(location) };
      }),
    }));
    if (location.source && isUnder(location.source, from)) {
      runtime.preserveSelection = true;
      state.updateTab(id, tabId, {
        location: {
          ...location,
          source: movedPath(location.source, from, to),
        },
      });
    }
  }
}
