import { useQuery } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import { FolderTree } from "../Navigation";
import { CollectionPanel } from "../Collections";
import { SmartFolderPanel } from "../smart/SmartFolderPanel";
import { JobsPanel } from "../Jobs";
import { ClipboardCapture } from "../ClipboardCapture";
import { ScreenshotCapture } from "../ScreenshotCapture";
import { CollectorPanel } from "../Collector";
import { CacheSettings } from "../CacheSettings";
import { PluginSettingsDialog } from "../settings/PluginSettingsDialog";
import type { FolderControls } from "../ContextActions";
import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";
import type { Selection } from "../generated/Selection";
import type { Source } from "../generated/Source";
import {
  isHome,
  viewFilters,
  type LibraryLocation,
  type LibraryView,
} from "../app/useLibraryLocation";
import { useState, type MouseEvent } from "react";
import { fixedViews, useHiddenViews, ViewsMenu } from "./ViewsMenu";
import "./sidebar.css";

/**
 * Clicking a row in the sidebar keeps the keyboard on the file list, so Space
 * and the arrow keys go on working there. Fields (search, rename) and the
 * window's drag region still take the mouse as usual.
 */
function keepFocusOnList(e: MouseEvent) {
  const target = e.target as Element;
  if (
    e.button !== 0 ||
    target.closest(
      "input,textarea,select,label,[contenteditable=true],[data-tauri-drag-region]",
    )
  )
    return;
  e.preventDefault();
  (document.activeElement as HTMLElement | null)?.blur?.();
  // The list may only appear once the click has left a reader.
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>(".canvas")
      ?.focus({ preventScroll: true }),
  );
}

/** Fixed rows in Eagle's order. "count" says what the number beside it means. */
const views: {
  view: LibraryView;
  icon:
    | "library"
    | "collection"
    | "tag"
    | "clock"
    | "shuffle"
    | "missing"
    | "trash";
  label: string;
  count: "files" | "tags" | "none";
}[] = [
  { view: "all", icon: "library", label: "すべて", count: "files" },
  {
    view: "uncategorized",
    icon: "collection",
    label: "未分類",
    count: "files",
  },
  { view: "untagged", icon: "tag", label: "タグなし", count: "files" },
  { view: "recent", icon: "clock", label: "最近使用", count: "none" },
  { view: "random", icon: "shuffle", label: "ランダム", count: "none" },
  { view: "tags", icon: "tag", label: "すべてのタグ", count: "tags" },
  { view: "missing", icon: "missing", label: "リンク切れ", count: "files" },
  { view: "trash", icon: "trash", label: "ゴミ箱", count: "files" },
];

/** Library-wide counts for the fixed rows. Keyed under "assets" so edits refresh them. */
function useViewCounts(): Partial<Record<LibraryView, number>> {
  const files = useQuery({
    queryKey: ["assets", "viewCounts"],
    queryFn: async () => {
      const counted = views.filter((v) => v.count === "files");
      const counts = await Promise.all(
        counted.map(({ view }) =>
          invoke("count_assets", {
            filter: viewFilters[view] ?? ({ kind: "all", rules: [] } as Filter),
          }),
        ),
      );
      return Object.fromEntries(
        counted.map(({ view }, i) => [view, counts[i]]),
      );
    },
    staleTime: 5_000,
  });
  const tags = useQuery({
    queryKey: ["tags"],
    queryFn: () => invoke("list_tags"),
  });
  return { ...files.data, tags: tags.data?.length };
}

export function Sidebar({
  location,
  roots,
  busy,
  selection,
  selectedCount,
  onShowView,
  onTrashContextMenu,
  onOpenFolder,
  onOpenCollection,
  onAddFolder,
  onRescan,
  onFolderContext,
  onCollectionContext,
  onDuplicates,
  onInteract,
  onError,
}: {
  location: LibraryLocation;
  roots: Source[];
  busy: boolean;
  selection: Selection;
  selectedCount: number;
  onShowView: (view: LibraryView) => void;
  /** Right-click on the ゴミ箱 row: empty it or restore everything. */
  onTrashContextMenu: (event: React.MouseEvent) => void;
  onOpenFolder: (path: string, recursive?: boolean) => void;
  onOpenCollection: (collection: Collection | null) => void;
  onAddFolder: () => void;
  onRescan: () => void;
  onFolderContext: (
    event: React.MouseEvent,
    path: string,
    controls?: FolderControls,
  ) => void;
  onCollectionContext: (
    event: React.MouseEvent,
    collection: Collection,
  ) => void;
  onDuplicates: (jobId: string) => void;
  /** Any sidebar click leaves an inline reader (PDF, font) and returns to the list. */
  onInteract: () => void;
  onError: (message: string) => void;
}) {
  const counts = useViewCounts();
  const hidden = useHiddenViews((state) => state.hidden);
  const [viewsMenu, setViewsMenu] = useState<{ x: number; y: number } | null>(
    null,
  );
  return (
    <>
      <aside
        className="sidebar"
        onClickCapture={onInteract}
        onMouseDown={keepFocusOnList}
      >
        <div className="sidebar-topbar" data-tauri-drag-region="deep">
          <span className="toolbar-spacer" />
          <button
            aria-label="参照フォルダを追加"
            title="参照元のフォルダを追加"
            onClick={onAddFolder}
          >
            <Icon name="plus" />
          </button>
          <button
            aria-label="フォルダを再走査"
            title="再走査"
            disabled={busy}
            onClick={onRescan}
          >
            <Icon name="refresh" />
          </button>
        </div>
        <h1 className="library-name">
          <span className="brand-mark">
            <Icon name="library" />
          </span>
          EagleClone
        </h1>
        <nav
          className="sidebar-views"
          aria-label="ライブラリ"
          onContextMenu={(e) => {
            // ゴミ箱 has its own menu.
            if (e.defaultPrevented) return;
            e.preventDefault();
            setViewsMenu({ x: e.clientX, y: e.clientY });
          }}
        >
          {views
            .filter(
              ({ view }) => fixedViews.has(view) || !hidden.includes(view),
            )
            .map(({ view, icon, label }) => (
              <button
                key={view}
                className={
                  (
                    view === "all"
                      ? isHome(location)
                      : location.libraryView === view
                  )
                    ? "nav-row active"
                    : "nav-row"
                }
                onClick={() => onShowView(view)}
                onContextMenu={
                  view === "trash" ? onTrashContextMenu : undefined
                }
              >
                <Icon name={icon} />
                <span>{label}</span>
                <small className="nav-count">
                  {counts[view] ? counts[view].toLocaleString() : ""}
                </small>
              </button>
            ))}
        </nav>
        <div className="sidebar-scroll">
          <SmartFolderPanel
            active={location.collection?.id ?? null}
            onSelect={onOpenCollection}
            onContextMenu={onCollectionContext}
          />
          <CollectionPanel
            active={location.collection?.id ?? null}
            onSelect={onOpenCollection}
            onContextMenu={onCollectionContext}
            selection={selection}
            selectedCount={selectedCount}
            onError={onError}
          />
          <section className="source-section" aria-label="参照元">
            <div className="section-heading">
              <span className="eyebrow folder-heading">
                参照元{roots.length ? ` (${roots.length})` : ""}
              </span>
              <button
                aria-label="参照元のフォルダを追加"
                title="参照元のフォルダを追加"
                onClick={onAddFolder}
              >
                <Icon name="plus" />
              </button>
            </div>
            {roots.length === 0 && (
              <p className="smart-folder-empty">
                ディスク上のフォルダを登録すると、中のファイルを一覧できます
              </p>
            )}
            <FolderTree
              roots={roots}
              active={location.source}
              onSelect={onOpenFolder}
              onContextMenu={onFolderContext}
            />
          </section>
        </div>
        <div className="foot">
          <JobsPanel onError={onError} onDuplicates={onDuplicates} />
          <details className="library-tools">
            <summary>
              <Icon name="settings" />
              収集と設定
            </summary>
            <div className="library-tools-content">
              <ClipboardCapture />
              <ScreenshotCapture />
              <CollectorPanel onError={onError} />
              <PluginSettingsDialog />
              <CacheSettings />
            </div>
          </details>
        </div>
      </aside>
      {/* Outside the aside, so its clicks don't leave a reader or move focus. */}
      {viewsMenu && (
        <ViewsMenu
          x={viewsMenu.x}
          y={viewsMenu.y}
          rows={views}
          onClose={() => setViewsMenu(null)}
        />
      )}
    </>
  );
}
