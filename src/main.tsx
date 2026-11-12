import React, {
  lazy,
  Suspense,
  useState,
  useRef,
  useEffect,
  useMemo,
  useCallback,
} from "react";
import { createRoot } from "react-dom/client";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { AssetCanvas, type AssetCanvasHandle } from "./AssetCanvas";
import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import "./style.css";
import "./library-theme.css";
import {
  ContextActions,
  type ContextTarget,
  type FileAction,
} from "./ContextActions";
import { AudioPlayer } from "./AudioPlayer";
import { WindowControls } from "./WindowControls";
import { Icon } from "./Icon";
import { useLocationHistory } from "./useLocationHistory";
import type { Asset } from "./generated/Asset";
import type { Page } from "./generated/Page";
import type { Filter } from "./generated/Filter";
import type { Sort } from "./generated/Sort";
import type { Collection } from "./generated/Collection";
import { DuplicateResults } from "./DuplicateResults";
import { CollectionPanel } from "./Collections";
import { AssetCollections } from "./AssetCollections";
import { Subfolders } from "./Subfolders";
import { MultiInspector } from "./MultiInspector";
import { FilterEditor, emptyFilter } from "./Filters";
import { JobsPanel } from "./Jobs";
import { FileOperations } from "./Operations";
import { Preview } from "./Preview";
import { CacheSettings } from "./CacheSettings";
import { CollectorPanel, CollectorSources } from "./Collector";
import { ClipboardCapture } from "./ClipboardCapture";
import { ScreenshotCapture } from "./ScreenshotCapture";
import {
  useSelectionStore,
  usePreferences,
  initializePreferences,
  usePreferenceStatus,
} from "./store";
import { isSelected } from "./selectionState";
import { LinkReviews } from "./LinkReviews";
import { ColumnResizer } from "./ColumnResizer";
import { FolderTree, TagList } from "./Navigation";
import {
  DragDropProvider,
  DragOverlay,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/react";
import { organizerSensors, type DropTarget } from "./Dragging";
import { AssetTile } from "./AssetTile";
import type { OperationPlan } from "./generated/OperationPlan";
import type { Selection } from "./generated/Selection";
import type { SelectionSummary } from "./generated/SelectionSummary";
import type { SearchRequest } from "./generated/SearchRequest";
import type { Source } from "./generated/Source";
import { resolveSourceSelection, type SourceAnchor } from "./sourceSelection";
import { recordRender } from "./measurement";
const FontReader = lazy(() => import("./FontReader"));
const PdfReader = lazy(() => import("./PdfReader"));
const emptyIds: Selection = { kind: "ids", ids: [] };
const client = new QueryClient();
function App() {
  useEffect(() => {
    const dismiss = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      const target = event.target;
      if (
        event instanceof PointerEvent &&
        target instanceof Element &&
        target.closest('[role="dialog"]')
      )
        return;
      for (const menu of document.querySelectorAll<HTMLDetailsElement>(
        ".library-menu[open], .view-menu[open], .filter-menu[open], .library-tools[open], .membership-picker[open]",
      )) {
        if (
          event instanceof KeyboardEvent ||
          (target instanceof Node && !menu.contains(target))
        )
          menu.open = false;
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, []);
  recordRender("app");
  const preferenceError = usePreferenceStatus((state) => state.error);
  const qc = useQueryClient();
  useEffect(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    listen("collector-updated", () => {
      for (const key of [
        "assets",
        "collector",
        "collectorSources",
        "folders",
        "tags",
      ])
        void qc.invalidateQueries({ queryKey: [key] });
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
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [libraryView, setLibraryView] = useState<
    "all" | "untagged" | "missing"
  >("all");
  const [source, setSource] = useState<string | null>(null);
  const [includeSubfolders, setIncludeSubfolders] = useState(false);
  const [context, setContext] = useState<ContextTarget | null>(null);
  const [contextFileAction, setContextFileAction] = useState<FileAction | null>(
    null,
  );
  const closeContext = useCallback(() => setContext(null), []);
  const sourceAnchor = useRef<SourceAnchor | null>(null);
  const [tag, setTag] = useState<string | null>(null);
  const [collection, setCollection] = useState<Collection | null>(null);
  const [advanced, setAdvanced] = useState(emptyFilter);
  const preferences = usePreferences();
  const { sort, descending, size } = preferences;
  const setSort = (sort: Sort) => preferences.set({ sort });
  const setDescending = (descending: boolean) =>
    preferences.set({ descending });
  const setSize = (size: number) => preferences.set({ size });
  const selectionState = useSelectionStore();
  const [duplicates, setDuplicates] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const navigation = useLocationHistory(
    { source, collection, tag, libraryView, includeSubfolders },
    JSON.stringify([
      source,
      collection?.id,
      tag,
      libraryView,
      includeSubfolders,
    ]),
    (location) => {
      setIncludeSubfolders(location.includeSubfolders);
      setLibraryView(location.libraryView);
      setSource(location.source);
      setCollection(location.collection);
      setTag(location.tag);
      setPage(0);
    },
  );
  const [selected, setSelected] = useState<Asset | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [playingAudio, setPlayingAudio] = useState<{
    asset: Asset;
    serial: number;
  } | null>(null);
  const audioQueue = useRef<Asset[]>([]);
  const audioSerial = useRef(0);
  const inlinePreview =
    previewOpen &&
    selected &&
    (selected.kind === "font" || /\.pdf$/i.test(selected.path))
      ? selected
      : null;
  function openFolder(path: string, recursive = false) {
    setIncludeSubfolders(recursive);
    setPreviewOpen(false);
    setSource(path);
    setCollection(null);
    setTag(null);
    setLibraryView("all");
    setPage(0);
  }
  const [previewEdge, setPreviewEdge] = useState<{
    page: number;
    last: boolean;
  } | null>(null);
  const [gridTarget, setGridTarget] = useState<{
    index: number;
    toggle: boolean;
    range: boolean;
    focusOnly: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dropMessage, setDropMessage] = useState("");
  const [dropPlan, setDropPlan] = useState<OperationPlan | null>(null);
  const dragActive = useRef(false);
  const dragSelection = useRef<Selection | null>(null);
  const [dragName, setDragName] = useState("");
  const canvas = useRef<AssetCanvasHandle>(null);
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(text);
      setPage(0);
    }, 180);
    return () => clearTimeout(t);
  }, [text]);
  const filter: Filter = {
    kind: "all",
    rules: [
      { kind: "text", value: search },
      advanced,
      ...(libraryView === "untagged"
        ? [{ kind: "tag", value: "" } as Filter]
        : libraryView === "missing"
          ? [{ kind: "missing", value: true } as Filter]
          : []),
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
  const scope = JSON.stringify({ filter, sort, descending });
  const request: SearchRequest = { filter, sort, descending, offset: 0 };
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
      selectedCount === 1 &&
      !!summary.data?.first_id &&
      summary.data.first_id !== selected?.id,
  });
  const singleAsset =
    selectedCount === 1
      ? selected?.id === summary.data?.first_id
        ? selected
        : (single.data ?? null)
      : null;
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
    controls?: import("./ContextActions").FolderControls,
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
  const assets = useQuery({
    queryKey: ["assets", filter, page, sort, descending],
    queryFn: () =>
      invoke("search_assets", {
        request: { filter, offset: page * 256, sort, descending },
      }),
  });
  const sources = useQuery({
    queryKey: ["sources"],
    queryFn: () => invoke("sources"),
  });
  useEffect(() => {
    const next = resolveSourceSelection(
      source,
      sourceAnchor.current,
      sources.data ?? [],
    );
    sourceAnchor.current = next.anchor;
    if (next.path !== source) {
      setSource(next.path);
      setPage(0);
    }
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
        if (e.payload.type === "drop") void register(e.payload.paths);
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
  const items = assets.data?.items ?? [];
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
    if (index < 0 || index >= (assets.data?.total ?? 0)) return;
    if (Math.floor(index / 256) !== page) {
      setGridTarget({ index, ...modifiers });
      setPage(Math.floor(index / 256));
      return;
    }
    const asset = items[index % 256];
    if (!asset) return;
    if (modifiers.focusOnly) setSelected(asset);
    else selectAsset(asset, index, modifiers);
    canvas.current?.focusItem(index % 256, asset.id);
  }
  useEffect(() => {
    if (!gridTarget) return;
    if (assets.isError) {
      setGridTarget(null);
      return;
    }
    if (
      assets.isSuccess &&
      Math.floor(gridTarget.index / 256) === page &&
      items.length
    ) {
      focusGrid(gridTarget.index, gridTarget);
      setGridTarget(null);
    }
  }, [gridTarget, page, assets.data, assets.isError]);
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
      selectAsset(selected, page * 256 + selectedIndex, { toggle: true });
      return;
    }
    const steps: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
    };
    let target: number;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const delta = e.key === "ArrowUp" ? -1 : 1;
      target =
        page * 256 +
        (selectedIndex < 0
          ? 0
          : (canvas.current?.verticalNeighbor(selectedIndex, delta) ??
            selectedIndex + delta));
    } else if (e.key in steps)
      target =
        selectedIndex < 0
          ? page * 256
          : page * 256 + selectedIndex + steps[e.key];
    else if (e.key === "Home") target = toggle ? 0 : page * 256;
    else if (e.key === "End")
      target = toggle
        ? (assets.data?.total ?? 1) - 1
        : page * 256 + items.length - 1;
    else return;
    e.preventDefault();
    e.stopPropagation();
    focusGrid(target, {
      toggle,
      range: e.shiftKey,
      focusOnly: toggle && !e.shiftKey,
    });
  }
  function navigatePreview(delta: number) {
    const next = selectedIndex + delta;
    if (next >= 0 && next < items.length) {
      if (selectedCount <= 1) selectAsset(items[next], page * 256 + next);
      else setSelected(items[next]);
      return;
    }
    const target = page + delta;
    if (target >= 0 && target * 256 < (assets.data?.total ?? 0)) {
      setPreviewEdge({ page: target, last: delta < 0 });
      setPage(target);
    }
  }
  useEffect(() => {
    if (!previewEdge) return;
    if (assets.isError) {
      setPreviewEdge(null);
      setPreviewOpen(false);
      return;
    }
    if (page === previewEdge.page && assets.isSuccess && items.length) {
      const index = previewEdge.last ? items.length - 1 : 0;
      if (selectedCount <= 1) selectAsset(items[index], page * 256 + index);
      else setSelected(items[index]);
      setPreviewEdge(null);
    }
  }, [previewEdge, page, assets.data, assets.isError]);
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (
        (previewOpen &&
          selected &&
          (selected.kind === "font" || /\.pdf$/i.test(selected.path))) ||
        e.isComposing ||
        dragActive.current ||
        e.defaultPrevented ||
        document.querySelector('[role="dialog"]')
      )
        return;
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
      if (selected && (e.code === "Space" || e.key === "Enter")) {
        e.preventDefault();
        setPreviewOpen(true);
      }
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  }, [selected, scope, previewOpen]);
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
                "png",
                "apng",
                "ttf",
                "otf",
                "mp3",
                "wav",
                "flac",
                "m4a",
                "ogg",
                "opus",
                "aac",
                "aif",
                "aiff",
                "wma",
                "jpg",
                "jpeg",
                "webp",
                "gif",
                "bmp",
                "tif",
                "tiff",
                "svg",
                "ico",
                "psd",
                "avif",
                "pdf",
                "mp4",
                "m4v",
                "mov",
                "webm",
                "mkv",
                "avi",
                "wmv",
                "mpg",
                "mpeg",
                "flv",
              ],
            },
          ],
    });
    if (result) await register(Array.isArray(result) ? result : [result]);
  }
  function dragStart(event: DragStartEvent) {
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
  }
  async function dragEnd(event: DragEndEvent) {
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
          ? "コレクションに追加しました"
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
      onDragStart={dragStart}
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
        <aside className="sidebar" onClickCapture={() => setPreviewOpen(false)}>
          <div className="sidebar-topbar" data-tauri-drag-region="deep">
            <span>ライブラリ</span>
            <button
              aria-label="参照フォルダを追加"
              title="フォルダを追加"
              onClick={() => choose(true)}
            >
              <Icon name="plus" />
            </button>
            <button
              aria-label="フォルダを再走査"
              title="再走査"
              disabled={busy}
              onClick={() =>
                void invoke("rescan")
                  .then(() => qc.invalidateQueries())
                  .catch((e) => setError(String(e)))
              }
            >
              <Icon name="refresh" />
            </button>
          </div>
          <h1>
            <span className="brand-mark">
              <Icon name="library" />
            </span>
            EagleClone
          </h1>

          <button
            className={
              !source && !collection && !tag && libraryView === "all"
                ? "active"
                : ""
            }
            onClick={() => {
              setLibraryView("all");
              setSource(null);
              setCollection(null);
              setTag(null);
              setPage(0);
            }}
          >
            <Icon name="library" />
            すべてのファイル
            <small className="nav-count">
              {!source && !collection && !tag
                ? assets.data?.total.toLocaleString()
                : ""}
            </small>
          </button>
          <button
            className={libraryView === "untagged" ? "active" : ""}
            onClick={() => {
              setLibraryView("untagged");
              setSource(null);
              setCollection(null);
              setTag(null);
              setPage(0);
            }}
          >
            <Icon name="tag" />
            タグなし
          </button>
          <button
            className={libraryView === "missing" ? "active" : ""}
            onClick={() => {
              setLibraryView("missing");
              setSource(null);
              setCollection(null);
              setTag(null);
              setPage(0);
            }}
          >
            <Icon name="missing" />
            リンク切れ
          </button>
          <span className="eyebrow folder-heading">
            フォルダ <small>{sources.data?.length ?? 0}</small>
          </span>
          <FolderTree
            roots={sources.data ?? []}
            active={source}
            onSelect={openFolder}
            onContextMenu={folderContext}
          />
          <button className="sidebar-add" onClick={() => choose(true)}>
            <Icon name="plus" />
            フォルダを追加
          </button>
          <CollectionPanel
            active={collection?.id ?? null}
            onSelect={(c) => {
              setLibraryView("all");
              setTag(null);
              setCollection(c);
              setSource(null);
              setPage(0);
            }}
            onContextMenu={(event, c) =>
              setContext({
                kind: "collection",
                collection: c,
                ...menuPoint(event),
              })
            }
            currentFilter={filter}
            selection={selection}
            selectedCount={selectedCount}
            onError={setError}
          />
          <TagList
            active={tag}
            onSelect={(value) => {
              setLibraryView("all");
              setTag(value);
              setPage(0);
            }}
          />
          <div className="foot">
            <JobsPanel onError={setError} onDuplicates={setDuplicates} />
            <details className="library-tools">
              <summary>
                <Icon name="settings" />
                収集と設定
              </summary>
              <div className="library-tools-content">
                <ClipboardCapture />
                <ScreenshotCapture />
                <CollectorPanel onError={setError} />
                <CacheSettings />
              </div>
            </details>
          </div>
        </aside>
        <ColumnResizer side="left" />
        <main>
          <header className="library-header" data-tauri-drag-region="deep">
            {inlinePreview ? (
              <>
                <button
                  className="header-icon"
                  aria-label="フォルダの一覧に戻る"
                  title="一覧に戻る（Esc）"
                  onClick={() => setPreviewOpen(false)}
                >
                  <Icon name="back" />
                </button>
                <div className="pdf-location-title">{inlinePreview.name}</div>
                <span className="toolbar-spacer" />
                <small>Escで一覧に戻る</small>
              </>
            ) : (
              <>
                <nav className="location-history" aria-label="閲覧履歴">
                  <button
                    aria-label="前の場所に戻る"
                    title="戻る"
                    disabled={!navigation.canBack}
                    onClick={() => navigation.go(-1)}
                  >
                    <Icon name="back" />
                  </button>
                  <button
                    aria-label="次の場所に進む"
                    title="進む"
                    disabled={!navigation.canForward}
                    onClick={() => navigation.go(1)}
                  >
                    <Icon name="chevron" />
                  </button>
                </nav>
                <div
                  className="location-title"
                  title={
                    collection?.name ?? source ?? tag ?? "すべてのファイル"
                  }
                >
                  <strong>
                    {collection?.name ??
                      (source
                        ? source.split(/[\\/]/).at(-1)
                        : tag
                          ? "# " + tag
                          : libraryView === "untagged"
                            ? "タグなし"
                            : libraryView === "missing"
                              ? "リンク切れ"
                              : "すべてのファイル")}
                  </strong>
                  <small>{assets.data?.total.toLocaleString() ?? "—"}</small>
                </div>
                <div
                  className="thumbnail-control"
                  data-tauri-drag-region="false"
                  title="サムネイルサイズ"
                >
                  <input
                    aria-label="サムネイルサイズ"
                    type="range"
                    min="100"
                    max="280"
                    value={size}
                    onChange={(e) => setSize(Number(e.target.value))}
                  />
                </div>
                <span className="toolbar-spacer" />
                <div className="header-actions" data-tauri-drag-region="false">
                  <button
                    className="header-icon"
                    aria-label="ファイルを登録"
                    title="ファイルを登録"
                    disabled={busy}
                    onClick={() => choose(false)}
                  >
                    <Icon name="plus" />
                  </button>
                  <details className="library-menu">
                    <summary
                      aria-label="ライブラリの操作"
                      title="ライブラリの操作"
                    >
                      <Icon name="more" />
                    </summary>
                    <div
                      className="library-menu-content"
                      data-tauri-drag-region="false"
                      onClick={(event) => {
                        if ((event.target as Element).closest("button"))
                          event.currentTarget.closest("details")!.open = false;
                      }}
                    >
                      <button
                        onClick={() =>
                          useSelectionStore.getState().all(scope, request)
                        }
                        disabled={!assets.data?.total}
                      >
                        検索結果を全選択
                      </button>
                      <button
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await invoke("find_duplicates");
                          } catch (e) {
                            setError(String(e));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        重複を調べる
                      </button>
                      <button
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await invoke("rescan");
                            await qc.invalidateQueries();
                          } catch (e) {
                            setError(String(e));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        再走査
                      </button>
                    </div>
                  </details>

                  <details className="view-menu">
                    <summary aria-label="表示と並べ替え" title="表示と並べ替え">
                      <Icon name={preferences.view} />
                    </summary>
                    <div
                      className="view-menu-content"
                      data-tauri-drag-region="false"
                    >
                      <span className="menu-caption">表示形式</span>
                      <div className="view-switch">
                        {(
                          [
                            ["grid", "グリッド"],
                            ["masonry", "タイル"],
                            ["list", "リスト"],
                          ] as const
                        ).map(([view, label]) => (
                          <button
                            key={view}
                            aria-label={label}
                            title={label}
                            aria-pressed={preferences.view === view}
                            onClick={() => preferences.set({ view })}
                          >
                            <Icon name={view} />
                          </button>
                        ))}
                      </div>

                      <span className="menu-caption">並べ替え</span>
                      <div className="sort-controls">
                        <select
                          aria-label="並べ替え"
                          value={sort}
                          onChange={(e) => {
                            setSort(e.target.value as Sort);
                            setPage(0);
                          }}
                        >
                          {Object.entries({
                            name: "名前",
                            modified: "更新日時",
                            added: "登録日時",
                            size: "容量",
                            rating: "評価",
                            width: "横幅",
                            height: "高さ",
                            aspect_ratio: "縦横比",
                          }).map(([key, label]) => (
                            <option key={key} value={key}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <button
                          className="sort-direction"
                          aria-label={descending ? "降順" : "昇順"}
                          onClick={() => {
                            setDescending(!descending);
                            setPage(0);
                          }}
                        >
                          {descending ? "↓" : "↑"}
                        </button>
                      </div>
                    </div>
                  </details>
                  <details className="filter-menu">
                    <summary
                      aria-label="絞り込み"
                      title="絞り込み"
                      className={advanced.rules.length ? "has-filters" : ""}
                    >
                      <Icon name="filter" />
                    </summary>
                    <div
                      className="filter-menu-content"
                      data-tauri-drag-region="false"
                    >
                      <div className="filter-menu-heading">
                        <strong>絞り込み</strong>
                        <button
                          disabled={!advanced.rules.length}
                          onClick={() => {
                            setAdvanced(emptyFilter);
                            setPage(0);
                          }}
                        >
                          リセット
                        </button>
                      </div>
                      <FilterEditor
                        value={advanced}
                        onChange={(v) => {
                          setAdvanced(v);
                          setPage(0);
                        }}
                      />
                    </div>
                  </details>
                </div>
                <div className="library-search" data-tauri-drag-region="false">
                  <Icon name="search" />
                  <input
                    aria-label="画像を検索"
                    placeholder="検索"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                </div>
              </>
            )}
          </header>
          <div className="folder-view" hidden={!!inlinePreview}>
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
                      items.findIndex((item) => item.id === id) + page * 256,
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
                onOpen={openFolder}
                onContextMenu={folderContext}
              />
            )}
            {source && (
              <div className="folder-content-heading">
                内容 <small>({assets.data?.total ?? 0})</small>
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
                setPage(0);
              }}
              ref={canvas}
              items={items}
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
                  index={page * 256 + index}
                  column={column}
                  selected={selectedAt(a.id, page * 256 + index)}
                  disabled={pendingSelection}
                  view={preferences.view}
                  size={size}
                  imageHeight={imageHeight}
                  total={assets.data?.total ?? items.length}
                  onSelect={selectAsset}
                  onPreview={previewAsset}
                  onThumbnailError={retryThumbnail}
                  onContextMenu={fileContext}
                />
              )}
            />
            <footer>
              <span>
                {page + 1} /{" "}
                {Math.max(1, Math.ceil((assets.data?.total ?? 0) / 256))} ページ
              </span>
              <button
                disabled={page === 0}
                onClick={() => setPage((p) => p - 1)}
              >
                前へ
              </button>
              <button
                disabled={(page + 1) * 256 >= (assets.data?.total ?? 0)}
                onClick={() => setPage((p) => p + 1)}
              >
                次へ
              </button>
            </footer>
          </div>
          {inlinePreview && (
            <Suspense
              fallback={
                <div className="inline-pdf-loading">
                  プレビューを準備しています…
                </div>
              }
            >
              {inlinePreview.kind === "font" ? (
                <FontReader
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
          open={previewOpen}
          onClose={() => setPreviewOpen(false)}
          onNavigate={navigatePreview}
          canPrevious={!previewEdge && (page > 0 || selectedIndex > 0)}
          canNext={
            !previewEdge &&
            (selectedIndex < items.length - 1 ||
              (page + 1) * 256 < (assets.data?.total ?? 0))
          }
        />
        <aside className="inspector">
          <div className="inspector-heading" data-tauri-drag-region="deep">
            <span>インスペクター</span>
            <WindowControls onError={setError} />
          </div>
          <div
            className="inspector-content"
            key={`${selectionState.sequence}:${singleAsset?.id ?? "selection"}`}
          >
            {singleAsset ? (
              <Editor
                asset={singleAsset}
                onPreview={() => {
                  setSelected(singleAsset);
                  setPreviewOpen(true);
                }}
                onSave={async (a) => {
                  try {
                    await invoke("update_metadata", { ...a });
                    setSelected(await invoke("get_asset", { id: a.id }));
                    await qc.invalidateQueries({ queryKey: ["assets"] });
                    await qc.invalidateQueries({ queryKey: ["tags"] });
                    return true;
                  } catch (e) {
                    setError(String(e));
                    return false;
                  }
                }}
              />
            ) : selectedCount > 1 ? (
              <MultiInspector selection={selection} count={selectedCount} />
            ) : (
              <div className="hint">
                画像を選択すると
                <br />
                情報を確認・編集できます
              </div>
            )}
            {singleAsset && (
              <AssetCollections
                assetId={singleAsset.id}
                onSelect={(c) => {
                  setCollection(c);
                  setSource(null);
                  setTag(null);
                  setPage(0);
                }}
              />
            )}
            <CollectorSources
              assetId={singleAsset?.id ?? null}
              onError={setError}
            />
          </div>
          <details className="original-actions">
            <summary>元ファイルの操作</summary>
            <FileOperations
              externalPlan={dropPlan}
              asset={singleAsset}
              selection={selection}
              count={selectedCount}
              onChanged={setSelected}
              onError={setError}
            />
          </details>
        </aside>
      </div>
      <ContextActions
        target={context}
        onClose={closeContext}
        onPreview={previewAsset}
        onFolder={openFolder}
        onCollection={(c) => {
          setCollection(c);
          setSource(null);
          setTag(null);
          setLibraryView("all");
          setPage(0);
          setPreviewOpen(false);
        }}
        onError={setError}
        activeCollection={collection}
        source={source}
        recursive={includeSubfolders}
        fileAction={contextFileAction}
        onFileAction={setContextFileAction}
      />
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
function Editor({
  asset,
  onSave,
  onPreview,
}: {
  asset: Asset;
  onSave: (a: Asset) => Promise<boolean>;
  onPreview: () => void;
}) {
  const [a, setA] = useState(asset);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) setA(asset);
  }, [asset]);
  return (
    <form
      onChange={() => {
        dirty.current = true;
        setSaved(false);
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving) return;
        setSaving(true);
        try {
          const ok = await onSave(a);
          if (ok) dirty.current = false;
          setSaved(ok);
        } finally {
          setSaving(false);
        }
      }}
    >
      <fieldset disabled={saving} className="metadata-fields">
        {asset.thumbnail && (
          <button type="button" className="preview-trigger" onClick={onPreview}>
            <img
              className="preview"
              src={convertFileSrc(asset.thumbnail)}
              alt={a.name}
            />
            <span>
              {asset.kind === "audio"
                ? "音声を再生"
                : asset.kind === "font"
                  ? "書体をプレビュー"
                  : "拡大して見る"}
            </span>
          </button>
        )}
        <label>
          表示名
          <input
            value={a.name}
            onChange={(e) => {
              setSaved(false);
              setA({ ...a, name: e.target.value });
            }}
          />
        </label>
        <div className="rating-field" role="group" aria-label="評価">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              aria-label={`評価 ${n}`}
              aria-pressed={a.rating >= n}
              title={`${n}つ星（もう一度押すと解除）`}
              onClick={() => {
                dirty.current = true;
                setSaved(false);
                setA({ ...a, rating: a.rating === n ? 0 : n });
              }}
            >
              <Icon name="star" />
            </button>
          ))}
          <small>{a.rating ? `${a.rating} / 5` : "未評価"}</small>
        </div>
        <label>
          タグ
          <input
            placeholder="タグをカンマで区切る"
            value={a.tags}
            onChange={(e) => setA({ ...a, tags: e.target.value })}
          />
        </label>
        <label>
          メモ
          <textarea
            rows={4}
            value={a.note}
            onChange={(e) => setA({ ...a, note: e.target.value })}
          />
        </label>
        <button type="submit">
          {saving ? "保存中…" : saved ? "保存しました" : "変更を保存"}
        </button>
      </fieldset>
      <dl>
        <dt>
          {asset.kind === "audio"
            ? "長さ"
            : asset.kind === "font"
              ? "形式"
              : "サイズ"}
        </dt>
        <dd>
          {asset.kind === "font"
            ? asset.path.split(".").at(-1)?.toUpperCase()
            : asset.kind === "audio"
              ? asset.duration_ms == null
                ? "—"
                : `${Math.floor(asset.duration_ms / 60000)}:${String(Math.floor(asset.duration_ms / 1000) % 60).padStart(2, "0")}`
              : `${a.width} × ${a.height}`}
        </dd>
        <dt>容量</dt>
        <dd>{(a.size / 1024).toFixed(1)} KB</dd>
        <dt>元ファイル</dt>
        <dd className="path">{asset.path}</dd>
      </dl>
    </form>
  );
}
async function start() {
  await initializePreferences();
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>
    </React.StrictMode>,
  );
}
void start();
