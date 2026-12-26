import { queryKeys } from "../queryKeys";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { resolveSourceSelection, type SourceAnchor } from "./sourceSelection";
import { matchesShortcut } from "../actions";
import { isSelected } from "./selectionState";
import { rowProblem, toFilter } from "../smart/rules";
import { searchTerms, searchTextFilter } from "./searchTerms";
import { useLibraryLocation, viewFilters } from "../app/useLibraryLocation";
import { notifyError as setError } from "../app/useNotifications";
import {
  newSeed,
  inactivePanes,
  setExplorerDisplay,
  useExplorerStore,
  type ExplorerPaneState,
  type ExplorerPaneId,
} from "./explorerStore";
import type { AssetCanvasHandle } from "../grid/AssetCanvas";
import type { Asset } from "../generated/Asset";
import type { Filter } from "../generated/Filter";
import type { SearchRequest } from "../generated/SearchRequest";
import type { Selection } from "../generated/Selection";
import type { ExplorerVisit } from "./useLocationHistory";

const emptyIds: Selection = { kind: "ids", ids: [] };

/** Query, navigation and keyboard state for one explorer. */
export function useExplorerPane(
  id: ExplorerPaneId,
  dragActive: React.RefObject<boolean>,
) {
  const stored = useExplorerStore((state) =>
    state.panes.find((pane) => pane.id === id),
  );
  const pane = stored ?? inactivePanes[id];
  const {
    location,
    restored,
    display,
    text,
    search,
    selected,
    filterRows,
    filterBarOpen,
    seed,
  } = pane;
  const currentPane = () =>
    useExplorerStore
      .getState()
      .panes.find(
        (entry) => entry.id === id && entry.selection === pane.selection,
      );
  const update = (patch: Partial<ExplorerPaneState>) => {
    if (currentPane()) useExplorerStore.getState().updatePane(id, patch);
  };
  const setText = (text: string) => update({ text });
  const setFilterRows = (filterRows: ExplorerPaneState["filterRows"]) =>
    update({ filterRows });
  const setFilterBarOpen = (filterBarOpen: boolean) =>
    update({ filterBarOpen });
  const setSearch = (search: string) => update({ search });
  const root = useRef<HTMLElement>(null);
  const sourceAnchor = useRef<{
    pane: ExplorerPaneState["selection"];
    source: SourceAnchor | null;
  } | null>(null);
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
  const setDisplay = (patch: Partial<ExplorerPaneState["display"]>) =>
    setExplorerDisplay(id, patch);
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
  const reshuffle = () => update({ seed: newSeed() });
  const [focusedRecent, setFocusedRecent] = useState<{ scope: string; id: string }>();
  const [gridTarget, setGridTarget] = useState<{
    scope: string;
    index: number;
    toggle: boolean;
    range: boolean;
    focusOnly: boolean;
  } | null>(null);
  const canvas = useRef<AssetCanvasHandle>(null);
  useEffect(() => {
    const t = setTimeout(() => setSearch(text), 180);
    return () => clearTimeout(t);
  }, [text, pane.selection]);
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
  const selection =
    selectionState.scope === scope ? selectionState.selection : emptyIds;
  const pendingSelection =
    selectionState.scope === scope && selectionState.pending;
  const hasSelection = selection.kind === "query" || selection.ids.length > 0;
  const selectedSet = useMemo(
    () => (selection.kind === "ids" ? new Set(selection.ids) : null),
    [selection],
  );
  const selectedAt = (id: string, index: number) =>
    !id.startsWith("recent-") && (selectedSet ? selectedSet.has(id) : isSelected(selection, id, index));
  useEffect(() => {
    const current = useSelectionStore.getState();
    if (current.scope === scope) current.clear();
    else current.setScope(scope);
    setSelected(null);
  }, [scope, revision, pane.selection]);
  useEffect(() => {
    useFolderPick.setState({ path: null, collectionId: null, editing: null });
  }, [revision, useFolderPick]);
  // Whether the mouse, rather than the keyboard, points at a tile now.
  const pointerAims = useRef(true);
  useEffect(() => {
    if (!stored) return;
    pointerAims.current = true;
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
          invoke("freeze_range", args),
        )
        .catch((e) => setError(String(e)));
    else
      useSelectionStore
        .getState()
        .select(scope, request, a.id, index, !!modifiers.toggle, false);
  }
  // The list grows as the user scrolls; each page is the next 256 matches.
  const assets = useInfiniteQuery({
    enabled: !!stored,
    queryKey: queryKeys.assets(filter, sort, descending, seed),
    queryFn: ({ pageParam }) =>
      invoke("search_assets", {
        request: { filter, offset: pageParam.offset, sort, descending, seed },
        knownTotal: pageParam.total,
      }),
    initialPageParam: { offset: 0, total: null } as {
      offset: number;
      total: number | null;
    },
    placeholderData: keepPreviousData,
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
          pickAfterUp.current = up.child;
          openFolder(up.path);
        }
      }
    : undefined;
  const pickAfterUp = useRef<string | null>(null);
  useEffect(() => {
    const child = pickAfterUp.current;
    pickAfterUp.current = null;
    if (child && source) useFolderPick.setState({ path: child });
  }, [source]);
  // The app reopens where it was last time. Once, at start: a folder that is
  // gone falls back to its registered root (or home), a deleted collection
  // to home, and a renamed one is refreshed.
  useEffect(() => {
    if (!restored || !sources.data || !collections.data) return;
    update({ restored: null });
    const place = restored;
    if (place !== library.location) return;
    if (place.collection) {
      const fresh = collections.data.find((c) => c.id === place.collection?.id);
      if (!fresh) library.goHome();
      else if (JSON.stringify(fresh) !== JSON.stringify(place.collection))
        library.replace({ ...place, collection: fresh });
      return;
    }
    if (!place.source) return;
    const path = place.source;
    const root = sources.data.find((s) => isUnder(path, s.path));
    if (!root) {
      library.goHome();
      return;
    }
    if (root.path === path) return;
    invoke("list_folders", { path }).catch(() => {
      const current = currentPane();
      if (current?.location === place)
        library.openFolder(root.path, showsSubfolders(root.path));
    });
  }, [restored, library.location, sources.data, collections.data]);
  useEffect(() => {
    const next = resolveSourceSelection(
      source,
      sourceAnchor.current?.pane === pane.selection
        ? sourceAnchor.current.source
        : null,
      sources.data ?? [],
    );
    sourceAnchor.current = { pane: pane.selection, source: next.anchor };
    if (next.path !== source) library.replaceSource(next.path);
  }, [source, sources.data, pane.selection]);
  const items = useMemo(
    () => assets.data?.pages.flatMap((page) => page.items) ?? [],
    [assets.data],
  );
  const total = assets.data?.pages[0]?.total ?? 0;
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
    enabled: !!source && !!restore,
  });
  const foldersPending = !!source && restoreFolders.isPending;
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
    if (restoreAttempt.current.sequence !== state.sequence) {
      finishRestore(restore);
      return;
    }
    if (assets.isPending || assets.isPlaceholderData || foldersPending) return;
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
      const element = canvas.current?.element();
      const now = selectionStore.getState();
      if (!element || now.sequence !== state.sequence) {
        finishRestore(restore);
        return;
      }
      const byId = new Map(
        items.map((asset, index) => [asset.id, { asset, index }]),
      );
      const { selection, anchorId } = restore.selection;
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
  useEffect(() => {
    if (!selected) return;
    const fresh = items.find((a) => a.id === selected.id);
    if (fresh && JSON.stringify(fresh) !== JSON.stringify(selected))
      setSelected(fresh);
  }, [items, selected]);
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
      setGridTarget({ scope, index, ...modifiers });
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
      assets.isError ||
      gridTarget.index >= total
    ) {
      setGridTarget(null);
    } else if (items[gridTarget.index]) {
      focusGrid(gridTarget.index, gridTarget);
      setGridTarget(null);
    } else loadMore();
  }, [gridTarget, scope, items, total, assets.isError, assets.isFetching]);
  function gridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (dragActive.current) return;
    if (e.nativeEvent.isComposing) return;
    const toggle = e.ctrlKey || e.metaKey;
    if (matchesShortcut("selectAll", e)) {
      e.preventDefault();
      e.stopPropagation();
      useSelectionStore.getState().all(scope, request);
      return;
    }
    if (e.key === "Escape") {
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
    root,
    canvas,
    focusList,
    library,
    openFolder,
    goUp,
    inTrash,
    tagManager,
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
    canvasResetKey: `${revision}:${scope}`,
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
    selectedAt,
    selectAsset,
    gridKeyDown,
    pointerAims,
    hoveredTile,
    useFolderPick,
  };
}

export type ExplorerPaneModel = ReturnType<typeof useExplorerPane>;
