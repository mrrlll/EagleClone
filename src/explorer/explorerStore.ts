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
import type { Asset } from "../generated/Asset";
import type { Row } from "../smart/rules";

export type ExplorerDisplay = Pick<
  DisplayPreferences,
  "view" | "size" | "sort" | "descending"
>;

export const explorerPaneIds = ["primary", "secondary"] as const;
export type ExplorerPaneId = (typeof explorerPaneIds)[number];
export type ExplorerEdge = "top" | "bottom" | "left" | "right" | "center";

export interface ExplorerPaneState {
  id: ExplorerPaneId;
  location: LibraryLocation;
  restored: LibraryLocation | null;
  history: ReturnType<typeof createLocationHistory<LibraryLocation>>;
  display: ExplorerDisplay;
  text: string;
  search: string;
  selected: Asset | null;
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
  activePaneId: ExplorerPaneId;
  updatePane: (id: ExplorerPaneId, patch: Partial<ExplorerPaneState>) => void;
  activate: (id: ExplorerPaneId) => void;
  splitAt: (
    id: ExplorerPaneId,
    edge: Exclude<ExplorerEdge, "center">,
    location: LibraryLocation,
  ) => ExplorerPaneId | undefined;
  closePane: (id: ExplorerPaneId) => ExplorerPaneId | undefined;
  resize: (share: number) => void;
}

export const newSeed = () => Math.floor(Math.random() * 2 ** 31);

function defaultDisplay(): ExplorerDisplay {
  const { view, size, sort, descending } = usePreferences.getState();
  return { view, size, sort, descending };
}

function createPane(
  id: ExplorerPaneId,
  location: LibraryLocation,
  display: ExplorerDisplay,
  restored = false,
): ExplorerPaneState {
  const firstVisit = restored && id === "primary" ? home : location;
  return {
    id,
    location,
    restored: restored ? location : null,
    history: createLocationHistory(firstVisit, locationKey(firstVisit)),
    display,
    text: "",
    search: "",
    selected: null,
    filterBarOpen: false,
    filterRows: [],
    seed: newSeed(),
    selection: createSelectionStore(),
    folderPick: createFolderPick(),
  };
}

const initialPaneId = "primary";
export const inactivePanes = {
  primary: createPane("primary", home, defaultDisplay()),
  secondary: createPane("secondary", home, defaultDisplay()),
};
export const useExplorerStore = create<ExplorerState>((set, get) => ({
  panes: [createPane(initialPaneId, home, defaultDisplay())],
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
  splitAt: (id, edge, location) => {
    const { panes } = get();
    if (panes.length !== 1 || panes[0].id !== id) return;
    const existing = panes[0];
    const nextId = id === "primary" ? "secondary" : "primary";
    const next = createPane(nextId, location, existing.display);
    set({
      panes:
        edge === "top" || edge === "left" ? [next, existing] : [existing, next],
      split: {
        direction: edge === "top" || edge === "bottom" ? "column" : "row",
        share: 50,
      },
      activePaneId: nextId,
    });
    return nextId;
  },
  closePane: (id) => {
    const { panes } = get();
    if (panes.length !== 2) return;
    if (panes[0].id !== id && panes[1].id !== id) return;
    const remaining = panes[0].id === id ? panes[1] : panes[0];
    set({ panes: [remaining], split: null, activePaneId: remaining.id });
    return remaining.id;
  },
  resize: (share) =>
    set(({ split }) =>
      split ? { split: { ...split, share: clampShare(share) } } : {},
    ),
}));

export function setExplorerDisplay(
  id: ExplorerPaneId,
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

const clampShare = (share: number) => Math.min(80, Math.max(20, share));
const key = "explorers";
export async function initializeExplorers(migratedDisplay: boolean) {
  const raw = await invoke("ui_state", { key }).catch(() => null);
  const fallback = defaultDisplay();
  let saved: {
    panes?: { id?: unknown; location?: unknown; display?: unknown }[];
    split?: Partial<ExplorerSplit>;
    activePaneId?: unknown;
  } | null = null;
  try {
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    // An unreadable value is treated like a fresh library.
  }
  const panes: ExplorerPaneState[] = [];
  if (Array.isArray(saved?.panes)) {
    for (const entry of saved.panes) {
      const id = entry?.id;
      if (
        (id !== "primary" && id !== "secondary") ||
        panes.some((pane) => pane.id === id)
      )
        continue;
      const location = parseLocation(entry.location);
      const display =
        migratedDisplay && id === initialPaneId
          ? fallback
          : readDisplay(entry.display, fallback);
      panes.push(createPane(id, location ?? home, display, !!location));
    }
  }
  if (!panes.length) {
    const restored = await invoke("ui_state", { key: "location" })
      .then((legacy) => parseLocation(JSON.parse(legacy ?? "null")))
      .catch(() => null);
    panes.push(
      createPane(initialPaneId, restored ?? home, fallback, !!restored),
    );
  }
  const direction = saved?.split?.direction;
  const share = saved?.split?.share;
  const split =
    panes.length === 2 && (direction === "row" || direction === "column")
      ? {
          direction,
          share:
            typeof share === "number" && Number.isFinite(share)
              ? clampShare(share)
              : 50,
        }
      : null;
  if (!split) panes.splice(1);
  useExplorerStore.setState({
    panes,
    split,
    activePaneId:
      panes.find((pane) => pane.id === saved?.activePaneId)?.id ?? panes[0].id,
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
