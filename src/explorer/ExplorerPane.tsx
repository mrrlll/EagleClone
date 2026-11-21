import { AssetCanvas } from "../grid/AssetCanvas";
import { AssetTile } from "../grid/AssetTile";
import { Subfolders } from "../Subfolders";
import { DuplicateResults } from "../DuplicateResults";
import { LinkReviews } from "../LinkReviews";
import { emptyLibraryTitle } from "../app/LibraryEmpty";
import { notifyError as setError } from "../app/useNotifications";
import { useSmartFolderDialog } from "../smart/dialogStore";
import { useExplorerStore } from "./explorerStore";
import type { ExplorerPaneModel } from "./useExplorerPane";
import type { Asset } from "../generated/Asset";
import type { FolderControls } from "../ContextActions";

interface Props {
  paneId: string;
  pane: ExplorerPaneModel;
  hidden: boolean;
  busy: boolean;
  duplicates: string | null;
  dropMessage: string;
  onCloseDuplicates: () => void;
  onInspectDuplicate: (id: string) => Promise<void>;
  onChooseFolder: () => void;
  onOpenFolder: (path: string, recursive?: boolean) => void;
  onFolderContext: (
    event: React.MouseEvent,
    path: string,
    controls?: FolderControls,
  ) => void;
  onFileContext: (event: React.MouseEvent, asset: Asset, index: number) => void;
  onPreview: (asset: Asset) => void;
  jobs: React.ComponentProps<typeof AssetTile>["jobs"];
  thumbnailFailures: ReadonlySet<string>;
  onRetryThumbnail: (id: string) => Promise<string>;
}

export function ExplorerPane({
  paneId,
  pane,
  hidden,
  busy,
  duplicates,
  dropMessage,
  onCloseDuplicates,
  onInspectDuplicate,
  onChooseFolder,
  onOpenFolder,
  onFolderContext,
  onFileContext,
  onPreview,
  jobs,
  thumbnailFailures,
  onRetryThumbnail,
}: Props) {
  const {
    root,
    library,
    assets,
    sources,
    selectionStore,
    setSelected,
    useFolderPick,
    total,
    items,
    preferences,
    canvas,
    scope,
    loadMore,
    gridKeyDown,
    search,
    activeFilterRows,
    setText,
    setSearch,
    setFilterRows,
    selectedAt,
    pendingSelection,
    selectAsset,
  } = pane;
  const { source, includeSubfolders, collection, tag, libraryView } =
    library.location;
  const { sort, descending } = pane;
  const activate = () => useExplorerStore.getState().activate(paneId);
  return (
    <div
      className="folder-view"
      hidden={hidden}
      ref={root}
      onPointerDownCapture={activate}
      onFocusCapture={activate}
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
          onClose={onCloseDuplicates}
          onInspect={onInspectDuplicate}
        />
      )}
      {(assets.error || sources.error) && (
        <div role="alert" className="error">
          {String(assets.error || sources.error)}
        </div>
      )}
      <LinkReviews
        onResolved={(asset) => {
          selectionStore.getState().clear();
          setSelected(asset);
        }}
      />
      {source && (
        <Subfolders
          path={source}
          useFolderPick={useFolderPick}
          recursive={includeSubfolders}
          onRecursiveChange={(next) => onOpenFolder(source, next)}
          onOpen={(path) => onOpenFolder(path)}
          onPick={() => {
            selectionStore.getState().clear();
            setSelected(null);
          }}
          onContextMenu={onFolderContext}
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
        size={preferences.size}
        onSizeChange={(size) => preferences.set({ size })}
        onKeyDown={gridKeyDown}
        onError={setError}
        updating={assets.isPlaceholderData}
        empty={
          assets.isPending || sources.isPending || assets.isPlaceholderData ? (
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
                <button
                  onClick={() =>
                    useSmartFolderDialog.getState().open({ collection })
                  }
                >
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
                  <button onClick={onChooseFolder}>フォルダを選ぶ</button>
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
            size={preferences.size}
            imageHeight={imageHeight}
            total={total || items.length}
            onSelect={selectAsset}
            onPreview={onPreview}
            search={search}
            thumbnailFailed={thumbnailFailures.has(a.path.toLowerCase())}
            jobs={jobs}
            onRetryThumbnail={onRetryThumbnail}
            onContextMenu={onFileContext}
          />
        )}
      />
    </div>
  );
}
