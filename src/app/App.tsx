import {
  lazy,
  Suspense,
  useState,
  useRef,
  useEffect,
  useMemo,
  useCallback,
} from "react";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  DragDropProvider,
  DragOverlay,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/react";
import { invoke } from "../ipc";
import { AssetCanvas, type AssetCanvasHandle } from "../grid/AssetCanvas";
import { AssetTile } from "../grid/AssetTile";
import {
  ContextActions,
  type ContextTarget,
  type FileAction,
  type FolderControls,
} from "../ContextActions";
import { AudioPlayer } from "../AudioPlayer";
import { DuplicateResults } from "../DuplicateResults";
import { Subfolders } from "../Subfolders";
import { showsSubfolders, useFolderSubfolders } from "../folderSubfolders";
import { FilterBar } from "../filters/FilterBar";
import { isCommandPaletteShortcut } from "../CommandPalette";
import { pluginCenterAction, settingsAction } from "../sidebar/AppMenu";
import { sidebarRows } from "../sidebar/rows";
import { clipboardCaptureLabel } from "../ClipboardCapture";
import { screenshotCaptureLabel } from "../ScreenshotCapture";
import { newRow, rowProblem, toFilter, type Row } from "../smart/rules";
import { Preview } from "../Preview";
import {
  useSelectionStore,
  usePreferences,
  usePreferenceStatus,
} from "../store";
import { isSelected } from "../selectionState";
import { LinkReviews } from "../LinkReviews";
import { ColumnResizer } from "../ColumnResizer";
import { organizerSensors, type DropTarget } from "../Dragging";
import { resolveSourceSelection, type SourceAnchor } from "../sourceSelection";
import { recordRender } from "../measurement";
import { Sidebar } from "../sidebar/Sidebar";
import { Toolbar } from "../toolbar/Toolbar";
import { Inspector } from "../inspector/Inspector";
import { SmartFolderDialog } from "../smart/SmartFolderDialog";
import { ConfirmDialog, type ConfirmRequest } from "./ConfirmDialog";
import { Toast, type ToastMessage } from "./Toast";
import { ContextMenu } from "../ContextMenu";
import { TagManager } from "../tags/TagManager";
import { useSmartFolderDialog } from "../smart/dialogStore";
import { supportedExtensions } from "./supportedExtensions";
import { readerKind } from "./readers";
import {
  pluginExtensions,
  pluginViewer,
  LOCATION_SENT,
  SELECTION_SENT,
  sendingSelection,
  useEnabledPlugins,
  watchLibraryForPlugins,
} from "../plugins/plugins";
import { PluginCenter } from "../plugins/PluginCenter";
import { SettingsDialog } from "../settings/SettingsDialog";
import { loadSettings, useSettings } from "../settings/settingsStore";
import { PluginToolbar } from "../plugins/PluginPanel";
import { PluginFrame } from "../plugins/PluginFrame";
import { useDismissMenus } from "./useDismissMenus";
import {
  locationTitle,
  useLibraryLocation,
  viewFilters,
} from "./useLibraryLocation";
import type { Asset } from "../generated/Asset";
import type { Filter } from "../generated/Filter";
import type { OperationPlan } from "../generated/OperationPlan";
import type { Selection } from "../generated/Selection";
import type { SearchRequest } from "../generated/SearchRequest";
import { RenameHost } from "../rename/RenameHost";
import {
  isUnder,
  movedPath,
  renameAsset,
  renameFolder,
  useFolderPick,
} from "../rename/renameStore";

type DragManager = { actions: { stop(args?: { canceled?: boolean }): void } };
const FontReader = lazy(() => import("../FontReader"));
const PdfReader = lazy(() => import("../PdfReader"));
const DocumentReader = lazy(() => import("../documents/DocumentReader"));
const SheetView = lazy(() => import("../sheets/SheetView"));
const emptyIds: Selection = { kind: "ids", ids: [] };

export function App() {
  useDismissMenus();
  recordRender("app");
  // 環境設定: read once, and Ctrl+, opens it from anywhere (as in Eagle).
  useEffect(() => {
    loadSettings();
    const open = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === ",") {
        e.preventDefault();
        useSettings.getState().show();
      }
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, []);
  const preferenceError = usePreferenceStatus((state) => state.error);
  const qc = useQueryClient();
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    listen<number | null>("collector-updated", (event) => {
      for (const key of [
        "assets",
        "collector",
        "collectorSources",
        "folders",
        "tags",
      ])
        void qc.invalidateQueries({ queryKey: [key] });
      // 環境設定 → 通知 → ブラウザ拡張で追加したときに通知する.
      if (event.payload && useSettings.getState().saved.notifications.collector)
        setToast({
          id: Date.now(),
          text: `ブラウザーから ${event.payload} 件追加しました`,
        });
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch((error) => setError(String(error)));
    return () => {
      disposed = true;
      stop?.();
    };
  }, [qc]);
  const smartFolder = useSmartFolderDialog();
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [context, setContext] = useState<ContextTarget | null>(null);
  const [contextFileAction, setContextFileAction] = useState<FileAction | null>(
    null,
  );
  const closeContext = useCallback(() => setContext(null), []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const clipboardCapture = useRef<(() => void) | null>(null);
  const screenshotCapture = useRef<(() => void) | null>(null);
  const sourceAnchor = useRef<SourceAnchor | null>(null);
  // Filter-bar conditions. Incomplete ones (still being edited) do not filter.
  const [filterBarOpen, setFilterBarOpen] = useState(false);
  const [filterRows, setFilterRows] = useState<Row[]>([]);
  const activeFilterRows = useMemo(
    () => filterRows.filter((row) => !rowProblem(row)),
    [filterRows],
  );
  const advanced = useMemo(
    () => toFilter({ type: "group", match: "all", items: activeFilterRows }),
    [activeFilterRows],
  );
  const preferences = usePreferences();
  const { size } = preferences;
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const setSize = (size: number) => preferences.set({ size });
  const selectionState = useSelectionStore();
  const [duplicates, setDuplicates] = useState<string | null>(null);
  // A changed location or query restarts the list from its first page by key.
  const resetPage = useCallback(() => {}, []);
  const library = useLibraryLocation(resetPage);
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
  const reshuffle = () => setSeed(Math.floor(Math.random() * 2 ** 31));
  function showView(view: typeof libraryView) {
    setPreviewOpen(false);
    library.showView(view);
  }
  const [selected, setSelected] = useState<Asset | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [playingAudio, setPlayingAudio] = useState<{
    asset: Asset;
    serial: number;
  } | null>(null);
  const audioQueue = useRef<Asset[]>([]);
  const audioSerial = useRef(0);
  const plugins = useEnabledPlugins();
  // A format added by a plugin may come with its own viewer page.
  const viewer = previewOpen ? pluginViewer(plugins, selected) : null;
  const inlinePreview =
    previewOpen && (readerKind(selected) || viewer) ? selected : null;
  /**
   * `recursive` given (checkbox, context menu) changes the folder's saved
   * setting; otherwise the folder opens the way it was last shown.
   */
  function openFolder(path: string, recursive?: boolean) {
    setPreviewOpen(false);
    if (recursive !== undefined)
      useFolderSubfolders.getState().set(path, recursive);
    library.openFolder(path, recursive ?? showsSubfolders(path));
  }
  /** Index the preview is waiting for while the next page loads. */
  const [previewEdge, setPreviewEdge] = useState<number | null>(null);
  const [gridTarget, setGridTarget] = useState<{
    index: number;
    toggle: boolean;
    range: boolean;
    focusOnly: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dropMessage, setDropMessage] = useState("");
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const dismissToast = useCallback(() => setToast(null), []);
  const notify = (text: string, action?: ToastMessage["action"]) =>
    setToast({ id: Date.now(), text, action });
  const [trashMenu, setTrashMenu] = useState<{ x: number; y: number } | null>(
    null,
  );
  const openPalette = useCallback(() => {
    setContext(null);
    setTrashMenu(null);
    setPaletteOpen(true);
  }, []);
  // Opening a file in the preview or a reader counts as using it (最近使用).
  useEffect(() => {
    if (previewOpen && selected)
      invoke("mark_used", { id: selected.id }).catch(() => {});
  }, [previewOpen, selected?.id]);
  // Status messages ("3 件をゴミ箱に移動しました") clear themselves.
  useEffect(() => {
    if (!dropMessage) return;
    const timer = setTimeout(() => setDropMessage(""), 5000);
    return () => clearTimeout(timer);
  }, [dropMessage]);
  const [dropPlan, setDropPlan] = useState<OperationPlan | null>(null);
  const dragActive = useRef(false);
  const dragSelection = useRef<Selection | null>(null);
  // Leaving the window during a tile drag hands the files to the OS, so they
  // can be dropped into Explorer or another app.
  const stopOutbound = useRef<(() => void) | null>(null);
  const outbound = useRef(false);
  const [dragName, setDragName] = useState("");
  useEffect(() => {
    const ended = listen("file-drag-end", () => {
      outbound.current = false;
    });
    return () => void ended.then((stop) => stop());
  }, []);
  const canvas = useRef<AssetCanvasHandle>(null);
  useEffect(() => {
    const t = setTimeout(() => setSearch(text), 180);
    return () => clearTimeout(t);
  }, [text]);
  const filter: Filter = {
    kind: "all",
    rules: [
      { kind: "text", value: search },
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
  const summary = useQuery({
    queryKey: ["selectionSummary", selection],
    queryFn: () => invoke("selection_summary", { selection }),
    enabled: hasSelection && !pendingSelection,
  });
  const hasPluginPages = plugins.some(
    (p) => p.manifest.window || p.manifest.service || p.manifest.inspector,
  );
  useEffect(() => {
    if (!hasPluginPages || pendingSelection) return;
    let sent!: () => void;
    sendingSelection(new Promise<void>((resolve) => (sent = resolve)));
    const timer = setTimeout(
      () =>
        invoke("set_plugin_selection", { selection })
          .catch(() => {})
          .finally(() => {
            sent();
            window.dispatchEvent(new Event(SELECTION_SENT));
          }),
      150,
    );
    return () => {
      clearTimeout(timer);
      sent();
    };
  }, [selection, pendingSelection, hasPluginPages]);
  useEffect(
    () => (hasPluginPages ? watchLibraryForPlugins(qc) : undefined),
    [hasPluginPages, qc],
  );
  // Plugins hear where the user is browsing (context().location).
  const pluginLocation = JSON.stringify({
    title: locationTitle(library.location),
    view: libraryView,
    folder: source,
    includeSubfolders,
    collection: collection && { id: collection.id, name: collection.name },
    tag,
  });
  useEffect(() => {
    if (!hasPluginPages) return;
    invoke("set_plugin_location", { location: JSON.parse(pluginLocation) })
      .then(() => window.dispatchEvent(new Event(LOCATION_SENT)))
      .catch(() => {});
  }, [pluginLocation, hasPluginPages]);
  useEffect(() => {
    const stops = [
      listen<{ plugin: string; text: string }>("plugin-notify", (e) =>
        notify(`${e.payload.plugin}: ${e.payload.text}`),
      ),
      listen<{ id: string }>("plugin-open", (e) =>
        invoke("get_asset", { id: e.payload.id }).then(previewAsset, (error) =>
          setError(String(error)),
        ),
      ),
      listen<{ ids: string[] }>("plugin-select", (e) =>
        useSelectionStore.setState((state) => ({
          selection: { kind: "ids", ids: e.payload.ids },
          anchorId: e.payload.ids[0] ?? null,
          pending: false,
          sequence: state.sequence + 1,
        })),
      ),
      listen("plugin-changed", () => qc.invalidateQueries()),
      // Escape inside a viewer goes to the plugin, which hands it back.
      listen("plugin-close-viewer", () => setPreviewOpen(false)),
    ];
    return () => stops.forEach((stop) => stop.then((f) => f()));
  }, []);
  const selectedCount =
    hasSelection && !pendingSelection ? (summary.data?.count ?? 0) : 0;
  const single = useQuery({
    queryKey: ["singleAsset", summary.data?.first_id],
    queryFn: () => {
      const id = summary.data?.first_id;
      if (!id) throw new Error("選択された項目がありません");
      return invoke("get_asset", { id });
    },
    enabled:
      !!summary.data?.first_id &&
      ((selectedCount === 1 && summary.data.first_id !== selected?.id) ||
        (paletteOpen && selectedCount > 1 && !selected)),
  });
  const singleAsset =
    selectedCount === 1
      ? selected?.id === summary.data?.first_id
        ? selected
        : (single.data ?? null)
      : null;
  const paletteAsset =
    selectedCount === 1 ? singleAsset : (selected ?? single.data ?? null);
  const selectedSet = useMemo(
    () => (selection.kind === "ids" ? new Set(selection.ids) : null),
    [selection],
  );
  const selectedAt = (id: string, index: number) =>
    selectedSet ? selectedSet.has(id) : isSelected(selection, id, index);
  useEffect(() => {
    setContext(null);
    useSelectionStore.getState().setScope(scope);
    setSelected(null);
    setPreviewOpen(false);
  }, [scope]);
  // Whether the mouse, rather than the keyboard, points at a tile now.
  const pointerAims = useRef(true);
  useEffect(() => {
    const moved = () => {
      pointerAims.current = true;
    };
    window.addEventListener("pointermove", moved, { passive: true });
    // Start with the keyboard on the file list once it has appeared.
    let tries = 0;
    const timer = setInterval(() => {
      const list = document.querySelector<HTMLElement>(".canvas");
      if (list && document.activeElement === document.body)
        list.focus({ preventScroll: true });
      if (list || ++tries > 50) clearInterval(timer);
    }, 100);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointermove", moved);
    };
  }, []);
  /** The tile under the mouse, if any. */
  function hoveredTile() {
    const element = [
      ...document.querySelectorAll<HTMLElement>(".tile:hover"),
    ].at(-1);
    const id = element?.dataset.assetId;
    const index = id ? items.findIndex((item) => item.id === id) : -1;
    return index < 0 ? null : { asset: items[index], index };
  }
  function selectAsset(
    a: Asset,
    index: number,
    modifiers: { toggle?: boolean; range?: boolean } = {},
  ) {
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
  function menuPoint(event: React.MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: event.clientX || rect.left + 20,
      y: event.clientY || rect.top + 20,
    };
  }
  function fileContext(event: React.MouseEvent, asset: Asset, index: number) {
    if (pendingSelection) return;
    const point = menuPoint(event);
    const keep = selectedAt(asset.id, index);
    if (!keep) selectAsset(asset, index);
    setContext({
      kind: "file",
      asset,
      selection: keep ? selection : { kind: "ids", ids: [asset.id] },
      count: keep
        ? selection.kind === "ids"
          ? selection.ids.length
          : selectedCount
        : 1,
      ...point,
    });
  }
  function folderContext(
    event: React.MouseEvent,
    path: string,
    controls?: FolderControls,
  ) {
    setContext({ kind: "folder", path, controls, ...menuPoint(event) });
  }
  function previewAsset(asset: Asset) {
    setSelected(asset);
    setPreviewOpen(true);
  }
  function retryThumbnail(id: string) {
    invoke("prioritize_assets", { ids: [id] })
      .then(() => qc.invalidateQueries({ queryKey: ["assets"] }))
      .catch((error) => setError(String(error)));
  }
  // The list grows as the user scrolls; each page is the next 256 matches.
  const assets = useInfiniteQuery({
    queryKey: ["assets", filter, sort, descending, seed],
    queryFn: ({ pageParam }) =>
      invoke("search_assets", {
        request: { filter, offset: pageParam, sort, descending, seed },
      }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce(
        (count, page) => count + page.items.length,
        0,
      );
      return last.items.length && loaded < last.total ? loaded : undefined;
    },
  });
  const sources = useQuery({
    queryKey: ["sources"],
    queryFn: () => invoke("sources"),
  });
  const collections = useQuery({
    queryKey: ["collections"],
    queryFn: () => invoke("collections"),
  });
  // The app reopens where it was last time. Once, at start: a folder that is
  // gone falls back to its registered root (or home), a deleted collection
  // to home, and a renamed one is refreshed.
  const restoreChecked = useRef(false);
  useEffect(() => {
    if (
      restoreChecked.current ||
      library.restored === undefined ||
      !sources.data ||
      !collections.data
    )
      return;
    restoreChecked.current = true;
    if (!library.restored) return;
    const place = library.location;
    if (place.collection) {
      const fresh = collections.data.find((c) => c.id === place.collection?.id);
      if (!fresh) library.goHome();
      else if (JSON.stringify(fresh) !== JSON.stringify(place.collection))
        library.replace({ ...place, collection: fresh });
      return;
    }
    if (!place.source) return;
    const path = place.source;
    const root = sources.data.find(
      (s) =>
        path === s.path || path.startsWith(s.path.replace(/[\\/]$/, "") + "\\"),
    );
    if (!root) {
      library.goHome();
      return;
    }
    if (root.path === path) return;
    invoke("list_folders", { path }).catch(() =>
      library.openFolder(root.path, showsSubfolders(root.path)),
    );
  }, [library.restored, sources.data, collections.data]);
  useEffect(() => {
    const next = resolveSourceSelection(
      source,
      sourceAnchor.current,
      sources.data ?? [],
    );
    sourceAnchor.current = next.anchor;
    if (next.path !== source) library.replaceSource(next.path);
  }, [source, sources.data]);
  async function register(paths: string[]) {
    setBusy(true);
    setError("");
    try {
      await invoke("register_sources", { paths });
      await qc.invalidateQueries();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let disposed = false;
    getCurrentWebview()
      .onDragDropEvent((e) => {
        // Our own files dragged out and dropped back here are not new sources.
        if (e.payload.type === "drop" && !outbound.current)
          void register(e.payload.paths);
      })
      .then((u) => {
        if (disposed) u();
        else cleanup = u;
      })
      .catch((e) => setError(String(e)));
    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);
  const items = useMemo(
    () => assets.data?.pages.flatMap((page) => page.items) ?? [],
    [assets.data],
  );
  const total = assets.data?.pages[0]?.total ?? 0;
  const loadMore = useCallback(() => {
    if (assets.hasNextPage && !assets.isFetching) void assets.fetchNextPage();
  }, [assets.hasNextPage, assets.isFetching, assets.fetchNextPage]);
  useEffect(() => {
    if (!selected) return;
    const fresh = items.find((a) => a.id === selected.id);
    if (fresh && JSON.stringify(fresh) !== JSON.stringify(selected))
      setSelected(fresh);
  }, [items, selected]);
  useEffect(() => {
    if (previewOpen && selected?.kind === "audio") {
      audioQueue.current = items.filter((item) => item.kind === "audio");
      if (!audioQueue.current.some((item) => item.id === selected.id))
        audioQueue.current = [selected];
      setPlayingAudio({ asset: selected, serial: ++audioSerial.current });
      setPreviewOpen(false);
    }
  }, [previewOpen, selected]);
  useEffect(() => {
    if (!playingAudio) return;
    const fresh = items.find((item) => item.id === playingAudio.asset.id);
    if (fresh && JSON.stringify(fresh) !== JSON.stringify(playingAudio.asset))
      setPlayingAudio({ ...playingAudio, asset: fresh });
  }, [items, playingAudio]);
  function navigateAudio(delta: number) {
    if (!playingAudio) return;
    const index = audioQueue.current.findIndex(
      (item) => item.id === playingAudio.asset.id,
    );
    const next = audioQueue.current[index + delta];
    if (next) setPlayingAudio({ asset: next, serial: ++audioSerial.current });
  }
  const audioIndex = playingAudio
    ? audioQueue.current.findIndex((item) => item.id === playingAudio.asset.id)
    : -1;
  const selectedIndex = items.findIndex((a) => a.id === selected?.id);
  function focusGrid(
    index: number,
    modifiers: { toggle: boolean; range: boolean; focusOnly: boolean },
  ) {
    if (index < 0 || index >= total) return;
    const asset = items[index];
    if (!asset) {
      // Beyond what has been loaded: keep loading until the target arrives.
      setGridTarget({ index, ...modifiers });
      loadMore();
      return;
    }
    if (modifiers.focusOnly) setSelected(asset);
    else selectAsset(asset, index, modifiers);
    canvas.current?.focusItem(index, asset.id);
  }
  useEffect(() => {
    if (!gridTarget) return;
    if (assets.isError || gridTarget.index >= total) {
      setGridTarget(null);
    } else if (items[gridTarget.index]) {
      focusGrid(gridTarget.index, gridTarget);
      setGridTarget(null);
    } else loadMore();
  }, [gridTarget, items, total, assets.isError, assets.isFetching]);
  function gridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (dragActive.current) return;
    if (e.nativeEvent.isComposing) return;
    const toggle = e.ctrlKey || e.metaKey;
    if (toggle && e.key.toLowerCase() === "a") {
      e.preventDefault();
      e.stopPropagation();
      useSelectionStore.getState().all(scope, request);
      return;
    }
    if (e.key === "Escape") {
      useSelectionStore.getState().clear();
      return;
    }
    if (toggle && !e.shiftKey && e.code === "Space" && selected) {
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
  function navigatePreview(delta: number) {
    const next = selectedIndex + delta;
    if (next >= 0 && next < items.length) {
      if (selectedCount <= 1) selectAsset(items[next], next);
      else setSelected(items[next]);
    } else if (next >= items.length && next < total) {
      // The next file is on a page that has not been loaded yet.
      setPreviewEdge(next);
      loadMore();
    }
  }
  useEffect(() => {
    if (previewEdge === null) return;
    if (assets.isError) {
      setPreviewEdge(null);
      setPreviewOpen(false);
      return;
    }
    const asset = items[previewEdge];
    if (asset) {
      if (selectedCount <= 1) selectAsset(asset, previewEdge);
      else setSelected(asset);
      setPreviewEdge(null);
    } else if (!assets.hasNextPage && !assets.isFetching) setPreviewEdge(null);
  }, [
    previewEdge,
    items,
    assets.isError,
    assets.hasNextPage,
    assets.isFetching,
  ]);
  // Alt+←→ and the mouse's back and forward buttons move through the places
  // visited, as in Explorer. The webview would otherwise take them for its
  // own page history.
  const historyGo = useRef(library.history.go);
  historyGo.current = library.history.go;
  const historyBlocked = previewOpen && (!!readerKind(selected) || !!viewer);
  useEffect(() => {
    const blocked = () =>
      historyBlocked || !!document.querySelector('[role="dialog"]');
    function keys(e: KeyboardEvent) {
      if (
        !e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        (e.key !== "ArrowLeft" && e.key !== "ArrowRight")
      )
        return;
      e.preventDefault();
      const element = e.target as HTMLElement;
      if (
        e.isComposing ||
        blocked() ||
        element.closest("input,textarea,select,[contenteditable=true]")
      )
        return;
      historyGo.current(e.key === "ArrowLeft" ? -1 : 1);
    }
    function buttons(e: MouseEvent) {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (e.type === "mouseup" && !blocked())
        historyGo.current(e.button === 3 ? -1 : 1);
    }
    window.addEventListener("keydown", keys);
    window.addEventListener("mousedown", buttons);
    window.addEventListener("mouseup", buttons);
    return () => {
      window.removeEventListener("keydown", keys);
      window.removeEventListener("mousedown", buttons);
      window.removeEventListener("mouseup", buttons);
    };
  }, [historyBlocked]);
  // A plugin's viewer closes with Escape like the app's own readers (while
  // the main window has the keys; inside the viewer they are the plugin's).
  const viewerOpen = !!viewer;
  useEffect(() => {
    if (!viewerOpen) return;
    function close(e: KeyboardEvent) {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector('[role="dialog"]')
      )
        setPreviewOpen(false);
    }
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [viewerOpen]);
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (
        (previewOpen && (readerKind(selected) || viewerOpen)) ||
        e.isComposing ||
        dragActive.current ||
        e.defaultPrevented ||
        document.querySelector('[role="dialog"]')
      )
        return;
      if (isCommandPaletteShortcut(e)) {
        e.preventDefault();
        openPalette();
        return;
      }
      const element = e.target as HTMLElement;
      if (element.closest("input,textarea,select,[contenteditable=true]"))
        return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        useSelectionStore.getState().all(scope, request);
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      if (element.closest("button:not(.tile)")) return;
      if (random && e.key.toLowerCase() === "r" && !e.altKey) {
        e.preventDefault();
        reshuffle();
        return;
      }
      // F2: rename, as in Explorer (the picked subfolder card, else the file).
      if (e.key === "F2") {
        const folder = useFolderPick.getState().path;
        if (folder) renameFolder(folder);
        else if (selected && selectedCount <= 1) renameAsset(selected);
        else return;
        e.preventDefault();
        return;
      }
      if (e.key === "Delete" && hasSelection && !pendingSelection && !inTrash) {
        e.preventDefault();
        void trashAction("trash", selection);
        return;
      }
      // 環境設定 → Space キー: リストをスクロール leaves Space to the list.
      if (
        e.code === "Space" &&
        useSettings.getState().saved.controls.space === "scroll"
      )
        return;
      // Space opens the file under the mouse (Eagle-like); Enter, or Space
      // after moving by keyboard, opens the selected one.
      const hovered =
        e.code === "Space" && pointerAims.current ? hoveredTile() : null;
      if (hovered) {
        e.preventDefault();
        // Within a multi-selection it only becomes the shown file.
        if (!selectedAt(hovered.asset.id, hovered.index))
          selectAsset(hovered.asset, hovered.index);
        else setSelected(hovered.asset);
        setPreviewOpen(true);
      } else if (selected && (e.code === "Space" || e.key === "Enter")) {
        e.preventDefault();
        setPreviewOpen(true);
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [
    selected,
    scope,
    previewOpen,
    viewerOpen,
    selection,
    inTrash,
    pendingSelection,
    random,
    selectedCount,
    openPalette,
  ]);
  // Picking a file drops the picked subfolder card, as in Explorer.
  useEffect(() => {
    if (selected) useFolderPick.setState({ path: null });
  }, [selected]);
  /** Trash, restore or permanently remove files, then report the result. */
  async function trashAction(
    action: "trash" | "restore" | "purge",
    target: Selection,
  ) {
    const done = async () => {
      useSelectionStore.getState().clear();
      setSelected(null);
      await qc.invalidateQueries();
    };
    const restore = async (selection: Selection) => {
      const changed = await invoke("restore_selection", { selection });
      await done();
      notify(`${changed.toLocaleString()} 件を元に戻しました`);
    };
    if (action === "trash")
      return invoke("trash_selection", { selection: target })
        .then(async (moved) => {
          await done();
          if (moved.length)
            notify(
              `${moved.length.toLocaleString()} 件をゴミ箱に移動しました`,
              {
                label: "元に戻す",
                // Exactly the files this action moved, never a re-run query.
                run: () =>
                  void restore({ kind: "ids", ids: moved }).catch((e) =>
                    setError(String(e)),
                  ),
              },
            );
        })
        .catch((e) => setError(String(e)));
    if (action === "restore")
      return restore(target).catch((e) => setError(String(e)));
    setConfirm({
      title: "完全に削除",
      message:
        "選択したアイテムは復元できなくなります。このまま削除しますか？元ファイルは削除されず、同じ場所を再走査しても再登録されません。",
      action: "完全に削除",
      run: async () => {
        const changed = await invoke("purge_selection", { selection: target });
        await done();
        notify(`${changed.toLocaleString()} 件をライブラリから削除しました`);
      },
    });
  }
  /** Every file in the trash, for 「すべての項目を復元」. */
  const wholeTrash: Selection = {
    kind: "query",
    request: {
      filter: { kind: "all", rules: [{ kind: "trash" }] },
      sort: "name",
      descending: false,
      offset: 0,
      seed: 0,
    },
    ranges: null,
    excluded: [],
    included: [],
  };
  async function choose(directory: boolean) {
    const result = await open({
      directory,
      multiple: true,
      filters: directory
        ? undefined
        : [
            {
              name: "対応ファイル",
              extensions: [
                ...supportedExtensions,
                ...pluginExtensions(plugins),
              ],
            },
          ],
    });
    if (result) await register(Array.isArray(result) ? result : [result]);
  }
  async function whileBusy(task: () => Promise<unknown>) {
    setBusy(true);
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const rescan = () =>
    whileBusy(async () => {
      await invoke("rescan");
      await qc.invalidateQueries();
    });
  function dragStart(event: DragStartEvent, manager: DragManager) {
    const data = event.operation.source?.data as
      { asset: Asset; index: number } | undefined;
    if (!data) return;
    dragActive.current = true;
    setDropMessage("");
    setDragName(data.asset.name);
    if (!selectedAt(data.asset.id, data.index)) {
      selectAsset(data.asset, data.index);
      dragSelection.current = { kind: "ids", ids: [data.asset.id] };
    } else dragSelection.current = selection;
    const captured = dragSelection.current;
    if (event.nativeEvent instanceof KeyboardEvent) return;
    const leave = () => {
      stopOutbound.current?.();
      outbound.current = true;
      manager.actions.stop({ canceled: true });
      invoke("start_file_drag", {
        selection: captured,
        primary: data.asset.id,
      }).catch((error) => {
        outbound.current = false;
        setError(String(error));
      });
    };
    const move = (e: PointerEvent) => {
      if (
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth - 1 ||
        e.clientY >= window.innerHeight - 1
      )
        leave();
    };
    // Capture phase: dnd-kit stops pointermove from bubbling past the document.
    window.addEventListener("pointermove", move, true);
    document.documentElement.addEventListener("pointerleave", leave);
    stopOutbound.current = () => {
      window.removeEventListener("pointermove", move, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      stopOutbound.current = null;
    };
  }
  async function dragEnd(event: DragEndEvent) {
    stopOutbound.current?.();
    dragActive.current = false;
    setDragName("");
    const captured = dragSelection.current;
    dragSelection.current = null;
    const target = event.operation.target?.data.target as
      DropTarget | undefined;
    if (event.canceled || !target || !captured) return;
    try {
      if (target.kind === "folder") {
        setDropPlan(
          await invoke("plan_operation", {
            request: {
              kind: "move_selection",
              selection: captured,
              directory: target.value,
            },
          }),
        );
        return;
      }
      if (target.kind === "collection")
        await invoke("assign_selection", {
          id: target.value,
          selection: captured,
          remove: false,
        });
      else
        await invoke("update_selection", {
          selection: captured,
          patch: {
            name: null,
            note: null,
            rating: null,
            tags: { kind: "add", values: [target.value] },
          },
        });
      await qc.invalidateQueries();
      setDropMessage(
        target.kind === "collection"
          ? "フォルダに追加しました"
          : `タグ「${target.value}」を追加しました`,
      );
    } catch (error) {
      setError(String(error));
    }
  }
  return (
    <DragDropProvider
      sensors={organizerSensors}
      onBeforeDragStart={(event) => {
        if (
          pendingSelection ||
          busy ||
          document.querySelector('[role="dialog"]')
        )
          event.preventDefault();
      }}
      onDragStart={(event, manager) => dragStart(event, manager)}
      onDragEnd={(event) => void dragEnd(event)}
    >
      <div
        className="app"
        style={
          {
            "--sidebar-width": `${preferences.leftWidth}px`,
            "--inspector-width": `${preferences.rightWidth}px`,
          } as React.CSSProperties
        }
      >
        <Sidebar
          clipboardCapture={clipboardCapture}
          screenshotCapture={screenshotCapture}
          onOpenPalette={openPalette}
          location={library.location}
          roots={sources.data ?? []}
          busy={busy}
          selection={selection}
          selectedCount={selectedCount}
          onShowView={showView}
          onTrashContextMenu={(event) => {
            event.preventDefault();
            setTrashMenu({ x: event.clientX, y: event.clientY });
          }}
          onOpenFolder={openFolder}
          onOpenCollection={library.openCollection}
          onAddFolder={() => void choose(true)}
          onRescan={() => void rescan()}
          onFolderContext={folderContext}
          onCollectionContext={(event, c) =>
            setContext({
              kind: "collection",
              collection: c,
              ...menuPoint(event),
            })
          }
          onDuplicates={setDuplicates}
          onInteract={() => setPreviewOpen(false)}
          onError={setError}
        />
        <ColumnResizer side="left" />
        <main>
          <Toolbar
            reader={inlinePreview}
            onCloseReader={() => setPreviewOpen(false)}
            title={locationTitle(library.location)}
            titleHint={collection?.name ?? source ?? tag ?? "すべて"}
            total={assets.data && !tagManager ? total : undefined}
            history={library.history}
            busy={busy}
            filterBarOpen={filterBarOpen}
            activeFilters={activeFilterRows.length}
            onToggleFilterBar={() => setFilterBarOpen((open) => !open)}
            searchText={text}
            onSearchText={setText}
            onRegisterFiles={() => void choose(false)}
            onSelectAll={() => useSelectionStore.getState().all(scope, request)}
            onFindDuplicates={() =>
              void whileBusy(() => invoke("find_duplicates"))
            }
            onRescan={() => void rescan()}
            onReshuffle={random ? reshuffle : undefined}
            plugins={<PluginToolbar selection={selection} onError={setError} />}
          />
          {filterBarOpen && !inlinePreview && !tagManager && (
            <FilterBar
              rows={filterRows}
              onChange={setFilterRows}
              onSaveAsSmartFolder={() =>
                useSmartFolderDialog.getState().open({ initial: advanced })
              }
            />
          )}
          {tagManager && !inlinePreview && (
            <TagManager
              onOpenTag={library.setTag}
              onConfirm={setConfirm}
              onError={setError}
            />
          )}
          <div className="folder-view" hidden={!!inlinePreview || tagManager}>
            {(busy || dropMessage) && (
              <div className="toolbar-notice" role="status">
                {busy ? "ファイルを登録しています…" : dropMessage}
              </div>
            )}
            {duplicates && (
              <DuplicateResults
                key={duplicates}
                jobId={duplicates}
                onClose={() => setDuplicates(null)}
                onInspect={async (id) => {
                  const asset = await invoke("get_asset", { id });
                  selectAsset(
                    asset,
                    Math.max(
                      0,
                      items.findIndex((item) => item.id === id),
                    ),
                  );
                  setPreviewOpen(true);
                  setDuplicates(null);
                }}
              />
            )}
            {(error ||
              preferenceError ||
              assets.error ||
              sources.error ||
              summary.error) && (
              <div role="alert" className="error">
                {error ||
                  preferenceError ||
                  String(assets.error || sources.error || summary.error)}
              </div>
            )}
            <LinkReviews
              onResolved={(asset) => {
                useSelectionStore.getState().clear();
                setSelected(asset);
              }}
            />
            {source && (
              <Subfolders
                path={source}
                recursive={includeSubfolders}
                onRecursiveChange={(next) => openFolder(source, next)}
                onOpen={(path) => openFolder(path)}
                onPick={() => {
                  useSelectionStore.getState().clear();
                  setSelected(null);
                }}
                onContextMenu={folderContext}
              />
            )}
            {source && (
              <div className="folder-content-heading">
                内容 <small>({total})</small>
              </div>
            )}
            <AssetCanvas
              sort={sort}
              descending={descending}
              onSort={(next) => {
                preferences.set({
                  sort: next,
                  descending: sort === next ? !descending : false,
                });
              }}
              ref={canvas}
              items={items}
              resetKey={scope}
              onEndReached={loadMore}
              canLoadMore={!!assets.hasNextPage && !assets.isFetching}
              view={preferences.view}
              size={size}
              onSizeChange={setSize}
              onKeyDown={gridKeyDown}
              onError={setError}
              empty={
                <div className="empty">
                  <div>▧</div>
                  <h2>
                    {source
                      ? "このフォルダにファイルはありません"
                      : "ファイルのある場所を追加"}
                  </h2>
                  <p>
                    フォルダや画像をここにドロップするか、
                    <br />
                    「フォルダを追加」から登録してください。
                  </p>
                  <button onClick={() => choose(true)}>フォルダを選ぶ</button>
                </div>
              }
              renderItem={(a, index, column, imageHeight) => (
                <AssetTile
                  key={a.id}
                  asset={a}
                  index={index}
                  column={column}
                  selected={selectedAt(a.id, index)}
                  disabled={pendingSelection}
                  view={preferences.view}
                  size={size}
                  imageHeight={imageHeight}
                  total={total || items.length}
                  onSelect={selectAsset}
                  onPreview={previewAsset}
                  onThumbnailError={retryThumbnail}
                  onContextMenu={fileContext}
                />
              )}
            />
          </div>
          {inlinePreview && (
            <Suspense
              fallback={
                <div className="inline-pdf-loading">
                  プレビューを準備しています…
                </div>
              }
            >
              {viewer ? (
                <PluginFrame
                  key={inlinePreview.id}
                  plugin={viewer.plugin}
                  entry={viewer.entry}
                  query={{ id: inlinePreview.id }}
                  title={inlinePreview.name}
                  className="plugin-frame plugin-viewer"
                />
              ) : inlinePreview.kind === "font" ? (
                <FontReader
                  key={inlinePreview.id}
                  asset={inlinePreview}
                  onClose={() => setPreviewOpen(false)}
                />
              ) : inlinePreview.kind === "document" ? (
                <DocumentReader
                  key={inlinePreview.id}
                  asset={inlinePreview}
                  onClose={() => setPreviewOpen(false)}
                  onOpenAsset={(id) =>
                    void invoke("get_asset", { id })
                      .then(previewAsset)
                      .catch((error) => setError(String(error)))
                  }
                />
              ) : inlinePreview.kind === "sheet" ? (
                <SheetView
                  key={inlinePreview.id}
                  asset={inlinePreview}
                  onClose={() => setPreviewOpen(false)}
                />
              ) : (
                <PdfReader
                  key={inlinePreview.id}
                  asset={inlinePreview}
                  onClose={() => setPreviewOpen(false)}
                />
              )}
            </Suspense>
          )}
          {playingAudio && (
            <AudioPlayer
              key={`${playingAudio.asset.id}-${playingAudio.serial}`}
              asset={playingAudio.asset}
              canPrevious={audioIndex > 0}
              canNext={
                audioIndex >= 0 && audioIndex < audioQueue.current.length - 1
              }
              onPrevious={() => navigateAudio(-1)}
              onNext={() => navigateAudio(1)}
              onClose={() => setPlayingAudio(null)}
            />
          )}
        </main>
        <ColumnResizer side="right" />
        <Preview
          asset={selected}
          // A plugin's viewer shows the file in the list's place instead.
          open={previewOpen && !viewer}
          onClose={() => setPreviewOpen(false)}
          onNavigate={navigatePreview}
          canPrevious={previewEdge === null && selectedIndex > 0}
          canNext={
            previewEdge === null &&
            selectedIndex >= 0 &&
            selectedIndex < total - 1
          }
        />
        <Inspector
          onSearchColor={(hex) => {
            setFilterRows((rows) => [
              ...rows.filter((row) => row.field !== "color"),
              { ...newRow("color"), text: hex },
            ]);
            setFilterBarOpen(true);
          }}
          asset={singleAsset}
          selection={selection}
          selectedCount={selectedCount}
          contentKey={`${selectionState.sequence}:${singleAsset?.id ?? "selection"}`}
          dropPlan={dropPlan}
          onPreview={previewAsset}
          onAssetChanged={setSelected}
          onOpenCollection={library.openCollection}
          onError={setError}
        />
      </div>
      <ContextActions
        target={context}
        palette={
          paletteOpen
            ? {
                file:
                  selectedCount > 0 && paletteAsset
                    ? {
                        kind: "file",
                        asset: paletteAsset,
                        count: selectedCount,
                        selection,
                      }
                    : null,
                actions: [
                  settingsAction,
                  pluginCenterAction,
                  {
                    id: "clipboard-capture",
                    label: clipboardCaptureLabel,
                    icon: "copy",
                    run: () => clipboardCapture.current?.(),
                  },
                  {
                    id: "screenshot-capture",
                    label: screenshotCaptureLabel,
                    icon: "camera",
                    run: () => screenshotCapture.current?.(),
                  },
                  {
                    id: "register-files",
                    label: "ファイルを追加…",
                    icon: "plus",
                    disabled: busy,
                    run: () => choose(false),
                  },
                  {
                    id: "register-folder",
                    label: "参照元フォルダを追加…",
                    icon: "folder",
                    disabled: busy,
                    run: () => choose(true),
                  },
                  {
                    id: "rescan",
                    label: "登録フォルダを再走査",
                    icon: "refresh",
                    disabled: busy,
                    run: rescan,
                  },
                  {
                    id: "duplicates",
                    label: "重複ファイルを探す",
                    icon: "search",
                    disabled: busy,
                    run: () => whileBusy(() => invoke("find_duplicates")),
                  },
                  ...sidebarRows.map(({ view, label, icon }) => ({
                    id: `view:${view}`,
                    label,
                    icon,
                    detail: "ライブラリ",
                    run: () => showView(view),
                  })),
                ],
                onTag: (name) => {
                  setPreviewOpen(false);
                  library.setTag(name);
                },
                onClose: closePalette,
              }
            : null
        }
        onClose={closeContext}
        onPreview={previewAsset}
        onFolder={openFolder}
        onCollection={(c) => {
          library.openCollection(c);
          setPreviewOpen(false);
        }}
        onError={setError}
        activeCollection={collection}
        source={source}
        recursive={includeSubfolders}
        fileAction={contextFileAction}
        onFileAction={setContextFileAction}
        inTrash={inTrash}
        inImports={imports}
        onTrashAction={(action, target) => void trashAction(action, target)}
      />
      {confirm && (
        <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
      )}
      <PluginCenter
        selection={selection}
        onError={setError}
        onNotify={notify}
      />
      <SettingsDialog onError={setError} />
      <RenameHost
        onAssetRenamed={(asset) => {
          if (selected?.id === asset.id) setSelected(asset);
        }}
        onFolderRenamed={(from, to) => {
          // The folder being shown (or one inside it) follows the new name.
          if (source && isUnder(source, from))
            library.replaceSource(movedPath(source, from, to));
        }}
      />
      {toast && <Toast toast={toast} onDismiss={dismissToast} />}
      {trashMenu && (
        <ContextMenu
          x={trashMenu.x}
          y={trashMenu.y}
          title="ゴミ箱"
          onClose={() => setTrashMenu(null)}
          onError={setError}
          groups={[
            [
              {
                id: "empty-trash",
                label: "ゴミ箱を空にする",
                icon: "trash",
                run: () =>
                  setConfirm({
                    title: "ゴミ箱を空にする",
                    message:
                      "これらのアイテムを復元することはできなくなります。このままゴミ箱を空にしますか？元ファイルは削除されず、同じ場所を再走査しても再登録されません。",
                    action: "ゴミ箱を空にする",
                    run: async () => {
                      const changed = await invoke("empty_trash");
                      useSelectionStore.getState().clear();
                      await qc.invalidateQueries();
                      notify(
                        changed
                          ? `${changed.toLocaleString()} 件をライブラリから削除しました`
                          : "ゴミ箱は空です",
                      );
                    },
                  }),
              },
              {
                id: "restore-all",
                label: "すべての項目を復元",
                icon: "back",
                run: () =>
                  void invoke("restore_selection", { selection: wholeTrash })
                    .then(async (changed) => {
                      useSelectionStore.getState().clear();
                      await qc.invalidateQueries();
                      notify(
                        changed
                          ? `${changed.toLocaleString()} 件を元に戻しました`
                          : "ゴミ箱は空です",
                      );
                    })
                    .catch((e) => setError(String(e))),
              },
            ],
          ]}
        />
      )}
      {smartFolder.request && (
        <SmartFolderDialog
          key={smartFolder.request.collection?.id ?? "new"}
          collection={smartFolder.request.collection}
          initial={smartFolder.request.initial}
          onClose={smartFolder.close}
          onSaved={library.openCollection}
        />
      )}
      <DragOverlay dropAnimation={null}>
        <div className="organizer-drag-overlay">
          {selectedCount > 1
            ? `${selectedCount.toLocaleString()} 件の画像`
            : dragName}
        </div>
      </DragOverlay>
    </DragDropProvider>
  );
}
