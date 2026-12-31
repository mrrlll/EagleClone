import { IconButton } from "../ui/IconButton";
import { queryKeys } from "../queryKeys";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../ui/Icon";
import { FolderTree } from "./Navigation";
import { CollectionPanel } from "./Collections";
import { SmartFolderPanel } from "../smart/SmartFolderPanel";
import { JobsPanel } from "../app/Jobs";
import { AppMenu } from "./AppMenu";
import appIcon from "../assets/app-icon.png";
import { sidebarRows as views } from "./rows";
import { useSettings } from "../settings/settingsStore";
import type { FolderControls } from "../app/ContextActions";
import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";
import type { Selection } from "../generated/Selection";
import type { Source } from "../generated/Source";
import {
  home,
  isHome,
  viewFilters,
  type LibraryLocation,
  type LibraryView,
} from "../app/useLibraryLocation";
import { useState, type MouseEvent, type Ref } from "react";
import { fixedViews, useHiddenViews, ViewsMenu } from "./ViewsMenu";
import { DropButton } from "../explorer/Dragging";
import "./sidebar.css";

/**
 * Clicking a row in the sidebar keeps the keyboard on the file list, so Space
 * and the arrow keys go on working there. Fields (search, rename) and the
 * window's drag region still take the mouse as usual.
 */
function keepFocusOnList(e: MouseEvent, focusList: () => void) {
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
  requestAnimationFrame(focusList);
}

/** Library-wide counts for the fixed rows. Keyed under "assets" so edits refresh them. */
function useViewCounts(): Partial<Record<LibraryView, number>> {
  const files = useQuery({
    queryKey: queryKeys.assetViewCounts(),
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
    queryKey: queryKeys.tags(),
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
  onOpenPalette,
  clipboardCapture,
  screenshotCapture,
  onTrashContextMenu,
  onOpenFolder,
  onOpenCollection,
  openLocationInTab,
  onAddFolder,
  onRescan,
  onFolderContext,
  onCollectionContext,
  onDuplicates,
  onInteract,
  onFocusList,
  onError,
}: {
  location: LibraryLocation;
  roots: Source[];
  busy: boolean;
  selection: Selection;
  selectedCount: number;
  onShowView: (view: LibraryView) => void;
  onOpenPalette: () => void;
  clipboardCapture: Ref<() => void>;
  screenshotCapture: Ref<() => void>;
  /** Right-click on the ゴミ箱 row: empty it or restore everything. */
  onTrashContextMenu: (event: React.MouseEvent) => void;
  onOpenFolder: (path: string, recursive?: boolean) => void;
  onOpenCollection: (collection: Collection | null) => void;
  openLocationInTab?: (location: LibraryLocation) => void;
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
  onFocusList: () => void;
  onError: (message: string) => void;
}) {
  const counts = useViewCounts();
  const hidden = useHiddenViews().hidden;
  const showCounts = useSettings((s) => s.saved.general.showCounts);
  const [viewsMenu, setViewsMenu] = useState<{ x: number; y: number; view?: LibraryView } | null>(
    null,
  );
  return (
    <>
      <aside
        className="sidebar"
        onClickCapture={onInteract}
        onMouseDown={(event) => keepFocusOnList(event, onFocusList)}
      >
        <div className="sidebar-topbar" data-tauri-drag-region="deep">
          <AppMenu
            onOpenPalette={onOpenPalette}
            clipboardCapture={clipboardCapture}
            screenshotCapture={screenshotCapture}
          />
          <h1 className="library-name">
            <img className="brand-mark" src={appIcon} alt="" />
            <span>EagleClone</span>
          </h1>
          <IconButton
            icon="plus"
            label="参照フォルダを追加"
            title="参照元のフォルダを追加"
            onClick={onAddFolder}
          />
          <IconButton
            icon="refresh"
            label="フォルダを再走査"
            title="再走査"
            disabled={busy}
            onClick={onRescan}
          />
        </div>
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
              <DropButton
                key={view}
                location={openLocationInTab ? { ...home, libraryView: view } : undefined}
                onOpenInTab={openLocationInTab}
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
                  view === "trash" ? onTrashContextMenu : openLocationInTab ? (event) => {
                    event.preventDefault();
                    setViewsMenu({ x: event.clientX, y: event.clientY, view });
                  } : undefined
                }
              >
                <Icon name={icon} />
                <span>{label}</span>
                <small className="nav-count">
                  {showCounts && counts[view]
                    ? counts[view].toLocaleString()
                    : ""}
                </small>
              </DropButton>
            ))}
        </nav>
        <div className="sidebar-scroll">
          <SmartFolderPanel
            active={location.collection?.id ?? null}
            onSelect={onOpenCollection}
            onOpenInTab={openLocationInTab}
            onContextMenu={onCollectionContext}
          />
          <CollectionPanel
            active={location.collection?.id ?? null}
            onSelect={onOpenCollection}
            onOpenInTab={openLocationInTab}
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
              <IconButton
                icon="plus"
                label="参照元のフォルダを追加"
                onClick={onAddFolder}
              />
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
              onOpenInTab={openLocationInTab}
              onContextMenu={onFolderContext}
            />
          </section>
        </div>
        <div className="foot">
          <JobsPanel onError={onError} onDuplicates={onDuplicates} />
        </div>
      </aside>
      {/* Outside the aside, so its clicks don't leave a reader or move focus. */}
      {viewsMenu && (
        <ViewsMenu
          x={viewsMenu.x}
          y={viewsMenu.y}
          rows={views}
          onOpenInTab={viewsMenu.view && openLocationInTab
            ? () => openLocationInTab({ ...home, libraryView: viewsMenu.view! })
            : undefined}
          onClose={() => setViewsMenu(null)}
        />
      )}
    </>
  );
}
