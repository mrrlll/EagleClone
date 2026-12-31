import { useEffect } from "react";
import { create } from "zustand";
import type { SelectionState } from "./selectionState";

export interface ExplorerVisit {
  scope: string;
  scrollTop: number;
  loadedCount: number;
  folderExpanded: boolean | undefined;
  selectedId: string | null;
  selection: SelectionState & { anchorId: string | null };
  folderPick: { path: string | null; collectionId: string | null };
}

interface Entry<T> {
  key: string;
  location: T;
  view?: ExplorerVisit;
}

export function createLocationHistory<T>(location: T, key: string) {
  return create<{
    entries: Entry<T>[];
    index: number;
    revision: number;
    restore: ExplorerVisit | null;
  }>(() => ({
    entries: [{ key, location }],
    index: 0,
    revision: 0,
    restore: null,
  }));
}

export function canApplyExplorerVisit(
  expected: { view: ExplorerVisit; sequence: number },
  liveView: ExplorerVisit | null,
  liveSequence: number,
) {
  return expected.view === liveView && expected.sequence === liveSequence;
}

export function useLocationHistory<T>(
  useHistory: ReturnType<typeof createLocationHistory<T>>,
  location: T,
  key: string,
  visit: (location: T) => void,
  capture: () => ExplorerVisit | undefined,
) {
  const history = useHistory();
  useEffect(() => {
    useHistory.setState((previous) => {
      const current = previous.entries[previous.index];
      // The same place shown another way (e.g. with its subfolders' files)
      // is not a new step: the entry just keeps how it looks now.
      if (current.key === key) {
        if (current.location === location) return previous;
        const entries = [...previous.entries];
        entries[previous.index] = { ...current, location };
        return { ...previous, entries };
      }
      return {
        entries: [
          ...previous.entries.slice(0, previous.index + 1),
          { key, location },
        ].slice(-100),
        index: Math.min(previous.index + 1, 99),
        restore: null,
      };
    });
  }, [useHistory, key, location]);
  function remember(current: typeof history) {
    // A second navigation can arrive while the old snapshot is still loading.
    const view = current.restore ? undefined : capture();
    if (!view) return current.entries;
    const entries = [...current.entries];
    entries[current.index] = { ...entries[current.index], view };
    return entries;
  }
  return {
    canBack: history.index > 0,
    canForward: history.index < history.entries.length - 1,
    revision: history.revision,
    restore: history.restore,
    finishRestore(view: ExplorerVisit) {
      if (useHistory.getState().restore === view)
        useHistory.setState({ restore: null });
    },
    leave() {
      const current = useHistory.getState();
      useHistory.setState({
        entries: remember(current),
        revision: current.revision + 1,
        restore: null,
      });
    },
    go(delta: number) {
      const current = useHistory.getState();
      const index = current.index + delta;
      const next = current.entries[index];
      if (!next) return;
      useHistory.setState({
        entries: remember(current),
        index,
        revision: current.revision + 1,
        restore: next.view ?? null,
      });
      visit(next.location);
    },
  };
}
