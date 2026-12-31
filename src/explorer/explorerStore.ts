import { create } from "zustand";
import { uiState } from "../persist";
import { useSettings } from "../settings/settingsStore";
import { notifyError } from "../app/useNotifications";
import { freezeTabSelection, loadTabs, saveTabs } from "../tabApi";
import { createTagManagerView, type TagManagerView } from "../tags/tagManagerView";
import type { Selection } from "../generated/Selection";
import { createSelectionStore, usePreferences } from "../store";
import { createFolderPick } from "../rename/renameStore";
import { createLocationHistory } from "./useLocationHistory";
import {
  home,
  locationKey,
  parseLocation,
  type LibraryLocation,
} from "../app/useLibraryLocation";
import type { DisplayPreferences } from "../generated/DisplayPreferences";
import type { Asset } from "../generated/Asset";
import type { Row } from "../smart/rules";
import { readListColumns, type ListColumnSettings } from "../grid/listColumns";

export type ExplorerDisplay = Pick<
  DisplayPreferences,
  "view" | "size" | "sort" | "descending"
> & {
  /** Columns chosen in the list view, kept with the pane like its sort. */
  listColumns?: ListColumnSettings;
};

const explorerPaneIds = ["primary", "secondary"] as const;
export type ExplorerPaneId = (typeof explorerPaneIds)[number];
export type ExplorerEdge = "top" | "bottom" | "left" | "right" | "center";

interface Viewport {
  scrollTop: number;
  anchorId?: string;
  anchorOffset?: number;
  anchorIndex?: number;
  folderExpanded?: boolean;
}

export interface SavedTabView extends Viewport {
  scope: string;
  selection: Selection;
  selectedId: string | null;
  selectionAnchorId: string | null;
}

interface TabRuntime {
  viewport?: Viewport;
  restore?: SavedTabView;
  appliedScope?: string;
  appliedRevision?: number;
  focusedRecent?: { scope: string; id: string };
  pointerAims: boolean;
  tagManagerView: ReturnType<typeof createTagManagerView>;
  searchTimer?: ReturnType<typeof setTimeout>;
  sourceAnchor?: import("./sourceSelection").SourceAnchor | null;
  preserveSelection?: boolean;
  revealId?: string;
  revealInteraction?: number;
}

export interface ExplorerTabState {
  tabId: string;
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
  runtime: TabRuntime;
}

export interface ExplorerPaneState {
  id: ExplorerPaneId;
  tabs: ExplorerTabState[];
  activeTabId: string;
}

export function activeExplorerTab(pane: ExplorerPaneState) {
  return pane.tabs.find((tab) => tab.tabId === pane.activeTabId) ?? pane.tabs[0];
}

interface ExplorerSplit {
  direction: "row" | "column";
  // The panes array stores their order. Share is the first pane's percentage.
  share: number;
}

interface ExplorerState {
  panes: ExplorerPaneState[];
  split: ExplorerSplit | null;
  activePaneId: ExplorerPaneId;
  updateTab: (id: ExplorerPaneId, tabId: string, patch: Partial<ExplorerTabState>) => void;
  openTab: (id: ExplorerPaneId, location?: LibraryLocation, revealId?: string) => string | undefined;
  duplicateTab: (id: ExplorerPaneId, tabId: string) => string | undefined;
  activateTab: (id: ExplorerPaneId, tabId: string) => void;
  closeTabs: (id: ExplorerPaneId, tabIds: string[]) => ExplorerPaneId | undefined;
  moveTab: (id: ExplorerPaneId, tabId: string, beforeId?: string) => void;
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

function createTab(
  location: LibraryLocation,
  display: ExplorerDisplay,
  restored = false,
  firstVisit = location,
): ExplorerTabState {
  return {
    tabId: crypto.randomUUID(),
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
    runtime: { pointerAims: true, tagManagerView: createTagManagerView() },
  };
}

function createPane(id: ExplorerPaneId, tab: ExplorerTabState): ExplorerPaneState {
  return { id, tabs: [tab], activeTabId: tab.tabId };
}

let explorerInteraction = 0;
export const getExplorerInteraction = () => explorerInteraction;
export const noteExplorerInteraction = () => ++explorerInteraction;

const initialPaneId = "primary";
const selectionCompactionThreshold = 512;
export const inactivePanes = {
  primary: createTab(home, defaultDisplay()),
  secondary: createTab(home, defaultDisplay()),
};
export const useExplorerStore = create<ExplorerState>((set, get) => ({
  panes: [createPane(initialPaneId, createTab(home, defaultDisplay()))],
  split: null,
  activePaneId: initialPaneId,
  updateTab: (id, tabId, patch) =>
    set((state) => ({
      panes: state.panes.map((pane) =>
        pane.id === id
          ? { ...pane, tabs: pane.tabs.map((tab) => tab.tabId === tabId ? { ...tab, ...patch } : tab) }
          : pane,
      ),
    })),
  openTab: (id, location = home, revealId) => {
    const pane = get().panes.find((entry) => entry.id === id);
    if (!pane) return;
    const tab = createTab(location, { ...activeExplorerTab(pane).display });
    tab.runtime.revealId = revealId;
    tab.runtime.revealInteraction = noteExplorerInteraction();
    set(({ panes }) => ({
      panes: panes.map((entry) => entry === pane
        ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.tabId }
        : entry),
      activePaneId: id,
    }));
    return tab.tabId;
  },
  duplicateTab: (id, tabId) => {
    const pane = get().panes.find((entry) => entry.id === id);
    const original = pane?.tabs.find((tab) => tab.tabId === tabId);
    if (!pane || !original) return;
    const tab = createTab(original.location, { ...original.display });
    noteExplorerInteraction();
    const { scope, stable, anchor, anchorId, excludedPositions, pendingSnapshot, selection } = original.selection.getState();
    Object.assign(tab, {
      text: original.text,
      search: original.search,
      filterRows: original.filterRows,
      filterBarOpen: original.filterBarOpen,
      seed: original.seed,
      selected: original.selected,
    });
    tab.runtime = {
      ...original.runtime,
      appliedRevision: 0,
      searchTimer: undefined,
      tagManagerView: createTagManagerView(original.runtime.tagManagerView.getState()),
      revealId: undefined,
    };
    tab.selection.setState({ scope, stable, selection: pendingSnapshot ? selection : stable, anchor, anchorId, excludedPositions, pendingSnapshot, pending: !!pendingSnapshot });
    if (pendingSnapshot) {
      void pendingSnapshot.then((frozen) => {
        if (tab.selection.getState().pendingSnapshot === pendingSnapshot)
          tab.selection.setState({ selection: frozen, stable: frozen, pending: false, pendingSnapshot: undefined });
      }, () => {
        if (tab.selection.getState().pendingSnapshot === pendingSnapshot)
          tab.selection.setState({ selection: stable, pending: false, pendingSnapshot: undefined });
      });
    }
    set(({ panes }) => ({
      panes: panes.map((entry) => entry === pane
        ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.tabId }
        : entry),
      activePaneId: id,
    }));
    return tab.tabId;
  },
  activateTab: (id, tabId) =>
    set((state) => {
      const pane = state.panes.find((entry) => entry.id === id);
      if (!pane?.tabs.some((tab) => tab.tabId === tabId)) return state;
      if (state.activePaneId === id && pane.activeTabId === tabId) return state;
      noteExplorerInteraction();
      return {
        activePaneId: id,
        panes: state.panes.map((entry) => entry === pane ? { ...pane, activeTabId: tabId } : entry),
      };
    }),
  closeTabs: (id, tabIds) => {
    const pane = get().panes.find((entry) => entry.id === id);
    if (!pane) return;
    const tabs = pane.tabs.filter((tab) => !tabIds.includes(tab.tabId));
    if (tabs.length === pane.tabs.length) return;
    if (tabs.length === 0) return get().closePane(id);
    noteExplorerInteraction();
    for (const tab of pane.tabs) {
      if (!tabs.includes(tab)) clearTimeout(tab.runtime.searchTimer);
    }
    const active = pane.tabs.findIndex((tab) => tab.tabId === pane.activeTabId);
    const next = pane.tabs.slice(active).find((tab) => tabs.includes(tab)) ?? tabs.at(-1)!;
    set(({ panes }) => ({
      panes: panes.map((entry) => entry === pane ? { ...pane, tabs, activeTabId: next.tabId } : entry),
    }));
    return id;
  },
  moveTab: (id, tabId, beforeId) =>
    set((state) => {
      const pane = state.panes.find((entry) => entry.id === id);
      const moving = pane?.tabs.find((tab) => tab.tabId === tabId);
      if (!pane || !moving || tabId === beforeId) return state;
      const tabs = pane.tabs.filter((tab) => tab !== moving);
      const destination = beforeId === undefined ? tabs.length : tabs.findIndex((tab) => tab.tabId === beforeId);
      if (destination < 0) return state;
      tabs.splice(destination, 0, moving);
      return { panes: state.panes.map((entry) => entry === pane ? { ...pane, tabs } : entry) };
    }),
  activate: (id) =>
    set((state) => {
      if (state.activePaneId === id || !state.panes.some((pane) => pane.id === id)) return state;
      noteExplorerInteraction();
      return { activePaneId: id };
    }),
  splitAt: (id, edge, location) => {
    const { panes } = get();
    if (panes.length !== 1 || panes[0].id !== id) return;
    const existing = panes[0];
    const nextId = id === "primary" ? "secondary" : "primary";
    const next = createPane(nextId, createTab(location, activeExplorerTab(existing).display));
    noteExplorerInteraction();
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
    const closing = panes.find((pane) => pane.id === id);
    for (const tab of closing?.tabs ?? []) clearTimeout(tab.runtime.searchTimer);
    const remaining = panes[0].id === id ? panes[1] : panes[0];
    noteExplorerInteraction();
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
  const tab = activeExplorerTab(pane);
  state.updateTab(id, tab.tabId, { display: { ...tab.display, ...patch } });
  // Keep the existing display preferences available to legacy callers and
  // for the first pane when opening a library without explorer state.
  const { listColumns: _, ...shared } = patch;
  if (id === initialPaneId && Object.keys(shared).length)
    usePreferences.getState().set(shared);
}

function readDisplay(raw: unknown, fallback: ExplorerDisplay): ExplorerDisplay {
  const value = raw as Partial<ExplorerDisplay> | null;
  const { view, size, sort, descending, listColumns } = value ?? {};
  return {
    listColumns: readListColumns(listColumns) ?? fallback.listColumns,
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
type SavedTab = Pick<ExplorerTabState, "tabId" | "location" | "display" | "text" | "search" | "filterRows" | "filterBarOpen" | "seed"> & {
  view?: SavedTabView;
  sourceAnchor?: TabRuntime["sourceAnchor"];
  tagView?: TagManagerView;
};
type SavedExplorers = {
  panes?: { id?: unknown; location?: unknown; display?: unknown; activeTabId?: unknown; tabs?: SavedTab[] }[];
  split?: Partial<ExplorerSplit> | null;
  activePaneId?: unknown;
};
const explorers = uiState("explorers", {
  decode: (value) => value as SavedExplorers | null,
  fallback: null,
});
const legacyLocation = uiState("location", {
  decode: parseLocation,
  fallback: null,
});

export function restoreExplorerPanes(saved: SavedExplorers | null, fallback: ExplorerDisplay, migratedDisplay: boolean) {
  const panes: ExplorerPaneState[] = [];
  const tabIds = new Set<string>();
  if (Array.isArray(saved?.panes)) {
    for (const entry of saved.panes) {
      const id = entry?.id;
      if ((id !== "primary" && id !== "secondary") || panes.some((pane) => pane.id === id))
        continue;
      const tabs: ExplorerTabState[] = [];
      if (Array.isArray(entry.tabs)) {
        for (const savedTab of entry.tabs) {
          const location = parseLocation(savedTab?.location);
          if (!location || typeof savedTab.tabId !== "string" || tabIds.has(savedTab.tabId)) continue;
          tabIds.add(savedTab.tabId);
          const tab = createTab(location, readDisplay(savedTab.display, fallback), true);
          tab.tabId = savedTab.tabId;
          tab.text = typeof savedTab.text === "string" ? savedTab.text : "";
          tab.search = typeof savedTab.search === "string" ? savedTab.search : tab.text;
          tab.filterRows = Array.isArray(savedTab.filterRows) ? savedTab.filterRows : [];
          tab.filterBarOpen = savedTab.filterBarOpen === true;
          if (Number.isInteger(savedTab.seed)) tab.seed = savedTab.seed;
          if (savedTab.tagView) tab.runtime.tagManagerView = createTagManagerView(savedTab.tagView);
          if (typeof savedTab.sourceAnchor?.path === "string")
            tab.runtime.sourceAnchor = savedTab.sourceAnchor;
          if (typeof savedTab.view?.scope === "string" && typeof savedTab.view.scrollTop === "number") {
            tab.runtime.restore = savedTab.view;
          }
          tabs.push(tab);
        }
      }
      if (!tabs.length) {
        const location = parseLocation(entry.location);
        const display = migratedDisplay && id === initialPaneId ? fallback : readDisplay(entry.display, fallback);
        tabs.push(createTab(location ?? home, display, !!location, id === initialPaneId ? home : location ?? home));
      }
      panes.push({
        id,
        tabs,
        activeTabId: tabs.find((tab) => tab.tabId === entry.activeTabId)?.tabId ?? tabs[0].tabId,
      });
    }
  }
  return panes;
}

let scheduleSave = () => {};
let flushSave = async () => true;
export const flushExplorerTabs = () => flushSave();
export const saveExplorerViewport = () => scheduleSave();

const carriedSnapshots = new WeakMap<Selection, Promise<Selection>>();
const visitSnapshots = new WeakMap<Selection, Promise<Selection>>();

function freezeCarriedSelection(selection: Selection) {
  const existing = carriedSnapshots.get(selection);
  if (existing) return existing;
  const pending = freezeTabSelection(selection);
  void pending.catch(() => {});
  carriedSnapshots.set(selection, pending);
  visitSnapshots.set(selection, pending.catch((): Selection => ({ kind: "ids", ids: [] })));
  return pending;
}

/** A visit present at enablement uses that exact snapshot, including after a failure. */
export function resolveExplorerVisitSelection(selection: Selection) {
  return visitSnapshots.get(selection);
}

export function freezeCarriedExplorerSelections() {
  const freeze = (selection: ExplorerTabState["selection"]) => {
    const pending = selection.getState().pendingSnapshot;
    if (pending) {
      const resume = () => {
        if (useSettings.getState().saved.general.explorerTabs &&
            selection.getState().pendingSnapshot !== pending)
          freeze(selection);
      };
      void pending.then(resume, resume);
      return;
    }
    void selection.getState().freezeCurrentQuery(freezeCarriedSelection).catch(
      (error) => notifyError(String(error), "一覧の選択を固定できません"),
    );
  };
  for (const { tabs } of useExplorerStore.getState().panes) {
    for (const tab of tabs) {
      const history = tab.history.getState();
      const visits = [
        ...history.entries.map((entry) => entry.view?.selection.selection),
        history.restore?.selection.selection,
        tab.runtime.restore?.selection,
        tab.selection.getState().stable,
      ];
      for (const saved of visits) {
        if (saved?.kind === "query") void freezeCarriedSelection(saved).catch(
          (error) => notifyError(String(error), "一覧の選択を固定できません"),
        );
      }
      freeze(tab.selection);
    }
  }
}

export async function initializeExplorers(migratedDisplay: boolean) {
  const current = await loadTabs<SavedExplorers>("explorer").catch((error) => {
    notifyError(String(error), "一覧タブを読み込めません");
    return undefined;
  });
  const legacy = current ? null : await explorers.load().catch(() => null);
  const saved = current ?? legacy?.value ?? null;
  const fallback = defaultDisplay();
  const panes = restoreExplorerPanes(saved, fallback, migratedDisplay);
  if (!panes.length) {
    const restored = await legacyLocation.load().then(({ value }) => value, () => null);
    panes.push(createPane(initialPaneId, createTab(restored ?? home, fallback, !!restored, home)));
  }
  const direction = saved?.split?.direction;
  const share = saved?.split?.share;
  const split = panes.length === 2 && (direction === "row" || direction === "column")
    ? { direction, share: typeof share === "number" && Number.isFinite(share) ? clampShare(share) : 50 }
    : null;
  if (!split) panes.splice(1);
  useExplorerStore.setState({
    panes,
    split,
    activePaneId: panes.find((pane) => pane.id === saved?.activePaneId)?.id ?? panes[0].id,
  });

  useSettings.subscribe((state, prior) => {
    if (state.saved.general.explorerTabs && !prior.saved.general.explorerTabs)
      freezeCarriedExplorerSelections();
  });
  if (useSettings.getState().saved.general.explorerTabs) freezeCarriedExplorerSelections();

  // A failed read must not replace the library's durable workspace.
  if (current === undefined) return;
  let hasDurableTabs = current !== null;
  let previous = JSON.stringify(current);
  let previousKeys = "";
  let previousLegacy = legacy?.raw;
  const legacyWriter = explorers.writer();
  let queue = Promise.resolve();
  let scheduled = false;
  const frozen = new WeakMap<Selection, Promise<Selection>>();
  let lastSaveSucceeded = true;
  const watched = new Map<ExplorerTabState["selection"], () => void>();
  const save = () => {
    if (scheduled) return;
    scheduled = true;
    queue = queue.then(async () => {
      scheduled = false;
      const { panes, split, activePaneId } = useExplorerStore.getState();
      if (!hasDurableTabs && !useSettings.getState().saved.general.explorerTabs) {
        const next = JSON.stringify({
          panes: panes.map((pane) => {
            const { location, display } = activeExplorerTab(pane);
            return { id: pane.id, location, display };
          }),
          split,
          activePaneId,
        });
        if (next !== previousLegacy) {
          await legacyWriter.writeRaw(next);
          previousLegacy = next;
        }
        return;
      }
      const keys = new Set<string>();
      const applyCompactions: (() => void)[] = [];
      const savedPanes = await Promise.all(panes.map(async ({ id, tabs, activeTabId }) => ({
        id,
        activeTabId,
        tabs: await Promise.all(tabs.map(async (tab): Promise<SavedTab> => {
          const { tabId, location, display, text, search, filterRows, filterBarOpen, seed, runtime } = tab;
          const state = tab.selection.getState();
          const chosen = state.stable;
          const view = runtime.restore ?? {
            ...runtime.viewport,
            scrollTop: runtime.viewport?.scrollTop ?? 0,
            scope: state.scope,
            selection: chosen,
            selectedId: tab.selected?.id ?? null,
            selectionAnchorId: state.anchorId,
          };
          const source = view.selection;
          const compact = source.kind === "frozen" &&
            source.excluded.length + source.included.length >= selectionCompactionThreshold;
          const freeze = compact || source.kind === "query" ||
            (source.kind === "ids" && source.ids.length > 0);
          if (freeze && !frozen.has(source)) {
            frozen.set(source, (resolveExplorerVisitSelection(source) ?? freezeTabSelection(source)).catch((error) => {
              frozen.delete(source);
              throw error;
            }));
          }
          const selection = await (frozen.get(source) ?? source);
          if (selection.kind === "frozen") keys.add(selection.key);
          if (compact && selection !== source) {
            applyCompactions.push(() => {
              const live = tab.selection.getState();
              if (!live.pending && live.selection === source && live.stable === source) {
                tab.selection.setState({ selection, stable: selection });
              }
              if (runtime.restore === view) runtime.restore = { ...view, selection };
            });
          }
          for (const entry of tab.history.getState().entries) {
            const historical = entry.view?.selection.selection;
            if (historical?.kind === "frozen") keys.add(historical.key);
          }
          if (chosen.kind === "frozen") keys.add(chosen.key);
          return {
            tabId, location, display, text, search, filterRows, filterBarOpen, seed,
            view: { ...view, selection },
            sourceAnchor: runtime.sourceAnchor,
            tagView: location.libraryView === "tags" ? runtime.tagManagerView.getState() : undefined,
          };
        })),
      })));
      const next = { panes: savedPanes, split, activePaneId };
      const serialized = JSON.stringify(next);
      const retained = [...keys].sort();
      const keySignature = JSON.stringify(retained);
      if (serialized !== previous || keySignature !== previousKeys) {
        await saveTabs("explorer", next, retained);
        previous = serialized;
        previousKeys = keySignature;
        hasDurableTabs = true;
      }
      for (const apply of applyCompactions) apply();
      lastSaveSucceeded = true;
    }).catch((error) => {
      lastSaveSucceeded = false;
      notifyError(String(error), "一覧タブを保存できません");
    });
  };
  const track = () => {
    const stores = new Set(useExplorerStore.getState().panes.flatMap(({ tabs }) => tabs.map((tab) => tab.selection)));
    for (const [store, unwatch] of watched) {
      if (!stores.has(store)) {
        unwatch();
        watched.delete(store);
      }
    }
    for (const store of stores) {
      if (!watched.has(store)) watched.set(store, store.subscribe((state, prior) => {
        if (state.stable !== prior.stable) save();
      }));
    }
    save();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  scheduleSave = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 150);
  };
  flushSave = async () => {
    clearTimeout(timer);
    const pending = [...watched.keys()].map((store) => store.getState().pendingSnapshot);
    await Promise.allSettled(pending);
    save();
    await queue;
    return lastSaveSucceeded;
  };
  useExplorerStore.subscribe(track);
  useSettings.subscribe((state, prior) => {
    if (state.saved.general.explorerTabs !== prior.saved.general.explorerTabs) save();
  });
  track();
}
