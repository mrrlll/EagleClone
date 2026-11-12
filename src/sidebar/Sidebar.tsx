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
import type { Selection } from "../generated/Selection";
import type { Source } from "../generated/Source";
import {
  isHome,
  type LibraryLocation,
  type LibraryView,
} from "../app/useLibraryLocation";

export function Sidebar({
  location,
  total,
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
  total: number | undefined;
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
  const views: [LibraryView, "library" | "tag" | "missing", string][] = [
    ["all", "library", "すべてのファイル"],
    ["untagged", "tag", "タグなし"],
    ["missing", "missing", "リンク切れ"],
  ];
  return (
    <aside className="sidebar" onClickCapture={onInteract}>
      <div className="sidebar-topbar" data-tauri-drag-region="deep">
        <span>ライブラリ</span>
        <button
          aria-label="参照フォルダを追加"
          title="フォルダを追加"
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
      <h1>
        <span className="brand-mark">
          <Icon name="library" />
        </span>
        EagleClone
      </h1>
      {views.map(([view, icon, label]) => (
        <button
          key={view}
          className={
            (view === "all" ? isHome(location) : location.libraryView === view)
              ? "active"
              : ""
          }
          onClick={() => onShowView(view)}
        >
          <Icon name={icon} />
          {label}
          {view === "all" && (
            <small className="nav-count">
              {!location.source && !location.collection && !location.tag
                ? total?.toLocaleString()
                : ""}
            </small>
          )}
        </button>
      ))}
      <span className="eyebrow folder-heading">
        フォルダ <small>{roots.length}</small>
      </span>
      <FolderTree
        roots={roots}
        active={location.source}
        onSelect={onOpenFolder}
        onContextMenu={onFolderContext}
      />
      <button className="sidebar-add" onClick={onAddFolder}>
        <Icon name="plus" />
        フォルダを追加
      </button>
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
      <TagList active={location.tag} onSelect={onTag} />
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
