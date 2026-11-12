import { useQuery } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import { FolderTree, TagList } from "../Navigation";
import { CollectionPanel } from "../Collections";
import { SmartFolderPanel } from "../smart/SmartFolderPanel";
import { JobsPanel } from "../Jobs";
import { ClipboardCapture } from "../ClipboardCapture";
import { ScreenshotCapture } from "../ScreenshotCapture";
import { CollectorPanel } from "../Collector";
import { CacheSettings } from "../CacheSettings";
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
import "./sidebar.css";

const views: [
  LibraryView,
  "library" | "collection" | "tag" | "missing",
  string,
][] = [
  ["all", "library", "すべて"],
  ["uncategorized", "collection", "未分類"],
  ["untagged", "tag", "タグなし"],
  ["missing", "missing", "リンク切れ"],
];

/** Library-wide counts for the fixed rows. Keyed under "assets" so edits refresh them. */
function useViewCounts() {
  const query = useQuery({
    queryKey: ["assets", "viewCounts"],
    queryFn: async () => {
      const counts = await Promise.all(
        views.map(([view]) =>
          invoke("count_assets", {
            filter: viewFilters[view] ?? ({ kind: "all", rules: [] } as Filter),
          }),
        ),
      );
      return Object.fromEntries(views.map(([view], i) => [view, counts[i]]));
    },
    staleTime: 5_000,
  });
  return query.data ?? {};
}

export function Sidebar({
  location,
  roots,
  busy,
  selection,
  selectedCount,
  onShowView,
  onOpenFolder,
  onOpenCollection,
  onTag,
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
  onOpenFolder: (path: string, recursive?: boolean) => void;
  onOpenCollection: (collection: Collection | null) => void;
  onTag: (tag: string | null) => void;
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
  return (
    <aside className="sidebar" onClickCapture={onInteract}>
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
      <nav className="sidebar-views" aria-label="ライブラリ">
        {views.map(([view, icon, label]) => (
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
        <section aria-label="参照元">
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
        <TagList active={location.tag} onSelect={onTag} />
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
            <CacheSettings />
          </div>
        </details>
      </div>
    </aside>
  );
}
