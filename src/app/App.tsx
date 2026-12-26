import { registerExitReader } from "./exitSave";
import { queryKeys } from "../queryKeys";
import { isDialogOpen } from "../keyboard";
import { jobsQuery } from "./Jobs";
import {
  Fragment,
  useState,
  useRef,
  useEffect,
  useEffectEvent,
  useMemo,
  useCallback,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { tauriEvents } from "../events";
import { useTauriEvent } from "../useTauriEvent";
import { useOperationPlanner } from "../useOperationPlanner";
import { open } from "@tauri-apps/plugin-dialog";
import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { invoke } from "../ipc";
import {
  ContextActions,
  type BulkEditRequest,
  type ContextTarget,
  type FileAction,
  type FolderControls,
} from "./ContextActions";
import { AudioPlayer } from "../audio/AudioPlayer";
import { useAudio } from "../audio/audioStore";
import { useAudioQueue } from "../audio/useAudioQueue";
import { useLibraryDrag } from "../explorer/useLibraryDrag";
import { FilterBar } from "../filters/FilterBar";
import { matchesShortcut } from "../actions";
import { runMenuAction } from "../ui/menuSearch";
import { WindowControls } from "../ui/WindowControls";
import type { InspectorField } from "../inspector/sectionOrder";
import type { AnnotationTarget } from "../inspector/InspectorExtras";
import { rememberUndo, undoLibrary, useLibraryUndo } from "./libraryUndo";
import { useTrashActions } from "./useTrashActions";
import { useLibraryKeyboard } from "./useLibraryKeyboard";
import { settingsAction } from "../sidebar/AppMenu";
import { newRow } from "../smart/rules";
import { Preview } from "../viewer/Preview";
import { usePreferences, usePreferenceStatus } from "../store";
import { ColumnResizer } from "../ui/ColumnResizer";
import { organizerSensors, type DragSource } from "../explorer/Dragging";
import { recordRender } from "../measurement";
import { Sidebar } from "../sidebar/Sidebar";
import { Toolbar } from "../toolbar/Toolbar";
import { Inspector } from "../inspector/Inspector";
import { SmartFolderDialog } from "../smart/SmartFolderDialog";
import { ConfirmDialog, type ConfirmRequest } from "./ConfirmDialog";
import { notify, notifyError as setError } from "./useNotifications";
import { ToastStack } from "./Toast";
import { ContextMenu } from "../ui/ContextMenu";
import { ExternalViewer, useExternalOpens } from "./ExternalViewer";
import { isUnregistered } from "../externalAsset";
import { TrashMenu } from "./TrashMenu";
import { ReaderPane } from "./ReaderPane";
import { fileTarget, menuPoint } from "./contextTargets";
import { paletteActions } from "./paletteActions";
import { followFolderRename } from "../explorer/followFolderRename";
import { useSmartFolderDialog } from "../smart/dialogStore";
import { supportedExtensions } from "./supportedExtensions";
import { readerKind } from "./readers";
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
import { usePluginBridge } from "./usePluginBridge";
import { useDismissMenus } from "./useDismissMenus";
import { locationTitle } from "./useLibraryLocation";
import { ExplorerPane } from "../explorer/ExplorerPane";
import { useCreateExplorerFolder } from "../explorer/useCreateExplorerFolder";
import { useExternalFileDrop } from "../explorer/useExternalFileDrop";
import { useFileClipboard, type ClipboardSource } from "../explorer/useFileClipboard";
import {
  useExplorerStore,
  type ExplorerPaneId,
} from "../explorer/explorerStore";
import {
  useExplorerPane,
  type ExplorerPaneModel,
} from "../explorer/useExplorerPane";
import type { Asset } from "../generated/Asset";
import type { OperationPlan } from "../generated/OperationPlan";
import { RenameHost } from "../rename/RenameHost";
import "./paneLayout.css";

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
const emptyAssets: Asset[] = [];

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
  const [externalQueue, setExternalQueue] = useState<Asset[]>([]);
  const [externalMenu, setExternalMenu] = useState<{ asset: Asset; x: number; y: number } | null>(null);
  useExternalOpens(setExternalQueue);
  const previousExternal = useRef<string[]>([]);
  useEffect(() => {
    const ids = externalQueue.filter((asset) => isUnregistered(asset.id)).map((asset) => asset.id);
    for (const id of previousExternal.current) {
      if (!ids.includes(id)) void invoke("release_external_view", { id }).catch(() => {});
    }
    previousExternal.current = ids;
  }, [externalQueue]);
  async function openRecent(asset: Asset, separate = false) {
    try {
      const opened = await invoke("reopen_external", { id: asset.id, separate });
      if (separate) await invoke("open_viewer_window", { assetId: opened.id });
      else setExternalQueue((queue) => [...queue, opened]);
      void qc.invalidateQueries();
    } catch (error) {
      setError(String(error));
    }
  }
  useTauriEvent<number | null>(
    tauriEvents.collectorUpdated,
    ({ payload }) => {
      for (const key of [
        queryKeys.assets(),
        queryKeys.collector(),
        queryKeys.collectorSources(),
        queryKeys.folders(),
        queryKeys.tags(),
      ])
        void qc.invalidateQueries({ queryKey: key });
      // 環境設定 → 通知 → ブラウザ拡張で追加したときに通知する.
      if (payload && useSettings.getState().saved.notifications.collector)
        notify(`ブラウザーから ${payload} 件追加しました`);
    },
    { scope: qc, onError: (error) => setError(String(error)) },
  );
  const smartFolder = useSmartFolderDialog();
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
  const globalPreferences = usePreferences();
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [duplicates, setDuplicates] = useState<string | null>(null);
  const dragActive = useRef(false);
  const panes = useExplorerStore((state) => state.panes);
  const explorerSplit = useExplorerStore((state) => state.split);
  const activePaneId = useExplorerStore((state) => state.activePaneId);
  // Two fixed slots keep their hooks and DOM refs attached to the same pane
  // when focus changes or a split places the new pane before the old one.
  const primary = useExplorerPane("primary", dragActive);
  const secondary = useExplorerPane("secondary", dragActive);
  const explorers = { primary, secondary };
  const explorer = explorers[activePaneId];
  const {
    library,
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
    request,
    preferences,
    random,
    imports,
    reshuffle,
    sources,
    assets,
    items,
    total,
    selected,
    setSelected,
    selectionState,
    selectionStore,
    selection,
    hasSelection,
    pendingSelection,
    selectedAt,
    selectAsset,
    pointerAims,
    hoveredTile,
    useFolderPick,
  } = explorer;
  const { source, includeSubfolders, collection, tag, libraryView } =
    library.location;
  function showView(view: typeof libraryView) {
    closePreviewForNavigation();
    library.showView(view);
  }
  // Moving selection within the explorer leaves the open reader in place.
  const [preview, setPreview] = useState<Asset | null>(null);
  const [overlay, setOverlay] = useState<Asset | null>(null);
  const [previewOwner, setPreviewOwner] = useState<Pick<
    ExplorerPaneModel,
    "id" | "selectionStore"
  > | null>(null);
  const previewPane =
    previewOwner &&
    explorers[previewOwner.id].selectionStore === previewOwner.selectionStore
      ? explorers[previewOwner.id]
      : null;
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
  useEffect(() => registerExitReader(readerHandle), []);
  const openingViewer = useRef(false);
  const [savingPaneLayout, setSavingPaneLayout] = useState(false);
  const { paneLayout, explorerPosition } = useSettings((state) => state.saved);
  const [annotationTarget, setAnnotationTarget] =
    useState<AnnotationTarget | null>(null);
  const activePreview = overlay ?? preview;
  const annotationJump =
    activePreview?.id === annotationTarget?.assetId ? annotationTarget : null;
  const audio = useAudioQueue(explorers, items);
  const plugins = useEnabledPlugins();
  // A format added by a plugin may come with its own viewer page.
  const viewer =
    preview && annotationTarget?.assetId !== preview.id
      ? pluginViewer(plugins, preview)
      : null;
  const inlinePreview = preview;
  const splitView = !!inlinePreview && paneLayout === "four";
  const newFolderAction = useCreateExplorerFolder(!!inlinePreview && !splitView);
  function closePreviewForNavigation() {
    closeOverlay();
    if (!splitView) closePreview();
  }
  const focusList = () =>
    explorers[useExplorerStore.getState().activePaneId].focusList();
  function focusPane(id: ExplorerPaneId) {
    requestAnimationFrame(() => {
      const pane = explorers[id];
      const canvas = pane.canvas.current?.element();
      const element = canvas?.getClientRects().length
        ? canvas
        : pane.root.current;
      element?.focus({ preventScroll: true });
    });
  }
  const lastScope = useRef({ id: activePaneId, scope });
  const resetPreviewForScope = useEffectEvent(closePreviewForNavigation);
  useEffect(() => {
    setContext(null);
    if (
      lastScope.current.id === activePaneId &&
      lastScope.current.scope !== scope
    )
      resetPreviewForScope();
    lastScope.current = { id: activePaneId, scope };
  }, [activePaneId, scope]);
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
  function openFolder(path: string, recursive?: boolean) {
    closePreviewForNavigation();
    explorer.openFolder(path, recursive);
  }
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
  function markOpened({ id }: Asset, pane: ExplorerPaneModel) {
    void invoke("mark_used", { id })
      .then(() => invoke("get_asset", { id }))
      .then(({ used_ms }) => {
        pane.setSelected((current) =>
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
  const prepareDrop = useOperationPlanner(setDropPlan);
  const fileClipboard = useFileClipboard(setDropPlan, () => clipboardCapture.current?.());
  function clipboardSelection(pane: ExplorerPaneModel): ClipboardSource | null {
    const folder = pane.useFolderPick.getState().path;
    if (folder) return { folder };
    return pane.hasSelection && !pane.pendingSelection ? { selection: pane.selection } : null;
  }
  const summary = useQuery({
    queryKey: queryKeys.selectionSummary(selection),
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
    selectionStore,
    notify,
    previewAsset,
    setError,
    closeViewer: () => setPreview(null),
  });
  const selectedCount =
    hasSelection && !pendingSelection ? (summary.data?.count ?? 0) : 0;
  const drag = useLibraryDrag({
    explorers,
    selectedCount,
    dragActive,
    prepareDrop,
    setDropMessage,
    closePreviewForNavigation,
    focusPane,
  });
  const single = useQuery({
    queryKey: queryKeys.singleAsset(summary.data?.first_id),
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
  function fileContext(
    event: React.MouseEvent,
    asset: Asset,
    index: number,
    pane: ExplorerPaneModel,
  ) {
    if (isUnregistered(asset.id)) {
      setContext(null);
      setExternalMenu({ asset, ...menuPoint(event) });
      return;
    }
    const target = fileTarget(event, asset, index, pane, selectedCount);
    if (target) setContext(target);
  }
  function folderContext(
    event: React.MouseEvent,
    path: string,
    controls?: FolderControls,
  ) {
    setContext({ kind: "folder", path, controls, ...menuPoint(event) });
  }

  function previewAsset(asset: Asset, pane = explorer) {
    if (isUnregistered(asset.id)) {
      void openRecent(asset);
      return;
    }
    pane.setSelected(asset);
    showPreview(asset, undefined, pane);
  }
  function showPreview(
    asset: Asset,
    annotation?: AnnotationTarget,
    pane = explorer,
  ) {
    if (isUnregistered(asset.id)) {
      void openRecent(asset);
      return;
    }
    setPreviewEdge(null);
    markOpened(asset, pane);
    if (asset.kind === "audio") {
      closeOverlay();
      audio.play(asset, pane);
      return;
    }
    setPreviewOwner({ id: pane.id, selectionStore: pane.selectionStore });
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
    void qc.invalidateQueries({ queryKey: queryKeys.jobs() });
    return jobId;
  };
  async function register(paths: string[], collectionId?: string) {
    setBusy(true);
    try {
      await invoke("register_sources", { paths, collectionId });
      await qc.invalidateQueries();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const planningExternalDrop = useRef(false);
  useExternalFileDrop(
    () =>
      drag.outbound.current ||
      busy ||
      planningExternalDrop.current ||
      isDialogOpen(),
    async (paths, target) => {
      if (!("directory" in target)) {
        await register(paths, target.collectionId);
        return;
      }
      planningExternalDrop.current = true;
      try {
        await prepareDrop({
          kind: "move_paths",
          paths,
          directory: target.directory,
        });
      } finally {
        planningExternalDrop.current = false;
      }
    },
  );
  const previewItems = previewPane?.items ?? emptyAssets;
  useEffect(() => {
    function refresh(current: Asset | null) {
      if (!current) return current;
      const fresh = previewItems.find((asset) => asset.id === current.id);
      return fresh && JSON.stringify(fresh) !== JSON.stringify(current)
        ? fresh
        : current;
    }
    setPreview(refresh);
    setOverlay(refresh);
  }, [previewItems]);

  /** Space and Enter: the sounding file pauses and resumes. */
  function keyPreview(asset: Asset) {
    const controls = useAudio.getState().controls;
    if (
      asset.kind === "audio" &&
      audio.playing?.asset.id === asset.id &&
      controls
    )
      controls.toggle();
    else showPreview(asset);
    if (asset.kind === "audio") useAudio.setState({ keyed: true });
  }

  const previewIndex = previewItems.findIndex(
    (a) => a.id === activePreview?.id,
  );
  const previewTotal = previewPane?.total ?? 0;
  function nextPreviewIndex(from: number, direction: number) {
    let index = from + direction;
    // Inline media navigation leaves audio to the player.
    while (!overlay && previewItems[index]?.kind === "audio")
      index += direction;
    return index;
  }
  function navigatePreview(delta: number) {
    if (!previewPane) return;
    const next = nextPreviewIndex(previewIndex, delta);
    if (next >= 0 && next < previewItems.length) {
      openPreviewAt(previewPane, previewItems[next], next);
    } else if (next >= previewItems.length && next < previewTotal) {
      // The next file is on a page that has not been loaded yet.
      setPreviewEdge(next);
      previewPane.loadMore();
    }
  }
  function openPreviewAt(pane: ExplorerPaneModel, asset: Asset, index: number) {
    if (isUnregistered(asset.id)) {
      void openRecent(asset);
      return;
    }
    const multiple =
      pane.id === activePaneId
        ? selectedCount > 1
        : pane.selection.kind === "query" || pane.selection.ids.length > 1;
    if (multiple) pane.setSelected(asset);
    else pane.selectAsset(asset, index);
    showPreview(asset, undefined, pane);
  }
  useEffect(() => {
    if (previewEdge === null) return;
    if (!previewPane || previewPane.assets.isError) {
      setPreviewEdge(null);
      if (overlay) closeOverlay();
      return;
    }
    const index = nextPreviewIndex(previewEdge - 1, 1);
    const asset = previewItems[index];
    if (asset) {
      openPreviewAt(previewPane, asset, index);
      setPreviewEdge(null);
    } else if (
      !previewPane.assets.hasNextPage &&
      !previewPane.assets.isFetching
    )
      setPreviewEdge(null);
    else if (index > previewEdge) {
      setPreviewEdge(index);
      previewPane.loadMore();
    }
  }, [
    previewEdge,
    previewItems,
    previewPane?.selectionStore,
    previewPane?.assets.isError,
    previewPane?.assets.hasNextPage,
    previewPane?.assets.isFetching,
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
      nextPreviewIndex(previewIndex, 1) < previewTotal,
  };
  const trashAction = useTrashActions({
    qc,
    clearSelection: () => {
      selectionStore.getState().clear();
      setSelected(null);
    },
    notify,
    setError,
    setConfirm,
  });
  const hasUndo = useLibraryUndo((state) => state.actions.length > 0);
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
    previewFocus: explorer.focused,
    showPreview: keyPreview,
    closeReader,
    dragActive,
    openPalette,
    focusSearch,
    undo: () => undoLibrary(),
    rate,
    onSelectAll: () => selectionStore.getState().all(scope, request),
    getPickedFolder: () => useFolderPick.getState().path,
    createFolder: () => runMenuAction(newFolderAction(explorer), setError),
    fileClipboard: (action) =>
      void fileClipboard.run(action, clipboardSelection(explorer), library.location)
        .catch((error) => setError(String(error))),
    createFolderNeedsListFocus: paneLayout === "four" || !!explorerSplit,
    paneElement: explorer.root,
    canvasElement: () => explorer.canvas.current?.element() ?? null,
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
  return (
    <DragDropProvider
      sensors={organizerSensors}
      onBeforeDragStart={(event) => {
        const data = event.operation.source?.data as DragSource | undefined;
        if (
          (data?.kind === "asset" && explorers[data.paneId].pendingSelection) ||
          busy ||
          isDialogOpen()
        )
          event.preventDefault();
      }}
      onDragStart={(event, manager) => drag.start(event, manager)}
      onDragEnd={(event) => void drag.end(event)}
    >
      <div
        className="app"
        data-inspector={inspectorVisible ? "open" : "closed"}
        data-inspector-drawer={compactInspector || undefined}
        style={
          {
            "--sidebar-width": `${globalPreferences.leftWidth}px`,
            "--inspector-width": `${globalPreferences.rightWidth}px`,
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
          onFocusList={() =>
            explorers[useExplorerStore.getState().activePaneId].focusList({
              preventScroll: true,
            })
          }
          onError={setError}
        />
        <ColumnResizer side="left" />
        <main
          data-explorer-position={splitView ? explorerPosition : undefined}
          style={
            splitView
              ? ({
                  "--explorer-fr": `${globalPreferences.explorerShare}fr`,
                  "--reader-fr": `${100 - globalPreferences.explorerShare}fr`,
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
            preferences={preferences}
            onGoUp={goUp}
            busy={busy}
            filterBarOpen={filterBarOpen}
            activeFilters={activeFilterRows.length}
            onToggleFilterBar={() => setFilterBarOpen(!filterBarOpen)}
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
            onSelectAll={() => selectionStore.getState().all(scope, request)}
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
          <div
            className="explorer-group"
            hidden={!!inlinePreview && !splitView}
            data-split-direction={explorerSplit?.direction}
            style={
              explorerSplit
                ? ({
                    "--pane-first": `${explorerSplit.share}fr`,
                    "--pane-second": `${100 - explorerSplit.share}fr`,
                  } as React.CSSProperties)
                : undefined
            }
          >
            {panes.map(({ id }, index) => {
              const pane = explorers[id];
              const active = id === activePaneId;
              return (
                <Fragment key={id}>
                  {index === 1 && explorerSplit && (
                    <ColumnResizer
                      side="panes"
                      direction={explorerSplit.direction}
                      share={explorerSplit.share}
                      onShareChange={useExplorerStore.getState().resize}
                    />
                  )}
                  <ExplorerPane
                    paneId={id}
                    pane={pane}
                    active={active}
                    split={!!explorerSplit}
                    draggingLocation={drag.draggingLocation}
                    hidden={!!inlinePreview && !splitView}
                    busy={busy && active}
                    duplicates={active ? duplicates : null}
                    dropMessage={active ? dropMessage : ""}
                    onClose={() => {
                      const remaining = useExplorerStore
                        .getState()
                        .closePane(id);
                      if (remaining) focusPane(remaining);
                    }}
                    onConfirm={setConfirm}
                    onCloseDuplicates={() => setDuplicates(null)}
                    onInspectDuplicate={async (id) => {
                      const asset = await invoke("get_asset", { id });
                      pane.selectAsset(
                        asset,
                        Math.max(
                          0,
                          pane.items.findIndex((item) => item.id === id),
                        ),
                      );
                      showPreview(asset, undefined, pane);
                      setDuplicates(null);
                    }}
                    onChooseFolder={() => void choose(true)}
                    onOpenFolder={(path, recursive) => {
                      closePreviewForNavigation();
                      pane.openFolder(path, recursive);
                    }}
                    onOpenCollection={(collection) => {
                      closePreviewForNavigation();
                      pane.library.openCollection(collection);
                    }}
                    onCollectionContext={(event, collection) =>
                      setContext({
                        kind: "collection",
                        collection,
                        ...menuPoint(event),
                      })
                    }
                    onEmptyContext={(event) =>
                      setContext({
                        kind: "explorer",
                        title: locationTitle(pane.library.location),
                        action: newFolderAction(pane),
                        ...menuPoint(event),
                      })
                    }
                    onFolderContext={folderContext}
                    onFolderRenamed={followFolderRename}
                    onFileContext={(event, asset, index) =>
                      fileContext(event, asset, index, pane)
                    }
                    onPreview={(asset) => previewAsset(asset, pane)}
                    jobs={jobData}
                    thumbnailFailures={thumbnailFailures}
                    onRetryThumbnail={retryThumbnail}
                  />
                </Fragment>
              );
            })}
          </div>
          {splitView && (
            <ColumnResizer side="explorer" position={explorerPosition} />
          )}
          {inlinePreview && (
            <ReaderPane
              asset={inlinePreview}
              splitView={splitView}
              overlayOpen={!!overlay}
              viewer={viewer}
              readerHandle={readerHandle}
              readerActions={readerActions}
              annotationTarget={annotationJump}
              mediaNavigation={mediaNavigation}
              onCloseReader={closeReader}
              onClosePreview={closePreview}
              onOpenAsset={previewAsset}
            />
          )}
          {audio.playing && (
            <AudioPlayer
              key={`${audio.playing.asset.id}-${audio.playing.serial}`}
              asset={audio.playing.asset}
              canPrevious={audio.canPrevious}
              canNext={audio.canNext}
              onPrevious={() => audio.navigate(-1)}
              onNext={(wrap) => audio.navigate(1, wrap)}
              onLocate={audio.locate}
              onClose={audio.close}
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
            setFilterRows([
              ...filterRows.filter((row) => row.field !== "color"),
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
          onOperationCompleted={fileClipboard.completed}
          onPreview={previewAsset}
          onAssetChanged={setSelected}
          onRate={rate}
          onSelectIds={(ids) => {
            if (
              selectionStore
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
        clipboardActions={(target) =>
          fileClipboard.menu(
            target.kind === "file"
              ? { selection: target.selection }
              : target.kind === "folder"
                ? { folder: target.path }
                : target.kind === "explorer"
                  ? clipboardSelection(explorer)
                  : null,
            library.location,
          )
        }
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
                actions: paletteActions({
                  newFolder: newFolderAction(explorer),
                  focusSearch,
                  hasUndo,
                  toggleInspector,
                  focusInspector,
                  selectedCount,
                  singleAsset,
                  canRate: hasSelection && !pendingSelection && !inTrash,
                  rate,
                  clipboardCapture,
                  screenshotCapture,
                  busy,
                  choose,
                  rescan,
                  findDuplicates: () =>
                    whileBusy(() => invoke("find_duplicates")),
                  showView,
                }),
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
          for (const { id } of panes)
            explorers[id].setSelected((current) =>
              current?.id === asset.id ? asset : current,
            );
          if (preview?.id === asset.id) setPreview(asset);
          if (overlay?.id === asset.id) setOverlay(asset);
        }}
        onFolderRenamed={followFolderRename}
      />
      {externalQueue[0] && <ExternalViewer
        key={externalQueue[0].id}
        asset={externalQueue[0]}
        onClose={(id) => setExternalQueue((queue) =>
          queue[0]?.id === id ? queue.slice(1) : queue
        )}
        onImported={(asset) => {
          const importedId = externalQueue[0].id;
          setExternalQueue((queue) => queue.map((item) => item.id === importedId ? asset : item));
        }}
      />}
      {externalMenu && <ContextMenu
        x={externalMenu.x} y={externalMenu.y} title={externalMenu.asset.name}
        onClose={() => setExternalMenu(null)} onError={setError}
        groups={[[
          { id: "open", label: "開く", disabled: externalMenu.asset.missing,
            run: () => openRecent(externalMenu.asset) },
          { id: "window", label: "別ウインドウで開く", disabled: externalMenu.asset.missing,
            run: () => openRecent(externalMenu.asset, true) },
          { id: "copy", label: "コピー", disabled: externalMenu.asset.missing,
            run: () => invoke("external_file_action", { id: externalMenu.asset.id, reveal: false }) },
          { id: "reveal", label: "エクスプローラーで表示", disabled: externalMenu.asset.missing,
            run: () => invoke("external_file_action", { id: externalMenu.asset.id, reveal: true }) },
          { id: "import", label: "インポート", disabled: externalMenu.asset.missing,
            run: async () => {
              const asset = await invoke("import_external", { id: externalMenu.asset.id });
              setExternalQueue((queue) => [...queue, asset]);
            } },
          { id: "forget", label: "最近使用から削除",
            run: async () => {
              await invoke("forget_external", { id: externalMenu.asset.id });
              await qc.invalidateQueries();
            } },
        ]]}
      />}
      <ToastStack />
      {trashMenu && (
        <TrashMenu
          x={trashMenu.x}
          y={trashMenu.y}
          onClose={() => setTrashMenu(null)}
          onConfirm={setConfirm}
          clearSelection={() => selectionStore.getState().clear()}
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
        <div className="organizer-drag-overlay">{drag.dragName}</div>
      </DragOverlay>
    </DragDropProvider>
  );
}
