import { AssetCanvas } from "../grid/AssetCanvas";
import { AssetTile } from "../grid/AssetTile";
import { Subfolders } from "./Subfolders";
import { DuplicateResults } from "./DuplicateResults";
import { LinkReviews } from "./LinkReviews";
import { SerialRelink } from "./SerialRelink";
import { emptyLibraryTitle } from "../app/LibraryEmpty";
import { notifyError as setError } from "../app/useNotifications";
import { useSmartFolderDialog } from "../smart/dialogStore";
import { noteExplorerInteraction, saveExplorerViewport, useExplorerStore } from "./explorerStore";
import type { ExplorerPaneId } from "./explorerStore";
import { useDroppable } from "@dnd-kit/react";
import { Icon } from "../ui/Icon";
import { TagManager } from "../tags/TagManager";
import { locationTitle } from "../app/useLibraryLocation";
import type { ConfirmRequest } from "../app/ConfirmDialog";
import { organizerCollision, type DropTarget } from "./Dragging";
import { ExplorerDropZones } from "./ExplorerDropZones";
import type { ExplorerPaneModel } from "./useExplorerPane";
import type { Asset } from "../generated/Asset";
import type { FolderControls } from "../app/ContextActions";
import type { Collection } from "../generated/Collection";
import { CollectionSubfolders } from "./CollectionSubfolders";
import { useLayoutEffect, useMemo } from "react";
import { ExplorerTabs } from "./ExplorerTabs";
import { home } from "../app/useLibraryLocation";
import { showsSubfolders } from "./folderSubfolders";
import { visibleListColumns } from "../grid/listColumns";

interface Props {
  paneId: ExplorerPaneId;
  pane: ExplorerPaneModel;
  hidden: boolean;
  active: boolean;
  split: boolean;
  draggingLocation: boolean;
  onClose: () => void;
  onConfirm: (request: ConfirmRequest) => void;
  busy: boolean;
  duplicates: string | null;
  dropMessage: string;
  onCloseDuplicates: () => void;
  onInspectDuplicate: (id: string) => Promise<void>;
  onChooseFolder: () => void;
  onOpenFolder: (path: string, recursive?: boolean) => void;
  onFolderRenamed: (from: string, to: string) => void;
  onOpenCollection: (collection: Collection) => void;
  onCollectionContext: (
    event: React.MouseEvent,
    collection: Collection,
  ) => void;
  onEmptyContext: (event: React.MouseEvent) => void;
  onFolderContext: (
    event: React.MouseEvent,
    path: string,
    controls?: FolderControls,
  ) => void;
  onFileContext: (event: React.MouseEvent, asset: Asset, index: number) => void;
  onPreview: (asset: Asset) => void;
  onOpenInReaderTab?: (asset: Asset) => void;
  jobs: React.ComponentProps<typeof AssetTile>["jobs"];
  thumbnailFailures: ReadonlySet<string>;
  onRetryThumbnail: (id: string) => Promise<string>;
}

export function ExplorerPane({
  paneId,
  pane,
  hidden,
  active,
  split,
  draggingLocation,
  onClose,
  onConfirm,
  busy,
  duplicates,
  dropMessage,
  onCloseDuplicates,
  onInspectDuplicate,
  onChooseFolder,
  onOpenFolder,
  onFolderRenamed,
  onOpenCollection,
  onCollectionContext,
  onEmptyContext,
  onFolderContext,
  onFileContext,
  onPreview,
  onOpenInReaderTab,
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
    recursiveSearchTotal,
    searchSubfolders,
    items,
    preferences,
    canvas,
    canvasResetKey,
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
  const canvasVisible = !hidden && !pane.tagManager;
  useLayoutEffect(() => pane.setViewportVisible(canvasVisible), [canvasVisible, pane.setViewportVisible]);
  const title = locationTitle(library.location);
  const listSettings = preferences.listColumns;
  const listColumnKeys = visibleListColumns(listSettings, items)
    .map((column) => column.key)
    .join();
  // A new array only when the columns change, so the memoized tiles stay put.
  const listColumns = useMemo(
    () => visibleListColumns(listSettings, items),
    [listColumnKeys],
  );
  const searchSubfoldersButton =
    recursiveSearchTotal !== undefined && recursiveSearchTotal > total ? (
      <button type="button" onClick={searchSubfolders}>
        サブフォルダも探す（{recursiveSearchTotal.toLocaleString("ja-JP")} 件）
      </button>
    ) : null;
  const activate = () => useExplorerStore.getState().activate(paneId);
  const clearAssetPick = () => {
    selectionStore.getState().clear();
    setSelected(null);
  };
  const dropOrigin = { paneId, tabId: pane.tabId };
  const target: DropTarget | undefined =
    libraryView !== "all"
      ? undefined
      : tag
        ? pane.tabsEnabled ? { ...dropOrigin, kind: "tag", value: tag } : undefined
        : source
          ? { ...dropOrigin, kind: "folder", value: source }
          : collection && !collection.filter
            ? { ...dropOrigin, kind: "collection", value: collection.id }
            : undefined;
  const drop = useDroppable({
    id: `asset-drop:${paneId}`,
    data: { target },
    collisionDetector: organizerCollision,
    // Use the pane's location only when no folder card is under the pointer.
    collisionPriority: 0,
    disabled: (!split && !pane.tabsEnabled) || !canvasVisible || !target,
    accept: (source) =>
      source.type === "asset" && (source.data.paneId !== paneId || source.data.tabId !== pane.tabId),
  });
  return (
    <section
      className="explorer-slot"
      data-explorer-pane={paneId}
      data-active={active || undefined}
      aria-label={split ? title : undefined}
      tabIndex={-1}
      hidden={hidden}
      ref={root}
      onPointerDownCapture={() => { noteExplorerInteraction(); activate(); }}
      onFocusCapture={activate}
      onContextMenu={(event) => {
        const target = event.target;
        if (
          !event.defaultPrevented &&
          target instanceof Element &&
          target.closest(".folder-view, .tag-manager") &&
          event.currentTarget.contains(target) &&
          !target.closest(
            "button, input, select, textarea, summary, a, label, .tile, .asset-list-header",
          )
        ) {
          activate();
          onEmptyContext(event);
        }
      }}
    >
      {pane.tabsEnabled && !hidden && <ExplorerTabs
        paneId={paneId}
        tabs={pane.tabs}
        activeTabId={pane.tabId}
        split={split}
        focusList={pane.focusList}
      />}
      {split && !pane.tabsEnabled && (
        <header className="explorer-pane-header">
          <span title={title}>{title}</span>
          <button
            type="button"
            title="一覧を閉じる"
            aria-label={`${title}の一覧を閉じる`}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </header>
      )}
      {pane.tagManager && !hidden && (
        <TagManager
          key={pane.tabId}
          panelId={pane.tabsEnabled ? `explorer-panel-${paneId}` : undefined}
          tabLabelledBy={pane.tabsEnabled ? `explorer-tab-${pane.tabId}` : undefined}
          useView={pane.tagManagerView}
          onViewChange={saveExplorerViewport}
          onOpenTag={library.setTag}
          onOpenTagInTab={pane.tabsEnabled ? (tag) => pane.openTab({ ...home, tag }) : undefined}
          onConfirm={onConfirm}
          onError={setError}
        />
      )}
      <div
        className="folder-view"
        id={pane.tagManager ? undefined : `explorer-panel-${paneId}`}
        role={pane.tabsEnabled && !pane.tagManager ? "tabpanel" : undefined}
        aria-labelledby={pane.tabsEnabled && !pane.tagManager ? `explorer-tab-${pane.tabId}` : undefined}
        style={
          {
            "--subfolder-size": `${preferences.view === "list" ? 150 : preferences.size}px`,
          } as React.CSSProperties
        }
        ref={drop.ref}
        data-drop-target={drop.isDropTarget || undefined}
        hidden={hidden || pane.tagManager}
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
        {!hidden && active && (
          <SerialRelink missingView={libraryView === "missing"} onConfirm={onConfirm} />
        )}
        <AssetCanvas
          key={pane.tabId}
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
          resetKey={canvasResetKey}
          onViewportScroll={pane.onViewportScroll}
          onViewportInput={pane.onViewportInput}
          onVisibleAssets={pane.onVisibleAssets}
          onEndReached={loadMore}
          canLoadMore={
            !!assets.hasNextPage &&
            !assets.isFetching &&
            !assets.isPlaceholderData
          }
          view={preferences.view}
          size={preferences.size}
          listColumns={listColumns}
          listSettings={listSettings}
          onListSettingsChange={(listColumns) =>
            preferences.set({ listColumns })
          }
          onSizeChange={(size) => preferences.set({ size })}
          onKeyDown={gridKeyDown}
          onError={setError}
          updating={assets.isPlaceholderData}
          beforeItems={
            <>
              {total > 0 && searchSubfoldersButton && (
                <div className="folder-search-scope">{searchSubfoldersButton}</div>
              )}
              {source && (
                <Subfolders
                  path={source}
                  useFolderPick={useFolderPick}
                  recursive={includeSubfolders}
                  onRecursiveChange={(next) => onOpenFolder(source, next)}
                  onOpen={(path) => onOpenFolder(path)}
                  onOpenInTab={pane.tabsEnabled ? (path) => pane.openTab({ ...home, source: path, includeSubfolders: showsSubfolders(path) }) : undefined}
                  onPick={clearAssetPick}
                  onToggle={() => {
                    const element = canvas.current?.element();
                    if (element) pane.onViewportScroll(element);
                  }}
                  onContextMenu={onFolderContext}
                  onRenamed={onFolderRenamed}
                />
              )}
              {collection && !collection.filter && !tag && libraryView === "all" && (
                <CollectionSubfolders
                  parentId={collection.id}
                  useFolderPick={useFolderPick}
                  onPick={clearAssetPick}
                  onToggle={() => {
                    const element = canvas.current?.element();
                    if (element) pane.onViewportScroll(element);
                  }}
                  onOpen={onOpenCollection}
                  onOpenInTab={pane.tabsEnabled ? (collection) => pane.openTab({ ...home, collection }) : undefined}
                  onContextMenu={onCollectionContext}
                />
              )}
              {source && (
                <div className="folder-content-heading">
                  内容 <small>({total})</small>
                </div>
              )}
            </>
          }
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
                {searchSubfoldersButton}
                {recursiveSearchTotal === 0 && (
                  <p>サブフォルダにも一致するファイルはありません。</p>
                )}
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
              paneId={paneId}
              asset={a}
              index={index}
              column={column}
              selected={selectedAt(a.id, index)}
              disabled={pendingSelection || assets.isPlaceholderData}
              view={preferences.view}
              size={preferences.size}
              listColumns={listColumns}
              imageHeight={imageHeight}
              total={total || items.length}
              onSelect={selectAsset}
              onPreview={onPreview}
              onOpenInReaderTab={onOpenInReaderTab}
              search={search}
              thumbnailFailed={thumbnailFailures.has(a.path.toLowerCase())}
              jobs={jobs}
              onRetryThumbnail={onRetryThumbnail}
              onContextMenu={onFileContext}
            />
          )}
        />
      </div>
      {draggingLocation && !hidden && (
        <ExplorerDropZones paneId={paneId} split={split} />
      )}
    </section>
  );
}
