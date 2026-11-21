import { create } from "zustand";
import { invoke } from "../ipc";
import { createSelectionStore, usePreferences } from "../store";
import { createFolderPick } from "../rename/renameStore";
import { createLocationHistory } from "../useLocationHistory";
import {
  home,
  locationKey,
  parseLocation,
  type LibraryLocation,
} from "../app/useLibraryLocation";
import type { DisplayPreferences } from "../generated/DisplayPreferences";
import type { Row } from "../smart/rules";

export type ExplorerDisplay = Pick<
  DisplayPreferences,
  "view" | "size" | "sort" | "descending"
>;

export interface ExplorerPaneState {
  id: string;
  location: LibraryLocation;
  restored: LibraryLocation | null;
  history: ReturnType<typeof createLocationHistory<LibraryLocation>>;
  display: ExplorerDisplay;
  text: string;
  filterBarOpen: boolean;
  filterRows: Row[];
  seed: number;
  selection: ReturnType<typeof createSelectionStore>;
  folderPick: ReturnType<typeof createFolderPick>;
}

export interface ExplorerSplit {
  direction: "row" | "column";
  // The panes array stores their order. Share is the first pane's percentage.
  share: number;
}

interface ExplorerState {
  panes: ExplorerPaneState[];
  split: ExplorerSplit | null;
  activePaneId: string;
  updatePane: (id: string, patch: Partial<ExplorerPaneState>) => void;
  activate: (id: string) => void;
}

export const newSeed = () => Math.floor(Math.random() * 2 ** 31);

function defaultDisplay(): ExplorerDisplay {
  const { view, size, sort, descending } = usePreferences.getState();
  return { view, size, sort, descending };
}

function createPane(
  id: string,
  restored: LibraryLocation | null,
  display: ExplorerDisplay,
): ExplorerPaneState {
  return {
    id,
    location: restored ?? home,
    restored,
    history: createLocationHistory(home, locationKey(home)),
    display,
    text: "",
    filterBarOpen: false,
    filterRows: [],
    seed: newSeed(),
    selection: createSelectionStore(),
    folderPick: createFolderPick(),
  };
}

const initialPaneId = "primary";
export const useExplorerStore = create<ExplorerState>((set) => ({
  panes: [createPane(initialPaneId, null, defaultDisplay())],
  split: null,
  activePaneId: initialPaneId,
  updatePane: (id, patch) =>
    set((state) => ({
      panes: state.panes.map((pane) =>
        pane.id === id ? { ...pane, ...patch } : pane,
      ),
    })),
  activate: (id) =>
    set((state) =>
      state.activePaneId === id || !state.panes.some((pane) => pane.id === id)
        ? state
        : { activePaneId: id },
    ),
}));

export function setExplorerDisplay(
  id: string,
  patch: Partial<ExplorerDisplay>,
) {
  const state = useExplorerStore.getState();
  const pane = state.panes.find((entry) => entry.id === id);
  if (!pane) return;
  state.updatePane(id, { display: { ...pane.display, ...patch } });
  // Keep the existing display preferences available to legacy callers and
  // for the first pane when opening a library without explorer state.
  if (id === initialPaneId) usePreferences.getState().set(patch);
}

function readDisplay(raw: unknown, fallback: ExplorerDisplay): ExplorerDisplay {
  const value = raw as Partial<ExplorerDisplay> | null;
  const { view, size, sort, descending } = value ?? {};
  return {
    view:
      view === "grid" || view === "list" || view === "masonry"
        ? view
        : fallback.view,
    size:
      typeof size === "number" && Number.isFinite(size)
        ? Math.min(280, Math.max(100, size))
        : fallback.size,
    sort:
      sort &&
      [
        "name",
        "modified",
        "added",
        "size",
        "rating",
        "width",
        "height",
        "aspect_ratio",
      ].includes(sort)
        ? sort
        : fallback.sort,
    descending:
      typeof descending === "boolean" ? descending : fallback.descending,
  };
}

const key = "explorers";
export async function initializeExplorers(migratedDisplay: boolean) {
  const raw = await invoke("ui_state", { key }).catch(() => null);
  const fallback = defaultDisplay();
  let saved: { panes?: { location?: unknown; display?: unknown }[] } | null =
    null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    // An unreadable value is treated like a fresh library.
  }
  const entry = Array.isArray(saved?.panes) ? saved.panes[0] : undefined;
  const restored = entry
    ? parseLocation(entry.location)
    : await invoke("ui_state", { key: "location" })
        .then((legacy) => parseLocation(JSON.parse(legacy ?? "null")))
        .catch(() => null);
  const display = migratedDisplay
    ? fallback
    : readDisplay(entry?.display, fallback);
  useExplorerStore.setState({
    panes: [createPane(initialPaneId, restored, display)],
  });

  let previous = raw;
  let queue = Promise.resolve();
  const save = ({ panes, split, activePaneId }: ExplorerState) => {
    const value = JSON.stringify({
      panes: panes.map(({ id, location, display }) => ({
        id,
        location,
        display,
      })),
      split,
      activePaneId,
    });
    if (value === previous) return;
    previous = value;
    queue = queue
      .then(() => invoke("save_ui_state", { key, value }))
      .catch(() => {});
  };
  useExplorerStore.subscribe(save);
  save(useExplorerStore.getState());
}
