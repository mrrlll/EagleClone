import {
  home,
  locationKey,
  type LibraryLocation,
} from "../app/useLibraryLocation";
import type { Collection } from "../generated/Collection";
import { useExplorerStore, type ExplorerTabState } from "./explorerStore";

function reconcileTab(
  tab: ExplorerTabState,
  byId: ReadonlyMap<string, Collection>,
) {
  function refresh(location: LibraryLocation) {
    if (!location.collection)
      return { location, changedFilter: false, gone: false };
    const current = byId.get(location.collection.id);
    if (!current) return { location: home, changedFilter: true, gone: true };
    if (JSON.stringify(current) === JSON.stringify(location.collection))
      return { location, changedFilter: false, gone: false };
    return {
      location: { ...location, collection: current },
      changedFilter:
        JSON.stringify(current.filter) !==
        JSON.stringify(location.collection.filter),
      gone: false,
    };
  }
  const current = refresh(tab.location);
  const history = tab.history.getState();
  const entries: typeof history.entries = [];
  let index = 0;
  let discardRestore = current.changedFilter;
  history.entries.forEach((entry, oldIndex) => {
    const latest = refresh(entry.location);
    if (latest.gone && oldIndex !== history.index) return;
    if (oldIndex === history.index && latest.changedFilter)
      discardRestore = true;
    const location =
      oldIndex === history.index && latest.gone
        ? current.location
        : latest.location;
    const key = locationKey(location);
    if (entries.at(-1)?.key !== key) {
      entries.push(
        location === entry.location
          ? entry
          : {
              key,
              location,
              view: latest.changedFilter ? undefined : entry.view,
            },
      );
    }
    if (oldIndex <= history.index) index = entries.length - 1;
  });
  if (
    entries.length !== history.entries.length ||
    entries.some((entry, at) => entry !== history.entries[at])
  ) {
    tab.history.setState({
      entries,
      index,
      restore: discardRestore ? null : history.restore,
    });
  }
  const picked = tab.folderPick.getState();
  if (picked.collectionId && !byId.has(picked.collectionId))
    tab.folderPick.setState({ collectionId: null, editing: null });
  if (current.location === tab.location) return tab;
  if (current.changedFilter) {
    tab.runtime.restore = undefined;
    tab.runtime.viewport = undefined;
    tab.selection.getState().clear();
  }
  return {
    ...tab,
    location: current.location,
    restored: tab.restored?.collection ? null : tab.restored,
    selected: current.changedFilter ? null : tab.selected,
  };
}

/** Reconcile every slot after the catalog publishes a new collection list. */
export function reconcileExplorerCollections(collections: Collection[]) {
  const byId = new Map(
    collections.map((collection) => [collection.id, collection]),
  );
  const state = useExplorerStore.getState();
  const panes = state.panes.map((pane) => {
    const tabs = pane.tabs.map((tab) => reconcileTab(tab, byId));
    return tabs.some((tab, index) => tab !== pane.tabs[index])
      ? { ...pane, tabs }
      : pane;
  });
  if (panes.some((pane, index) => pane !== state.panes[index]))
    useExplorerStore.setState({ panes });
}
