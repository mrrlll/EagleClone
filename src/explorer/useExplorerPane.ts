import { queryKeys } from "../queryKeys";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { isUnder } from "../rename/renameStore";
import { invoke } from "../ipc";
import {
  showsSubfolders,
  subfolderQuery,
  useFolderSubfolders,
} from "./folderSubfolders";
import { parentTarget } from "./parentLocation";
import { resolveSourceSelection } from "./sourceSelection";
import { matchesShortcut } from "../actions";
import { explorerSelectionSummaryOptions } from "./explorerSelectionSummary";
import { constrainSelection, hasActionableSelection, isSelected } from "./selectionState";
import { rowProblem, toFilter } from "../smart/rules";
import { searchTerms, searchTextFilter } from "./searchTerms";
import { home, useLibraryLocation, viewFilters, type LibraryLocation } from "../app/useLibraryLocation";
import { useSettings } from "../settings/settingsStore";
import { freezeTabSelection, tabAssetIndex, tabSelectionMembers } from "../tabApi";
import { pathKey } from "../paths";
import { notifyError as setError } from "../app/useNotifications";
import {
  activeExplorerTab,
  getExplorerInteraction,
  noteExplorerInteraction,
  saveExplorerViewport,
  resolveExplorerVisitSelection,
  newSeed,
  inactivePanes,
  setExplorerDisplay,
  useExplorerStore,
  type ExplorerTabState,
  type ExplorerPaneId,
} from "./explorerStore";
import type { AssetCanvasHandle } from "../grid/AssetCanvas";
import type { Asset } from "../generated/Asset";
import type { Filter } from "../generated/Filter";
import type { SearchRequest } from "../generated/SearchRequest";
import type { Selection } from "../generated/Selection";
import { reconcileExplorerCollections } from "./reconcileExplorerCollections";
import { beginExplorerFileReveal, revealViewportMatches } from "./revealExplorerFile";
import { canApplyExplorerVisit, type ExplorerVisit } from "./useLocationHistory";

const emptyIds: Selection = { kind: "ids", ids: [] };

function useVisitSelection(selection: Selection | undefined) {
  const pending = selection && resolveExplorerVisitSelection(selection);
  const [settled, setSettled] = useState<{ source: Selection; value: Selection }>();
  useEffect(() => {
    if (!pending || !selection) return;
    let active = true;
    void pending.then((value) => {
      if (active) setSettled({ source: selection, value });
    });
    return () => { active = false; };
  }, [selection, pending]);
  if (!pending) return selection;
  return settled?.source === selection ? settled.value : undefined;
}

/** Query, navigation and keyboard state for one explorer. */
export function useExplorerPane(
  id: ExplorerPaneId,
  dragActive: React.RefObject<boolean>,
) {
  const stored = useExplorerStore((state) =>
    state.panes.find((pane) => pane.id === id),
  );
  const pane = stored ? activeExplorerTab(stored) : inactivePanes[id];
  const { tabId, runtime } = pane;
  const tabsEnabled = useSettings((state) => state.saved.general.explorerTabs) === true;
  const {
    location,
    restored,
    display,
    text,
    search,
    selected: storedSelected,
    filterRows,
    filterBarOpen,
    seed,
  } = pane;
  const currentPane = () => useExplorerStore.getState().panes
    .find((entry) => entry.id === id)?.tabs.find((entry) => entry.tabId === tabId);
  const isActiveTab = () => useExplorerStore.getState().panes
    .some((entry) => entry.id === id && entry.activeTabId === tabId);
  const update = (patch: Partial<ExplorerTabState>) => {
    if (currentPane()) useExplorerStore.getState().updateTab(id, tabId, patch);
  };
  function setText(text: string) {
    noteExplorerInteraction();
    update({ text });
    clearTimeout(runtime.searchTimer);
    runtime.searchTimer = setTimeout(() => {
      runtime.searchTimer = undefined;
      update({ search: text });
    }, 180);
  }
  const setFilterRows = (filterRows: ExplorerTabState["filterRows"]) => {
    noteExplorerInteraction();
    update({ filterRows });
  };
  const setFilterBarOpen = (filterBarOpen: boolean) =>
    update({ filterBarOpen });
  const setSearch = (search: string) => {
    noteExplorerInteraction();
    clearTimeout(runtime.searchTimer);
    runtime.searchTimer = undefined;
    update({ search });
  };
  const root = useRef<HTMLElement>(null);
  const useSelectionStore = pane.selection;
  const useFolderPick = pane.folderPick;
  const selectionStore = useSelectionStore;
  const selectionState = useSelectionStore();
  const setSelected = (value: React.SetStateAction<Asset | null>) => {
    const current = currentPane();
    if (!current) return;
    const selected =
      typeof value === "function" ? value(current.selected) : value;
    if (selected !== current.selected) update({ selected });
  };
  const captureVisit = useRef<() => ExplorerVisit | undefined>(() => undefined);
  const library = useLibraryLocation(
    location,
    pane.history,
    (change) => {
      const current = currentPane();
      if (current) update({ location: change(current.location) });
    },
    () => captureVisit.current(),
  );
  const { restore, revision, finishRestore } = library.history;
  const setDisplay = (patch: Partial<ExplorerTabState["display"]>) => {
    if (isActiveTab()) { noteExplorerInteraction(); setExplorerDisplay(id, patch); }
  };
  const preferences = { ...display, set: setDisplay };
  const focusList = (options?: FocusOptions) =>
    canvas.current?.element()?.focus(options);
  /**
   * `recursive` given (checkbox, context menu) changes the folder's saved
   * setting; otherwise the folder opens the way it was last shown.
   */
  function openFolder(path: string, recursive?: boolean) {
    if (recursive !== undefined)
      useFolderSubfolders.getState().set(path, recursive);
    library.openFolder(path, recursive ?? showsSubfolders(path));
  }
  const activeFilterRows = useMemo(
    () => filterRows.filter((row) => !rowProblem(row)),
    [filterRows],
  );
  const advanced = useMemo(
    () => toFilter({ type: "group", match: "all", items: activeFilterRows }),
    [activeFilterRows],
  );
  const { source, includeSubfolders, collection, tag, libraryView } =
    library.location;
  // Three views decide their own order: shuffled, most recently opened first,
  // or newest arrival in 「インポート」 first.
  const random = libraryView === "random";
  const recent = libraryView === "recent";
  const imports = libraryView === "imports";
  const sort = random
    ? "random"
    : recent
      ? "used"
      : imports
        ? "imported"
        : preferences.sort;
  const descending = random
    ? false
    : recent || imports
      ? true
      : preferences.descending;
  const inTrash = libraryView === "trash";
  const tagManager = libraryView === "tags";
  const reshuffle = () => { noteExplorerInteraction(); update({ seed: newSeed() }); };
  const focusedRecent = runtime.focusedRecent;
  const setFocusedRecent = (value: typeof focusedRecent) => {
    runtime.focusedRecent = value;
    // Recent links use synthetic IDs and are intentionally excluded from selection.
    update({});
  };
  const [gridTarget, setGridTarget] = useState<{
    scope: string;
    tabId: string;
    index: number;
    toggle: boolean;
    range: boolean;
    focusOnly: boolean;
  } | null>(null);
  const canvas = useRef<AssetCanvasHandle>(null);
  useEffect(() => {
    if (stored && text !== search && runtime.searchTimer === undefined) setText(text);
  }, [text, search, pane.selection]);
  const terms = useMemo(() => searchTerms(search), [search]);
  const textFilter = useMemo(() => searchTextFilter(terms), [terms]);
  const filter: Filter = recent && !terms.length && !activeFilterRows.length && !tag && !source && !collection
    ? { kind: "used" }
    : {
    kind: "all",
    rules: [
      textFilter,
      advanced,
      ...(viewFilters[libraryView] ? [viewFilters[libraryView]] : []),
      ...(tag ? [{ kind: "tag", value: tag } as Filter] : []),
      ...(source
        ? [
            {
              kind: includeSubfolders ? "source" : "directory",
              path: source,
            } as Filter,
          ]
        : []),
      ...(collection
        ? [
            collection.filter ??
              ({ kind: "collection", id: collection.id } as Filter),
          ]
        : []),
    ],
  };
  const scope = JSON.stringify({ filter, sort, descending, seed });
  const request: SearchRequest = { filter, sort, descending, offset: 0, seed };
  const rawSelection = selectionState.scope === scope ? selectionState.selection : emptyIds;
  const selection = useMemo(
    () => constrainSelection(rawSelection, filter),
    [rawSelection, scope],
  );
  const selecting = selectionState.scope === scope && selectionState.pending;
  const hasSelectionInput = selection.kind !== "ids" || selection.ids.length > 0;
  const [visible, setVisible] = useState<{ tabId: string; ids: string[] }>();
  const visibleIds = visible?.tabId === tabId ? visible.ids : [];
  const frozenKey = selection.kind === "frozen" ? selection.key : undefined;
  const frozenMembers = useQuery({
    queryKey: queryKeys.assets("tab-selection-members", frozenKey, scope, visibleIds),
    queryFn: () => frozenKey ? tabSelectionMembers(
      constrainSelection({ kind: "frozen", key: frozenKey, included: [], excluded: [] }, filter),
      visibleIds,
    ) : Promise.resolve([]),
    enabled: !!stored && !!frozenKey && visibleIds.length > 0,
    staleTime: Infinity,
    gcTime: 30_000,
  });
  const pendingMembership = !!frozenKey && visibleIds.length > 0 && frozenMembers.isPending;
  const selectedSet = useMemo(() => {
    if (selection.kind === "ids") return new Set(selection.ids);
    if (selection.kind !== "frozen") return new Set<string>();
    const set = new Set(frozenMembers.data ?? []);
    for (const id of selection.included) set.add(id);
    for (const id of selection.excluded) set.delete(id);
    return set;
  }, [selection, frozenMembers.data]);
  const selectedAt = (id: string, index: number) =>
    !id.startsWith("recent-") && (selection.kind === "query"
      ? isSelected(selection, id, index)
      : selectedSet.has(id));
  useLayoutEffect(() => {
    if (!stored || (runtime.appliedScope === scope && runtime.appliedRevision === revision))
      return;
    const first = runtime.appliedScope === undefined;
    const snapshot = runtime.restore;
    runtime.appliedScope = scope;
    runtime.appliedRevision = revision;
    const current = useSelectionStore.getState();
    if (runtime.preserveSelection) {
      runtime.preserveSelection = false;
      if (snapshot) runtime.restore = { ...snapshot, scope };
      useSelectionStore.setState({ scope });
      return;
    }
    if (current.scope !== scope) current.setScope(scope);
    else current.clear();
    if (snapshot?.scope === scope && !resolveExplorerVisitSelection(snapshot.selection)) {
      useSelectionStore.setState({
        selection: snapshot.selection,
        stable: snapshot.selection,
        anchorId: snapshot.selectionAnchorId ?? null,
      });
    }
    if (!first) runtime.viewport = undefined;
    runtime.focusedRecent = undefined;
    setSelected(null);
    useFolderPick.setState({ path: null, collectionId: null, editing: null });
  }, [scope, revision, pane.selection]);
  // Used by App shortcuts. Store this with the tab across tab switches.
  const pointerAims = useMemo(() => ({
    get current() { return runtime.pointerAims; },
    set current(value: boolean) { runtime.pointerAims = value; },
  }), [runtime]);
  useEffect(() => {
    if (!stored) return;
    const moved = () => {
      pointerAims.current = true;
    };
    window.addEventListener("pointermove", moved, { passive: true });
    // Start with the keyboard on the file list once it has appeared.
    let tries = 0;
    const timer = setInterval(() => {
      const list = canvas.current?.element();
      if (
        list &&
        document.activeElement === document.body &&
        useExplorerStore.getState().activePaneId === id
      )
        list.focus({ preventScroll: true });
      if (list || ++tries > 50) clearInterval(timer);
    }, 100);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointermove", moved);
    };
  }, [pane.selection]);
  /** The tile under the mouse, if any. */
  function hoveredTile() {
    const element = canvas.current
      ?.element()
      ?.querySelector<HTMLElement>(".tile:hover");
    const id = element?.dataset.assetId;
    const index = id ? items.findIndex((item) => item.id === id) : -1;
    return index < 0 ? null : { asset: items[index], index };
  }
  function selectAsset(
    a: Asset,
    index: number,
    modifiers: { toggle?: boolean; range?: boolean } = {},
  ) {
    if (!isActiveTab() || assets.isPlaceholderData || items[index]?.id !== a.id) return;
    if ((modifiers.toggle || modifiers.range) && pendingSelection) return;
    cancelViewport();
    setGridTarget(null);
    if (a.id.startsWith("recent-")) {
      setFocusedRecent({ scope, id: a.id });
      if (!modifiers.toggle && !modifiers.range) {
        useSelectionStore.getState().clear();
        setSelected(null);
      }
      return;
    }
    setFocusedRecent(undefined);
    setSelected(a);
    if (modifiers.range)
      void useSelectionStore
        .getState()
        .range(scope, request, a.id, index, !!modifiers.toggle, (args) =>
          invoke("freeze_range", {
            ...args,
            addTo: args.addTo && constrainSelection(args.addTo, filter),
          }),
        )
        .catch((e) => setError(String(e)));
    else
      useSelectionStore
        .getState()
        .select(scope, request, a.id, index, !!modifiers.toggle, false, selectedAt(a.id, index));
  }
  // The list grows as the user scrolls; each page is the next 256 matches.
  const assets = useInfiniteQuery({
    enabled: !!stored,
    queryKey: queryKeys.assets(filter, sort, descending, seed, tabsEnabled ? tabId : null),
    queryFn: ({ pageParam }) =>
      invoke("search_assets", {
        request: { filter, offset: pageParam.offset, sort, descending, seed },
        knownTotal: pageParam.total,
      }),
    initialPageParam: { offset: 0, total: null } as {
      offset: number;
      total: number | null;
    },
    placeholderData: (previous, query) => !tabsEnabled || query?.queryKey.at(-1) === tabId
      ? keepPreviousData(previous)
      : undefined,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce(
        (count, page) => count + page.items.length,
        0,
      );
      const total = pages[0].total;
      return last.items.length && loaded < total
        ? { offset: loaded, total }
        : undefined;
    },
  });
  const sources = useQuery({
    queryKey: queryKeys.sources(),
    queryFn: () => invoke("sources"),
  });
  const collections = useQuery({
    queryKey: queryKeys.collections(),
    queryFn: () => invoke("collections"),
  });
  useEffect(() => {
    if (collections.data && !collections.isFetching && !collections.isError)
      reconcileExplorerCollections(collections.data);
  }, [collections.data, collections.isFetching, collections.isError]);
  const up = parentTarget(
    library.location,
    sources.data ?? [],
    collections.data ?? [],
  );
  const goUp = up
    ? () => {
        if (up.kind === "collection") {
          library.openCollection(up.collection);
        } else {
          // The folder just left is picked in the parent's subfolder list.
          pickAfterUp.current = { tabId, path: up.child };
          openFolder(up.path);
        }
      }
    : undefined;
  const pickAfterUp = useRef<{tabId: string; path: string} | null>(null);
  useEffect(() => {
    const child = pickAfterUp.current;
    pickAfterUp.current = null;
    if (child?.tabId === tabId && source) useFolderPick.setState({ path: child.path });
  }, [source, tabId]);
  // The app reopens where it was last time. Once, at start: a folder that is
  // gone falls back to its registered root (or home), a deleted collection
  // to home, and a renamed one is refreshed.
  useEffect(() => {
    if (!restored || !sources.data || (restored.collection && collections.isFetching)) return;
    update({ restored: null });
    const place = restored;
    if (place !== library.location) return;
    if (!place.source) return;
    const moved = resolveSourceSelection(place.source, runtime.sourceAnchor ?? null, sources.data);
    const path = moved.path ?? place.source;
    const root = moved.anchor ?? sources.data.find((entry) => isUnder(path, entry.path));
    if (!root) {
      runtime.restore = undefined;
      library.goHome();
      return;
    }
    runtime.sourceAnchor = root;
    const validated = path === place.source ? place : { ...place, source: path };
    if (validated !== place) {
      runtime.preserveSelection = true;
      library.replace(validated);
    }
    if (root.path === path) return;
    invoke("list_folders", { path }).catch(() => {
      if (currentPane()?.location === validated) {
        runtime.restore = undefined;
        library.openFolder(root.path, showsSubfolders(root.path));
      }
    });
  }, [restored, library.location, sources.data, collections.isFetching, tabId]);
  useEffect(() => {
    if (!sources.data || restored) return;
    const next = resolveSourceSelection(
      source,
      runtime.sourceAnchor ?? null,
      sources.data ?? [],
    );
    if (runtime.sourceAnchor?.path !== next.anchor?.path || runtime.sourceAnchor?.identity !== next.anchor?.identity) {
      runtime.sourceAnchor = next.anchor;
      saveExplorerViewport();
    }
    if (next.path !== source) {
      runtime.preserveSelection = !!next.path;
      library.replaceSource(next.path);
    }
  }, [source, sources.data, pane.selection, restored]);
  const items = useMemo(
    () => assets.data?.pages.flatMap((page) => page.items) ?? [],
    [assets.data],
  );
  const total = assets.data?.pages[0]?.total ?? 0;
  const pendingSelection = selecting || pendingMembership || (
    (tabsEnabled || selection.kind === "frozen") && hasSelectionInput &&
    (assets.isPending || assets.isRefetching || assets.isPlaceholderData)
  );
  const selectionSummary = useQuery(explorerSelectionSummaryOptions(
    selection,
    !!stored && hasSelectionInput && !selecting,
  ));
  // An explicit selection of a currently loaded item works immediately,
  // including with tabs off. An off-page selection needs the scoped count.
  const hasVisibleId = selection.kind === "ids" && hasSelectionInput &&
    !assets.isPlaceholderData && items.some((asset) => selectedSet.has(asset.id));
  const hasSelection = hasActionableSelection(selection, total, hasVisibleId,
    selectionSummary.data?.count,
  );
  const selected = storedSelected && !assets.isPlaceholderData
    ? items.find((asset) => asset.id === storedSelected.id) ?? (tabsEnabled ? null : storedSelected)
    : null;
  const selectedIdToValidate = !selected && storedSelected?.id;
  const selectedPosition = useQuery({
    queryKey: queryKeys.assets("selected-tab-position", scope, selectedIdToValidate, selectionState.sequence),
    queryFn: () => selectedIdToValidate ? tabAssetIndex(request, selectedIdToValidate) : null,
    enabled: !!selectedIdToValidate && !assets.isPending && !assets.isPlaceholderData,
  });
  useEffect(() => {
    if (selectedIdToValidate && selectedPosition.isSuccess && selectedPosition.data === null) {
      const live = selectionStore.getState();
      if (live.scope === scope && live.sequence === selectionState.sequence)
        setSelected((asset) => asset?.id === selectedIdToValidate ? null : asset);
    }
  }, [selectedIdToValidate, selectedPosition.data, selectedPosition.isSuccess, scope, selectionState.sequence]);
  const recursiveFilter: Filter = filter.kind === "used" ? filter : {
    kind: "all",
    rules: filter.rules.map((rule) =>
      rule.kind === "directory" ? { kind: "source", path: rule.path } : rule,
    ),
  };
  const recursiveCount = useQuery({
    queryKey: queryKeys.assets("recursiveSearchCount", recursiveFilter),
    queryFn: () => invoke("count_assets", { filter: recursiveFilter }),
    enabled: !!stored && !!source && !includeSubfolders && terms.length > 0,
  });
  function searchSubfolders() {
    if (!source) return;
    useFolderSubfolders.getState().set(source, true);
    library.replace({ ...library.location, includeSubfolders: true });
  }
  const loadMore = useCallback(() => {
    if (assets.hasNextPage && !assets.isFetching) void assets.fetchNextPage();
  }, [assets.hasNextPage, assets.isFetching, assets.fetchNextPage]);
  captureVisit.current = () => {
    const element = canvas.current?.element();
    const state = selectionStore.getState();
    const current = currentPane();
    if (
      !element ||
      !current ||
      state.scope !== scope ||
      assets.isPlaceholderData
    )
      return;
    const { path, collectionId } = useFolderPick.getState();
    const selection = state.pending ? state.stable : state.selection;
    const selectedId = current.selected?.id ?? null;
    const neededIds = new Set(selection.kind === "ids" ? selection.ids : []);
    if (selectedId) neededIds.add(selectedId);
    if (state.anchorId) neededIds.add(state.anchorId);
    for (const tile of element.querySelectorAll<HTMLElement>(
      "[data-asset-id]",
    )) {
      const id = tile.dataset.assetId;
      if (id) neededIds.add(id);
    }
    let loadedCount = items.length;
    while (loadedCount > 0 && !neededIds.has(items[loadedCount - 1].id))
      loadedCount--;
    return {
      scope,
      scrollTop: element.scrollTop,
      loadedCount,
      folderExpanded:
        element.querySelector<HTMLDetailsElement>(".subfolder-section")?.open,
      selectedId,
      selection: {
        selection,
        anchor: state.anchor,
        anchorId: state.anchorId,
        excludedPositions: state.excludedPositions,
      },
      folderPick: { path, collectionId },
    };
  };
  const restoreFolders = useQuery({
    ...subfolderQuery(source),
    enabled: !!source && (!!restore || !!runtime.restore || !!runtime.viewport || !!runtime.revealId),
  });
  const foldersPending = !!source && restoreFolders.isPending;
  const getViewport = (element: HTMLElement) => {
    const top = element.getBoundingClientRect().top;
    const bottom = top + element.clientHeight;
    const anchor = Array.from(element.querySelectorAll<HTMLElement>("[data-asset-id]"))
      .find((tile) => {
        const bounds = tile.getBoundingClientRect();
        return bounds.bottom > top && bounds.top < bottom;
      });
    return {
      scrollTop: element.scrollTop,
      anchorId: anchor?.dataset.assetId,
      anchorIndex: anchor?.dataset.assetIndex
        ? Number(anchor.dataset.assetIndex)
        : element.scrollTop > 0 && element.scrollHeight > 0
          ? Math.floor(items.length * element.scrollTop / element.scrollHeight)
          : undefined,
      anchorOffset: anchor ? anchor.getBoundingClientRect().top - top : undefined,
      folderExpanded: element.querySelector<HTMLDetailsElement>(".subfolder-section")?.open,
    };
  };
  const [viewportVisible, setViewportVisible] = useState(false);
  const [viewportJob, setViewportJob] = useState<{ tabId: string; revision: number; scope: string; snapshot: typeof runtime.viewport; selectedId?: string; revealId?: string; revealInteraction?: number; revealSequence?: number; savedSelection?: Selection; savedSelectionAnchorId?: string | null }>();
  useLayoutEffect(() => {
    if (!stored) return;
    const snapshot = runtime.restore;
    const matches = snapshot?.scope === scope;
    if (snapshot && !matches) runtime.restore = undefined;
    if (runtime.revealId && (
      runtime.revealInteraction !== getExplorerInteraction() ||
      (viewportJob?.revealId === runtime.revealId && viewportJob.tabId === tabId &&
        viewportJob.revealInteraction === runtime.revealInteraction &&
        (viewportJob.scope !== scope || viewportJob.revision !== revision))
    )) runtime.revealId = undefined;
    if (runtime.revealId || matches || runtime.viewport) {
      setViewportJob({
        tabId, revision, scope,
        snapshot: matches ? snapshot : runtime.viewport,
        selectedId: matches ? snapshot.selectedId ?? undefined : undefined,
        revealId: runtime.revealId,
        revealInteraction: runtime.revealInteraction,
        revealSequence: selectionStore.getState().sequence,
        savedSelection: matches ? snapshot.selection : undefined,
        savedSelectionAnchorId: matches ? snapshot.selectionAnchorId : undefined,
      });
    } else setViewportJob(undefined);
  }, [tabId, revision, scope, stored?.id]);
  const job = viewportJob?.tabId === tabId && viewportJob.revision === revision && viewportJob.scope === scope
    ? viewportJob : undefined;
  const savedSelection = useVisitSelection(job?.savedSelection);
  const anchorId = job?.revealId ?? job?.snapshot?.anchorId;
  const selectedId = job?.selectedId;
  const indexFor = (target: string | undefined) => target ? items.findIndex((item) => item.id === target) : -1;
  const anchorInPage = indexFor(anchorId);
  const selectedInPage = indexFor(selectedId);
  const indexes = useQuery({
    queryKey: ["tab-asset-indexes", scope, anchorId, selectedId],
    queryFn: async () => await Promise.all([
      anchorId ? tabAssetIndex(request, anchorId) : null,
      selectedId && selectedId !== anchorId ? tabAssetIndex(request, selectedId) : null,
    ]),
    enabled: !!job && ((!!anchorId && anchorInPage < 0) || (!!selectedId && selectedInPage < 0)),
    staleTime: 0,
    gcTime: 0,
  });
  const cancelViewport = () => {
    runtime.revealId = undefined;
    runtime.restore = undefined;
    setViewportJob(undefined);
  };
  useEffect(() => {
    const revealIsCurrent = () => !job?.revealId || revealViewportMatches(
      { id: job.revealId, interaction: job.revealInteraction, sequence: job.revealSequence },
      { id: runtime.revealId, interaction: getExplorerInteraction(), sequence: selectionStore.getState().sequence },
    );
    if (!revealIsCurrent()) {
      cancelViewport();
      return;
    }
    if (!job || !stored || !viewportVisible || assets.isPlaceholderData || assets.isPending || !canvas.current?.element()?.clientHeight) return;
    if (assets.isError) { cancelViewport(); return; }
    if (job.savedSelection && !savedSelection) return;
    if (job.savedSelection && resolveExplorerVisitSelection(job.savedSelection) &&
        job.revealSequence !== selectionStore.getState().sequence) {
      cancelViewport();
      return;
    }
    const needsIndex = (!!anchorId && anchorInPage < 0) || (!!selectedId && selectedInPage < 0);
    if (needsIndex && indexes.isPending) return;
    const fallbackIndex = anchorInPage < 0
      ? Math.min(job.snapshot?.anchorIndex ?? -1, total - 1)
      : -1;
    const furthest = Math.max(fallbackIndex, ...(indexes.data ?? []).map((index) => index ?? -1));
    if (furthest >= items.length && assets.hasNextPage) {
      loadMore();
      return;
    }
    if (source && restoreFolders.isPending) return;
    const sequence = selectionStore.getState().sequence;
    const frame = requestAnimationFrame(() => {
      if (!isActiveTab() || pane.history.getState().revision !== revision ||
          sequence !== selectionStore.getState().sequence ||
          !revealIsCurrent()) return;
      const element = canvas.current?.element();
      if (!element?.clientHeight) return;
      const folders = element.querySelector<HTMLDetailsElement>(".subfolder-section");
      if (folders && job.snapshot?.folderExpanded !== undefined)
        folders.open = job.snapshot.folderExpanded;
      if (job.savedSelection && savedSelection === job.savedSelection &&
          resolveExplorerVisitSelection(job.savedSelection)) return;
      if (job.savedSelection && savedSelection && savedSelection !== job.savedSelection &&
          job.revealSequence === selectionStore.getState().sequence) {
        selectionStore.setState({
          selection: savedSelection,
          stable: savedSelection,
          anchorId: job.savedSelectionAnchorId ?? null,
        });
      }
      const target = anchorInPage >= 0 ? items[anchorInPage] : undefined;
      if (job.revealId && target) {
        selectionStore.getState().select(scope, request, target.id, anchorInPage, false, false);
        setSelected(target);
      } else if (selectedInPage >= 0) {
        setSelected(items[selectedInPage]);
        const state = selectionStore.getState();
        const index = indexFor(state.anchorId ?? undefined);
        if (index >= 0) selectionStore.setState({ anchor: index });
      }
      if (target)
        canvas.current?.scrollToItem(anchorInPage, job.revealId ? undefined : job.snapshot?.anchorOffset ?? 0);
      else element.scrollTop = job.snapshot?.scrollTop ?? 0;
      runtime.viewport = target
        ? { ...job.snapshot, anchorId: target.id, anchorIndex: anchorInPage, anchorOffset: job.snapshot?.anchorOffset ?? 0, scrollTop: element.scrollTop }
        : getViewport(element);
      cancelViewport();
      saveExplorerViewport();
    });
    return () => cancelAnimationFrame(frame);
  }, [job, viewportVisible, items, indexes.data, indexes.status, assets.isPending, assets.isError,
    assets.isPlaceholderData, assets.hasNextPage, loadMore, restoreFolders.isPending,
    selectionState.sequence, anchorInPage, selectedInPage, total, savedSelection]);
  const onViewportInput = () => {
    noteExplorerInteraction();
    if (job || runtime.revealId || runtime.restore) cancelViewport();
  };
  const onViewportScroll = (element: HTMLDivElement) => {
    if (!tabsEnabled || !isActiveTab() || !viewportVisible || job || restore || runtime.restore || runtime.revealId || assets.isPlaceholderData) return;
    runtime.viewport = getViewport(element);
    saveExplorerViewport();
  };
  const canRevealFile = (path: string) => (sources.data ?? []).some((root) =>
    isUnder(pathKey(path), pathKey(root.path)));
  function prepareRevealFile(inNewTab = false) {
    const locate = beginExplorerFileReveal(id, tabId);
    return (asset: Pick<Asset, "id">) => locate(asset.id, (target) => {
      const location = { ...home, source: target.folder, includeSubfolders: false };
      if (inNewTab && useSettings.getState().saved.general.explorerTabs) {
        useExplorerStore.getState().openTab(id, location, target.id ?? undefined);
      } else {
        setSearch("");
        runtime.revealId = target.id ?? undefined;
        runtime.revealInteraction = noteExplorerInteraction();
        runtime.restore = undefined;
        library.history.leave();
        update({ location, text: "", search: "", filterRows: [] });
      }
    });
  }
  function openTab(location?: LibraryLocation) {
    if (!tabsEnabled) return;
    const place = location?.source
      ? { ...location, includeSubfolders: showsSubfolders(location.source) }
      : location;
    return useExplorerStore.getState().openTab(id, place);
  }
  function cycleTab(direction: 1 | -1) {
    if (!tabsEnabled) return false;
    const state = useExplorerStore.getState();
    const slot = state.panes.find((entry) => entry.id === id);
    if (!slot || slot.tabs.length < 2) return false;
    const at = slot.tabs.findIndex((entry) => entry.tabId === slot.activeTabId);
    const next = (at + direction + slot.tabs.length) % slot.tabs.length;
    const restoreFocus = canvas.current?.element()?.contains(document.activeElement);
    state.activateTab(id, slot.tabs[next].tabId);
    if (restoreFocus) requestAnimationFrame(() => focusList({ preventScroll: true }));
    return true;
  }
  function closeActiveTab() {
    if (!tabsEnabled) return;
    const state = useExplorerStore.getState();
    const slot = state.panes.find((entry) => entry.id === id);
    if (!slot) return;
    const next = state.closeTabs(id, [slot.activeTabId]);
    if (next) requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-explorer-pane="' + next + '"] .canvas')
        ?.focus({ preventScroll: true }),
    );
    return next;
  }
  const historySelection = useVisitSelection(restore?.selection.selection);
  const restoreAttempt = useRef<{
    view: ExplorerVisit;
    sequence: number;
  } | null>(null);
  useEffect(() => {
    if (!restore) {
      restoreAttempt.current = null;
      return;
    }
    const state = selectionStore.getState();
    if (restoreAttempt.current?.view !== restore)
      restoreAttempt.current = { view: restore, sequence: state.sequence };
    if (restore.scope !== scope || assets.isError) {
      finishRestore(restore);
      return;
    }
    const attempt = restoreAttempt.current;
    if (!canApplyExplorerVisit(attempt, restore, state.sequence)) {
      finishRestore(restore);
      return;
    }
    if (!historySelection || assets.isPending || assets.isPlaceholderData || foldersPending) return;
    // A cache miss starts with only the first page. Rebuild the previous
    // extent before setting scrollTop so the browser cannot clamp it early.
    if (
      items.length < Math.min(restore.loadedCount, total) &&
      assets.hasNextPage
    ) {
      loadMore();
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (pane.history.getState().restore !== restore) return;
      if (historySelection === restore.selection.selection && resolveExplorerVisitSelection(historySelection)) return;
      const element = canvas.current?.element();
      const now = selectionStore.getState();
      if (!element || !canApplyExplorerVisit(attempt, pane.history.getState().restore, now.sequence)) {
        finishRestore(restore);
        return;
      }
      const byId = new Map(
        items.map((asset, index) => [asset.id, { asset, index }]),
      );
      const { anchorId } = restore.selection;
      const selection = historySelection;
      const stable =
        selection.kind === "ids"
          ? { ...selection, ids: selection.ids.filter((id) => byId.has(id)) }
          : selection;
      const anchor = anchorId === null ? undefined : byId.get(anchorId);
      selectionStore.setState({
        ...restore.selection,
        anchor: anchor?.index ?? null,
        anchorId: anchor?.asset.id ?? null,
        selection: stable,
        stable,
        sequence: now.sequence + 1,
      });
      setSelected(
        restore.selectedId
          ? (byId.get(restore.selectedId)?.asset ?? null)
          : null,
      );
      useFolderPick.setState(restore.folderPick);
      const restoreScroll = () => {
        const folders =
          element.querySelector<HTMLDetailsElement>(".subfolder-section");
        if (folders && restore.folderExpanded !== undefined)
          folders.open = restore.folderExpanded;
        element.scrollTop = restore.scrollTop;
      };
      restoreScroll();
      // A restored card can bring itself into view when its effect runs.
      if (restore.folderPick.path || restore.folderPick.collectionId)
        requestAnimationFrame(() => {
          if (
            pane.history.getState().revision === revision &&
            element.isConnected
          )
            restoreScroll();
        });
      finishRestore(restore);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    restore,
    historySelection,
    revision,
    scope,
    assets.isPending,
    assets.isPlaceholderData,
    assets.isError,
    assets.hasNextPage,
    foldersPending,
    items,
    total,
    loadMore,
    selectionStore,
  ]);
  const focused = focusedRecent?.scope === scope
    ? items.find((item) => item.id === focusedRecent.id) ?? selected
    : selected;
  const selectedIndex = items.findIndex((a) => a.id === focused?.id);
  function focusGrid(
    index: number,
    modifiers: { toggle: boolean; range: boolean; focusOnly: boolean },
  ) {
    if (index < 0 || index >= total) return;
    const asset = items[index];
    if (!asset) {
      // Beyond what has been loaded: keep loading until the target arrives.
      setGridTarget({ scope, tabId, index, ...modifiers });
      loadMore();
      return;
    }
    if (modifiers.focusOnly && !asset.id.startsWith("recent-")) {
      setFocusedRecent(undefined);
      setSelected(asset);
    } else selectAsset(asset, index, modifiers);
    canvas.current?.focusItem(index, asset.id);
  }
  useEffect(() => {
    if (!gridTarget) return;
    if (
      gridTarget.scope !== scope ||
      gridTarget.tabId !== tabId ||
      assets.isError ||
      gridTarget.index >= total
    ) {
      setGridTarget(null);
    } else if (items[gridTarget.index]) {
      focusGrid(gridTarget.index, gridTarget);
      setGridTarget(null);
    } else loadMore();
  }, [gridTarget, tabId, scope, items, total, assets.isError, assets.isFetching]);
  function selectAll() {
    if (!isActiveTab() || useSelectionStore.getState().pendingSnapshot) return;
    cancelViewport();
    void useSelectionStore.getState().all(scope, request, tabsEnabled ? freezeTabSelection : undefined)
      .catch((error) => setError(String(error)));
  }
  function gridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (dragActive.current) return;
    if (e.nativeEvent.isComposing) return;
    const toggle = e.ctrlKey || e.metaKey;
    if (matchesShortcut("selectAll", e)) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) selectAll();
      return;
    }
    if (e.key === "Escape") {
      cancelViewport();
      useSelectionStore.getState().clear();
      return;
    }
    if (toggle && !e.shiftKey && e.code === "Space" && selected && focused?.id === selected.id) {
      e.preventDefault();
      e.stopPropagation();
      selectAsset(selected, selectedIndex, { toggle: true });
      return;
    }
    // Alt+←→ go back and forward (handled for the whole window).
    if (e.altKey) return;
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
    };
    let target: number;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const delta = e.key === "ArrowUp" ? -1 : 1;
      target =
        selectedIndex < 0
          ? 0
          : (canvas.current?.verticalNeighbor(selectedIndex, delta) ??
            selectedIndex + delta);
    } else if (e.key in steps)
      target = selectedIndex < 0 ? 0 : selectedIndex + steps[e.key];
    else if (e.key === "Home") target = 0;
    else if (e.key === "End") target = toggle ? total - 1 : items.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    // Moving by keyboard: Space should open what the keys reached, not the
    // tile the resting mouse happens to be over.
    cancelViewport();
    pointerAims.current = false;
    focusGrid(target, {
      toggle,
      range: e.shiftKey,
      focusOnly: toggle && !e.shiftKey,
    });
  }
  // Picking a file drops the picked subfolder card, as in Explorer.
  useEffect(() => {
    if (selected) useFolderPick.setState({ path: null, collectionId: null });
  }, [selected]);

  return {
    id,
    tabId,
    tabs: stored?.tabs ?? [],
    tabsEnabled,
    openTab,
    cycleTab,
    closeActiveTab,
    prepareRevealFile,
    revealFile: (asset: Pick<Asset, "id">, inNewTab = false) => prepareRevealFile(inNewTab)(asset),
    canRevealFile,
    onViewportScroll,
    setViewportVisible,
    onViewportInput,
    onVisibleAssets: frozenKey ? (ids: string[]) => setVisible({ tabId, ids }) : undefined,
    root,
    canvas,
    focusList,
    library,
    openFolder,
    goUp,
    inTrash,
    tagManager,
    tagManagerView: runtime.tagManagerView,
    text,
    search,
    setText,
    setSearch,
    activeFilterRows,
    advanced,
    filterRows,
    setFilterRows,
    filterBarOpen,
    setFilterBarOpen,
    scope,
    canvasResetKey: `${tabId}:${revision}:${scope}`,
    request,
    preferences,
    random,
    imports,
    sort,
    descending,
    reshuffle,
    sources,
    assets,
    items,
    total,
    recursiveSearchTotal:
      terms.length > 0 &&
      source &&
      !includeSubfolders &&
      !assets.isPlaceholderData
        ? recursiveCount.data
        : undefined,
    searchSubfolders,
    loadMore,
    selected,
    focused,
    setSelected,
    selectedIndex,
    selectionState,
    selectionStore,
    selection,
    hasSelection,
    pendingSelection,
    selectionSummary,
    selectedAt,
    selectAsset,
    selectAll,
    gridKeyDown,
    pointerAims,
    hoveredTile,
    useFolderPick,
  };
}

export type ExplorerPaneModel = ReturnType<typeof useExplorerPane>;
