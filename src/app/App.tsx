import { jobsQuery } from "../Jobs";
import {
  lazy,
  Suspense,
  useState,
  useRef,
  useEffect,
  useEffectEvent,
  useMemo,
  useCallback,
} from "react";
import {
  keepPreviousData,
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
  type BulkEditRequest,
  type ContextTarget,
  type FileAction,
  type FolderControls,
} from "../ContextActions";
import { AudioPlayer } from "../AudioPlayer";
import { DuplicateResults } from "../DuplicateResults";
import { Subfolders } from "../Subfolders";
import { showsSubfolders, useFolderSubfolders } from "../folderSubfolders";
import { FilterBar } from "../filters/FilterBar";
import { matchesShortcut, menuAction } from "../actions";
import { WindowControls } from "../WindowControls";
import type { InspectorField } from "../inspector/sectionOrder";
import type { AnnotationTarget } from "../inspector/InspectorExtras";
import { rememberUndo, undoLibrary, useLibraryUndo } from "./libraryUndo";
import { useTrashActions } from "./useTrashActions";
import { useLibraryKeyboard } from "./useLibraryKeyboard";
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
import { parentTarget } from "../parentLocation";
import { resolveSourceSelection, type SourceAnchor } from "../sourceSelection";
import { recordRender } from "../measurement";
import { Sidebar } from "../sidebar/Sidebar";
import { ReaderPaneHeader, Toolbar } from "../toolbar/Toolbar";
import { Inspector } from "../inspector/Inspector";
import { SmartFolderDialog } from "../smart/SmartFolderDialog";
import { ConfirmDialog, type ConfirmRequest } from "./ConfirmDialog";
import { notify, notifyError as setError } from "./useNotifications";
import { emptyLibraryTitle } from "./LibraryEmpty";
import { ToastStack } from "./Toast";
import { ContextMenu } from "../ContextMenu";
import { TagManager } from "../tags/TagManager";
import { useSmartFolderDialog } from "../smart/dialogStore";
import { supportedExtensions } from "./supportedExtensions";
import { isVisualMedia, readerKind } from "./readers";
import type { ReaderHandle } from "../viewer/ReaderHandle";
import {
  pluginExtensions,
  pluginViewer,
  useEnabledPlugins,
} from "../plugins/plugins";
import { PluginCenter } from "../plugins/PluginCenter";
import { SettingsDialog } from "../settings/SettingsDialog";
import { loadSettings, useSettings } from "../settings/settingsStore";
import { PluginToolbar } from "../plugins/PluginPanel";
import { PluginFrame } from "../plugins/PluginFrame";
import { usePluginBridge } from "./usePluginBridge";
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
import "./paneLayout.css";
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
const selectJobDisplay = (
  jobs: Awaited<ReturnType<typeof jobsQuery.queryFn>>,
) =>
  jobs.map(({ id, kind, state, failures, failure_count }) => ({
    id,
    kind,
    state,
    failures,
    failure_count,
  }));
const emptyIds: Selection = { kind: "ids", ids: [] };

export function App() {
  useDismissMenus();
  recordRender("app");
  // 環境設定: read once, and Ctrl+, opens it from anywhere (as in Eagle).
  useEffect(() => {
    loadSettings();
    const open = (e: KeyboardEvent) => {
      if (matchesShortcut("settings", e)) {
        e.preventDefault();
        void settingsAction.run?.();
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
        notify(`ブラウザーから ${event.payload} 件追加しました`);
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
  const searchInput = useRef<HTMLInputElement>(null);
  const [inspectorOpen, setInspectorOpen] = useState<boolean | null>(null);
  const [inspectorFocus, setInspectorFocus] = useState<{
    field: InspectorField;
    contentKey: string;
  } | null>(null);
  const [compactInspector, setCompactInspector] = useState(
    () => window.matchMedia("(max-width: 1060px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(max-width: 1060px)");
    const change = () => setCompactInspector(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  const inspectorVisible = inspectorOpen ?? !compactInspector;
  const inlineWindowControls = compactInspector || !inspectorVisible;
  const toggleInspector = () =>
    setInspectorOpen((open) => !(open ?? !compactInspector));
  const focusSearch = () => {
    searchInput.current?.focus();
    searchInput.current?.select();
  };
  const focusList = () =>
    document.querySelector<HTMLElement>(".canvas")?.focus();
  const [context, setContext] = useState<ContextTarget | null>(null);
  const [contextFileAction, setContextFileAction] = useState<FileAction | null>(
    null,
  );
  const closeContext = useCallback(() => setContext(null), []);
  const [bulkEdit, setBulkEdit] = useState<BulkEditRequest | null>(null);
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
    closePreviewForNavigation();
    library.showView(view);
  }
  const [selected, setSelected] = useState<Asset | null>(null);
  // Moving selection within the explorer leaves the open reader in place.
  const [preview, setPreview] = useState<Asset | null>(null);
  const [overlay, setOverlay] = useState<Asset | null>(null);
  const [previewEdge, setPreviewEdge] = useState<number | null>(null);
  const closePreview = useCallback(() => {
    setPreviewEdge(null);
    setPreview(null);
  }, []);
  const closeOverlay = useCallback(() => {
    setPreviewEdge(null);
    setOverlay(null);
  }, []);
  const readerHandle = useRef<ReaderHandle>(null);
  const openingViewer = useRef(false);
  const [savingPaneLayout, setSavingPaneLayout] = useState(false);
  const { paneLayout, explorerPosition } = useSettings((state) => state.saved);
  const [annotationTarget, setAnnotationTarget] =
    useState<AnnotationTarget | null>(null);
  const activePreview = overlay ?? preview;
  const annotationJump =
    activePreview?.id === annotationTarget?.assetId ? annotationTarget : null;
  const [playingAudio, setPlayingAudio] = useState<{
    asset: Asset;
    serial: number;
  } | null>(null);
  const audioQueue = useRef<Asset[]>([]);
  const audioSerial = useRef(0);
  const plugins = useEnabledPlugins();
  // A format added by a plugin may come with its own viewer page.
  const viewer =
    preview && annotationTarget?.assetId !== preview.id
      ? pluginViewer(plugins, preview)
      : null;
  const inlinePreview = preview;
  const splitView = !!inlinePreview && paneLayout === "four";
  function closePreviewForNavigation() {
    closeOverlay();
    if (!splitView) closePreview();
  }
  const resetPreviewForScope = useEffectEvent(closePreviewForNavigation);
  async function togglePaneLayout() {
    const { saved, save } = useSettings.getState();
    setSavingPaneLayout(true);
    try {
      await save({
        ...saved,
        paneLayout: saved.paneLayout === "three" ? "four" : "three",
      });
    } catch (error) {
      setError(String(error));
    } finally {
      setSavingPaneLayout(false);
    }
  }
  function closeReader() {
    const close = () => {
      closePreview();
      if (splitView) focusList();
    };
    const handle = readerHandle.current;
    if (!handle) {
      close();
      return;
    }
    void Promise.resolve(handle.flush())
      .then((ok) => {
        if (ok && readerHandle.current === handle) close();
      })
      .catch((error) => setError(String(error)));
  }
  async function popoutReader(asset: Asset) {
    if (openingViewer.current) return;
    openingViewer.current = true;
    const handle = readerHandle.current;
    try {
      if (handle && !(await handle.flush())) return;
      await invoke("open_viewer_window", { assetId: asset.id });
      setPreview((current) =>
        current?.id === asset.id && readerHandle.current === handle
          ? null
          : current,
      );
    } catch (error) {
      setError(String(error));
    } finally {
      openingViewer.current = false;
    }
  }
  const readerActions = {
    onTogglePaneLayout: () => void togglePaneLayout(),
    savingPaneLayout,
    onPopoutReader:
      inlinePreview && !viewer && readerKind(inlinePreview)
        ? () => void popoutReader(inlinePreview)
        : undefined,
  };
  /**
   * `recursive` given (checkbox, context menu) changes the folder's saved
   * setting; otherwise the folder opens the way it was last shown.
   */
  function openFolder(path: string, recursive?: boolean) {
    closePreviewForNavigation();
    if (recursive !== undefined)
      useFolderSubfolders.getState().set(path, recursive);
    library.openFolder(path, recursive ?? showsSubfolders(path));
  }
  const [gridTarget, setGridTarget] = useState<{
    index: number;
    toggle: boolean;
    range: boolean;
    focusOnly: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [dropMessage, setDropMessage] = useState("");
  const [trashMenu, setTrashMenu] = useState<{ x: number; y: number } | null>(
    null,
  );
  const openPalette = useCallback(() => {
    setContext(null);
    setTrashMenu(null);
    setPaletteOpen(true);
  }, []);
  // Opening a file in the preview or a reader counts as using it (最近使用).
  function markOpened({ id }: Asset) {
    void invoke("mark_used", { id })
      .then(() => invoke("get_asset", { id }))
      .then(({ used_ms }) => {
        setSelected((current) =>
          current?.id === id ? { ...current, used_ms } : current,
        );
        qc.setQueryData<Asset>(["singleAsset", id], (current) =>
          current ? { ...current, used_ms } : current,
        );
      })
      .catch(() => {});
  }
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
  useEffect(() => {
    if (preferenceError) setError(preferenceError);
    if (summary.error) setError(String(summary.error));
  }, [preferenceError, summary.error]);
  usePluginBridge({
    plugins,
    qc,
    selection,
    pendingSelection,
    library,
    notify,
    previewAsset,
    setError,
    closeViewer: () => setPreview(null),
  });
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
  const inspectorContentKey =
    selectionState.sequence + ":" + (singleAsset?.id ?? "selection");
  const focusInspector = (field: InspectorField) => {
    setInspectorOpen(true);
    setInspectorFocus({ field, contentKey: inspectorContentKey });
  };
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
    resetPreviewForScope();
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
    showPreview(asset);
  }
  function showPreview(asset: Asset, annotation?: AnnotationTarget) {
    setPreviewEdge(null);
    markOpened(asset);
    if (asset.kind === "audio") {
      closeOverlay();
      const queue = items.filter((item) => item.kind === "audio");
      audioQueue.current = queue.some((item) => item.id === asset.id)
        ? queue
        : [asset];
      setPlayingAudio({ asset, serial: ++audioSerial.current });
      return;
    }
    setAnnotationTarget(annotation ?? null);
    if (
      readerKind(asset) ||
      (!annotation && pluginViewer(plugins, asset)) ||
      useSettings.getState().saved.preview.mediaDisplay === "viewer"
    ) {
      setOverlay(null);
      setPreview(asset);
    } else setOverlay(asset);
  }
  const jobData = useQuery({
    ...jobsQuery,
    enabled: false,
    select: selectJobDisplay,
  }).data;
  const thumbnailFailures = useMemo(
    () =>
      new Set(
        jobData
          ?.filter((job) => job.kind !== "duplicates")
          .flatMap((job) =>
            job.failures.map((failure) => failure.path.toLowerCase()),
          ),
      ),
    [jobData],
  );
  const retryThumbnail = async (id: string) => {
    const jobId = await invoke("retry_asset_thumbnail", { id });
    void qc.invalidateQueries({ queryKey: ["jobs"] });
    return jobId;
  };
  // The list grows as the user scrolls; each page is the next 256 matches.
  const assets = useInfiniteQuery({
    queryKey: ["assets", filter, sort, descending, seed],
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
    queryKey: ["sources"],
    queryFn: () => invoke("sources"),
  });
  const collections = useQuery({
    queryKey: ["collections"],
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
          closePreviewForNavigation();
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
    function refresh(current: Asset | null) {
      if (!current) return current;
      const fresh = items.find((asset) => asset.id === current.id);
      return fresh && JSON.stringify(fresh) !== JSON.stringify(current)
        ? fresh
        : current;
    }
    setPreview(refresh);
    setOverlay(refresh);
  }, [items]);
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
  const previewIndex =
    activePreview?.id === selected?.id
      ? selectedIndex
      : items.findIndex((a) => a.id === activePreview?.id);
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
  function nextPreviewIndex(from: number, direction: number) {
    let index = from + direction;
    // Inline media navigation leaves audio to the player.
    while (!overlay && items[index]?.kind === "audio") index += direction;
    return index;
  }
  function navigatePreview(delta: number) {
    const next = nextPreviewIndex(previewIndex, delta);
    if (next >= 0 && next < items.length) {
      if (selectedCount <= 1) selectAsset(items[next], next);
      else setSelected(items[next]);
      showPreview(items[next]);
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
      if (overlay) closeOverlay();
      return;
    }
    const index = nextPreviewIndex(previewEdge - 1, 1);
    const asset = items[index];
    if (asset) {
      if (selectedCount <= 1) selectAsset(asset, index);
      else setSelected(asset);
      showPreview(asset);
      setPreviewEdge(null);
    } else if (!assets.hasNextPage && !assets.isFetching) setPreviewEdge(null);
    else if (index > previewEdge) {
      setPreviewEdge(index);
      loadMore();
    }
  }, [
    previewEdge,
    items,
    assets.isError,
    assets.hasNextPage,
    assets.isFetching,
  ]);
  const mediaNavigation = {
    onNavigate: navigatePreview,
    canPrevious:
      previewEdge === null &&
      previewIndex > 0 &&
      nextPreviewIndex(previewIndex, -1) >= 0,
    canNext:
      previewEdge === null &&
      previewIndex >= 0 &&
      nextPreviewIndex(previewIndex, 1) < total,
  };
  const trashAction = useTrashActions({
    qc,
    clearSelection: () => {
      useSelectionStore.getState().clear();
      setSelected(null);
    },
    notify,
    setError,
    setConfirm,
  });
  const hasUndo = useLibraryUndo((state) => state.actions.length > 0);
  const hasTrashUndo = useLibraryUndo((state) =>
    state.actions.some((item) => item.kind === "trash"),
  );
  const ratingBusy = useRef(false);
  async function rate(rating: number, target = selection) {
    if (ratingBusy.current || (target.kind === "ids" && !target.ids.length))
      return;
    ratingBusy.current = true;
    try {
      const previous = await invoke("rate_selection", {
        selection: target,
        rating,
      });
      if (!previous.some((ids) => ids.length)) return;
      rememberUndo(
        rating ? `評価を ${rating} に設定しました` : "評価を解除しました",
        "rating",
        async () => {
          await invoke("undo_rating", { expected: rating, previous });
          await qc.invalidateQueries();
          notify("評価の変更を元に戻しました");
        },
      );
      await qc.invalidateQueries();
    } catch (error) {
      setError(String(error));
    } finally {
      ratingBusy.current = false;
    }
  }
  useLibraryKeyboard({
    toggleInspector,
    focusInspector,
    go: library.history.go,
    goUp,
    readerOpen: !!inlinePreview,
    splitView,
    viewerOpen: !!viewer && !overlay,
    selected,
    showPreview,
    closeReader,
    dragActive,
    openPalette,
    focusSearch,
    undo: () => undoLibrary(),
    rate,
    scope,
    request,
    random,
    reshuffle,
    selectedCount,
    hasSelection,
    pendingSelection,
    inTrash,
    selection,
    trashAction,
    pointerAims,
    hoveredTile,
    selectedAt,
    selectAsset,
    setSelected,
  });
  // Picking a file drops the picked subfolder card, as in Explorer.
  useEffect(() => {
    if (selected) useFolderPick.setState({ path: null });
  }, [selected]);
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
        data-inspector={inspectorVisible ? "open" : "closed"}
        data-inspector-drawer={compactInspector || undefined}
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
          onInteract={closePreviewForNavigation}
          onError={setError}
        />
        <ColumnResizer side="left" />
        <main
          data-explorer-position={splitView ? explorerPosition : undefined}
          style={
            splitView
              ? ({
                  "--explorer-fr": `${preferences.explorerShare}fr`,
                  "--reader-fr": `${100 - preferences.explorerShare}fr`,
                } as React.CSSProperties)
              : undefined
          }
        >
          <Toolbar
            jobFailureCount={
              jobData?.reduce((sum, job) => sum + job.failure_count, 0) ?? 0
            }
            onOpenJobFailures={() => {
              const jobs =
                document.querySelector<HTMLDetailsElement>("#background-jobs");
              if (jobs) {
                jobs.open = true;
                jobs.scrollIntoView({ block: "nearest" });
                jobs.querySelector("summary")?.focus();
              }
            }}
            reader={splitView ? null : inlinePreview}
            onCloseReader={closeReader}
            readerActions={readerActions}
            title={locationTitle(library.location)}
            titleHint={collection?.name ?? source ?? tag ?? "すべて"}
            total={assets.data && !tagManager ? total : undefined}
            history={library.history}
            onGoUp={goUp}
            busy={busy}
            filterBarOpen={filterBarOpen}
            activeFilters={activeFilterRows.length}
            onToggleFilterBar={() => setFilterBarOpen((open) => !open)}
            searchText={text}
            appliedSearch={search}
            updating={
              assets.isPlaceholderData || assets.isPending || text !== search
            }
            searchInput={searchInput}
            onSearchEscape={() => {
              setText("");
              setSearch("");
              focusList();
            }}
            onToggleInspector={toggleInspector}
            inspectorVisible={inspectorVisible}
            windowControls={
              inlineWindowControls ? (
                <WindowControls onError={setError} />
              ) : null
            }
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
          {filterBarOpen && (!inlinePreview || splitView) && !tagManager && (
            <FilterBar
              rows={filterRows}
              onChange={setFilterRows}
              onSaveAsSmartFolder={() =>
                useSmartFolderDialog.getState().open({ initial: advanced })
              }
            />
          )}
          {tagManager && (!inlinePreview || splitView) && (
            <TagManager
              onOpenTag={library.setTag}
              onConfirm={setConfirm}
              onError={setError}
            />
          )}
          <div
            className="folder-view"
            hidden={(!!inlinePreview && !splitView) || tagManager}
          >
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
                  showPreview(asset);
                  setDuplicates(null);
                }}
              />
            )}
            {(assets.error || sources.error) && (
              <div role="alert" className="error">
                {String(assets.error || sources.error)}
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
              canLoadMore={
                !!assets.hasNextPage &&
                !assets.isFetching &&
                !assets.isPlaceholderData
              }
              view={preferences.view}
              size={size}
              onSizeChange={setSize}
              onKeyDown={gridKeyDown}
              onError={setError}
              updating={assets.isPlaceholderData}
              empty={
                assets.isPending ||
                sources.isPending ||
                assets.isPlaceholderData ? (
                  <div className="empty" role="status">
                    読み込み中…
                  </div>
                ) : assets.isError || sources.isError ? null : (
                  <div className="empty">
                    <h2>
                      {emptyLibraryTitle(
                        library.location,
                        search,
                        activeFilterRows.length > 0,
                        !!sources.data?.length,
                      )}
                    </h2>
                    {search && (
                      <button
                        onClick={() => {
                          setText("");
                          setSearch("");
                        }}
                      >
                        検索をクリア
                      </button>
                    )}
                    {activeFilterRows.length > 0 && (
                      <button onClick={() => setFilterRows([])}>
                        フィルターを外す
                      </button>
                    )}
                    {collection?.filter && (
                      <button onClick={() => smartFolder.open({ collection })}>
                        条件を編集
                      </button>
                    )}
                    {tag && (
                      <button onClick={() => library.showView("tags")}>
                        タグを管理
                      </button>
                    )}
                    {!search &&
                      !activeFilterRows.length &&
                      !sources.data?.length &&
                      !source &&
                      !collection &&
                      !tag &&
                      libraryView === "all" && (
                        <button onClick={() => void choose(true)}>
                          フォルダを選ぶ
                        </button>
                      )}
                  </div>
                )
              }
              renderItem={(a, index, column, imageHeight) => (
                <AssetTile
                  key={a.id}
                  asset={a}
                  index={index}
                  column={column}
                  selected={selectedAt(a.id, index)}
                  disabled={pendingSelection || assets.isPlaceholderData}
                  view={preferences.view}
                  size={size}
                  imageHeight={imageHeight}
                  total={total || items.length}
                  onSelect={selectAsset}
                  onPreview={previewAsset}
                  search={search}
                  thumbnailFailed={thumbnailFailures.has(a.path.toLowerCase())}
                  jobs={jobData}
                  onRetryThumbnail={retryThumbnail}
                  onContextMenu={fileContext}
                />
              )}
            />
          </div>
          {splitView && (
            <ColumnResizer side="explorer" position={explorerPosition} />
          )}
          {inlinePreview && (
            <section
              className="inline-reader-pane"
              aria-label={splitView ? "ビューアー" : undefined}
              tabIndex={splitView ? 0 : undefined}
              onKeyDown={
                splitView
                  ? (event) => {
                      if (
                        event.key !== "Escape" ||
                        event.defaultPrevented ||
                        !event.currentTarget.contains(event.target as Node) ||
                        event.nativeEvent.isComposing ||
                        document.querySelector('[role="dialog"]')
                      )
                        return;
                      event.preventDefault();
                      closeReader();
                    }
                  : undefined
              }
            >
              {splitView && (
                <ReaderPaneHeader
                  name={inlinePreview.name}
                  onClose={closeReader}
                  {...readerActions}
                />
              )}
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
                    onClose={splitView || overlay ? undefined : closePreview}
                  />
                ) : inlinePreview.kind === "document" ? (
                  <DocumentReader
                    ref={readerHandle}
                    key={inlinePreview.id}
                    asset={inlinePreview}
                    onClose={splitView || overlay ? undefined : closePreview}
                    onOpenAsset={(id) =>
                      void invoke("get_asset", { id })
                        .then(previewAsset)
                        .catch((error) => setError(String(error)))
                    }
                  />
                ) : inlinePreview.kind === "sheet" ? (
                  <SheetView
                    ref={readerHandle}
                    key={inlinePreview.id}
                    asset={inlinePreview}
                    onClose={closePreview}
                  />
                ) : isVisualMedia(inlinePreview) ? (
                  <Preview
                    key={inlinePreview.id}
                    asset={inlinePreview}
                    inline
                    onClose={closeReader}
                    annotationTarget={
                      !overlay ? (annotationJump ?? undefined) : undefined
                    }
                    {...mediaNavigation}
                  />
                ) : (
                  <PdfReader
                    ref={readerHandle}
                    key={inlinePreview.id}
                    asset={inlinePreview}
                    onClose={splitView || overlay ? undefined : closePreview}
                  />
                )}
              </Suspense>
            </section>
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
        {inspectorVisible && !compactInspector && (
          <ColumnResizer side="right" />
        )}
        {overlay && (
          <Preview
            asset={overlay}
            annotationTarget={annotationJump ?? undefined}
            onClose={closeOverlay}
            {...mediaNavigation}
          />
        )}
        <Inspector
          search={search}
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
          contentKey={inspectorContentKey}
          focusRequest={inspectorFocus}
          onFocusList={focusList}
          inlineWindowControls={inlineWindowControls}
          onOpenAnnotation={(asset, target) => {
            setSelected(asset);
            showPreview(asset, target);
          }}
          onSearchText={setText}
          dropPlan={dropPlan}
          onPreview={previewAsset}
          onAssetChanged={setSelected}
          onRate={rate}
          onSelectIds={(ids) => {
            if (
              useSelectionStore
                .getState()
                .narrow(scope, selectionState.sequence, ids)
            )
              setSelected(null);
          }}
          onBulkEdit={() =>
            setBulkEdit({ selection, count: selectedCount, token: Date.now() })
          }
          onOpenCollection={library.openCollection}
          onOpenFolder={openFolder}
          onRelink={(asset) =>
            setContextFileAction({
              asset,
              selection,
              count: 1,
              kind: "relink",
              token: Date.now(),
            })
          }
          onRemoveMissing={
            inTrash
              ? undefined
              : (asset) =>
                  setConfirm({
                    title: "ライブラリから外す",
                    message:
                      "「" + asset.name + "」をライブラリのゴミ箱に移します。",
                    action: "ゴミ箱に移す",
                    run: () =>
                      trashAction("trash", { kind: "ids", ids: [asset.id] }),
                  })
          }
          onError={setError}
        />
      </div>
      <ContextActions
        target={context}
        onRate={rate}
        bulk={bulkEdit}
        onBulkEdit={setBulkEdit}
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
                  {
                    ...menuAction("search", () => {
                      requestAnimationFrame(focusSearch);
                    }),
                    icon: "search",
                  },
                  {
                    ...menuAction("undo", () => undoLibrary()),
                    disabled: !hasUndo,
                  },
                  menuAction("inspector", toggleInspector),
                  {
                    ...menuAction("inspectorTags", () =>
                      focusInspector("tags"),
                    ),
                    disabled: selectedCount === 0,
                  },
                  {
                    ...menuAction("inspectorNote", () =>
                      focusInspector("note"),
                    ),
                    disabled: !singleAsset,
                  },
                  {
                    ...menuAction("inspectorName", () =>
                      focusInspector("name"),
                    ),
                    disabled: !singleAsset,
                  },
                  ...Array.from({ length: 6 }, (_, rating) => ({
                    id: "rate-" + rating,
                    label: rating
                      ? "評価を " + rating + " に設定"
                      : "評価を解除",
                    shortcut: String(rating),
                    disabled: !hasSelection || pendingSelection || inTrash,
                    run: () => rate(rating),
                  })),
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
                  closePreviewForNavigation();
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
          closePreviewForNavigation();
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
          if (preview?.id === asset.id) setPreview(asset);
          if (overlay?.id === asset.id) setOverlay(asset);
        }}
        onFolderRenamed={(from, to) => {
          // The folder being shown (or one inside it) follows the new name.
          if (source && isUnder(source, from))
            library.replaceSource(movedPath(source, from, to));
        }}
      />
      <ToastStack />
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
                id: "restore-last",
                label: "直前にゴミ箱へ移した項目を復元",
                disabled: !hasTrashUndo,
                run: () => undoLibrary("trash"),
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
