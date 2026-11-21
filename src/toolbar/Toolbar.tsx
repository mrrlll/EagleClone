import type { RefObject } from "react";
import { Icon } from "../Icon";
import type { ExplorerDisplay } from "../explorer/explorerStore";
import "./toolbar.css";
import type { Asset } from "../generated/Asset";
import type { Sort } from "../generated/Sort";

// "random" is the sidebar view, not a sort the user picks here.
const sortLabels: Partial<Record<Sort, string>> = {
  name: "名前",
  modified: "更新日時",
  added: "登録日時",
  size: "容量",
  rating: "評価",
  width: "横幅",
  height: "高さ",
  aspect_ratio: "縦横比",
};

type ReaderActionsProps = {
  onPopoutReader?: () => void;
  onTogglePaneLayout: () => void;
  savingPaneLayout: boolean;
};

function ReaderActions({
  onPopoutReader,
  onTogglePaneLayout,
  savingPaneLayout,
  split = false,
}: ReaderActionsProps & { split?: boolean }) {
  const layoutAction = split ? "3ペインに切り替える" : "4ペインに切り替える";
  return (
    <>
      <button
        className="header-icon"
        aria-label={layoutAction}
        title={layoutAction}
        disabled={savingPaneLayout}
        onClick={onTogglePaneLayout}
      >
        <Icon name={split ? "maximize" : "sidebar"} />
      </button>
      {onPopoutReader && (
        <button
          className="header-icon"
          aria-label="別ウインドウで開く"
          title="別ウインドウで開く"
          onClick={onPopoutReader}
        >
          <Icon name="popout" />
        </button>
      )}
    </>
  );
}

export function ReaderPaneHeader({
  name,
  onClose,
  ...actions
}: ReaderActionsProps & { name: string; onClose: () => void }) {
  return (
    <header className="library-header inline-reader-header">
      <div className="pdf-location-title" title={name}>
        {name}
      </div>
      <ReaderActions {...actions} split />
      <button
        className="header-icon"
        aria-label="ビューアーを閉じる"
        title="ビューアーを閉じる（Esc）"
        onClick={onClose}
      >
        <Icon name="close" />
      </button>
    </header>
  );
}

export function Toolbar({
  jobFailureCount,
  onOpenJobFailures,
  reader,
  onCloseReader,
  readerActions,
  title,
  titleHint,
  total,
  history,
  preferences,
  onGoUp,
  busy,
  filterBarOpen,
  activeFilters,
  onToggleFilterBar,
  searchText,
  appliedSearch,
  updating,
  searchInput,
  onSearchEscape,
  onToggleInspector,
  inspectorVisible,
  windowControls,
  onSearchText,
  onRegisterFiles,
  onSelectAll,
  onFindDuplicates,
  onRescan,
  onReshuffle,
  plugins,
}: {
  /** The PDF or font shown in the centre pane, which replaces the library controls. */
  reader: Asset | null;
  jobFailureCount: number;
  onOpenJobFailures: () => void;
  onCloseReader: () => void;
  readerActions: ReaderActionsProps;
  title: string;
  titleHint: string;
  total: number | undefined;
  history: {
    canBack: boolean;
    canForward: boolean;
    go: (delta: number) => void;
  };
  preferences: ExplorerDisplay & {
    set: (patch: Partial<ExplorerDisplay>) => void;
  };
  /** Moves to the parent folder; undefined at the top or outside a folder. */
  onGoUp?: () => void;
  busy: boolean;
  filterBarOpen: boolean;
  /** Number of complete conditions in the filter bar. */
  activeFilters: number;
  onToggleFilterBar: () => void;
  searchText: string;
  appliedSearch: string;
  updating: boolean;
  searchInput: RefObject<HTMLInputElement | null>;
  onSearchEscape: () => void;
  onToggleInspector: () => void;
  inspectorVisible: boolean;
  windowControls?: React.ReactNode;
  onSearchText: (text: string) => void;
  onRegisterFiles: () => void;
  onSelectAll: () => void;
  onFindDuplicates: () => void;
  onRescan: () => void;
  /** Shown in the random view: shuffle again (R). */
  onReshuffle?: () => void;
  /** The plugin button and pinned plugins. */
  plugins?: React.ReactNode;
}) {
  const { sort, descending, size } = preferences;
  if (reader) {
    return (
      <header className="library-header" data-tauri-drag-region="deep">
        <button
          className="header-icon"
          aria-label="フォルダの一覧に戻る"
          title="一覧に戻る（Esc）"
          onClick={onCloseReader}
        >
          <Icon name="back" />
        </button>
        <div className="pdf-location-title">{reader.name}</div>
        <span className="toolbar-spacer" />
        <ReaderActions {...readerActions} />
        <small>Escで一覧に戻る</small>
        {windowControls}
      </header>
    );
  }
  return (
    <header className="library-header" data-tauri-drag-region="deep">
      <nav className="location-history" aria-label="閲覧履歴">
        <button
          aria-label="前の場所に戻る"
          title="戻る"
          disabled={!history.canBack}
          onClick={() => history.go(-1)}
        >
          <Icon name="back" />
        </button>
        <button
          aria-label="次の場所に進む"
          title="進む"
          disabled={!history.canForward}
          onClick={() => history.go(1)}
        >
          <Icon name="chevron" />
        </button>
        <button
          aria-label="上の階層へ"
          title="上の階層へ（Alt+↑）"
          disabled={!onGoUp}
          onClick={onGoUp}
        >
          <Icon name="up" />
        </button>
      </nav>
      <div className="location-title" title={titleHint}>
        <strong>
          {title}
          {appliedSearch && ` › 「${appliedSearch}」`}
        </strong>
        {total !== undefined && (
          <small>
            {total.toLocaleString()}
            {appliedSearch ? " 件" : ""}
          </small>
        )}
        {updating && <small role="status">読み込み中…</small>}
      </div>
      <span className="toolbar-spacer" />
      <div
        className="thumbnail-control"
        data-tauri-drag-region="false"
        title="サムネイルサイズ"
      >
        <button
          aria-label="サムネイルを小さく"
          onClick={() => preferences.set({ size: Math.max(100, size - 20) })}
        >
          −
        </button>
        <input
          aria-label="サムネイルサイズ"
          type="range"
          min="100"
          max="280"
          value={size}
          onChange={(e) => preferences.set({ size: Number(e.target.value) })}
        />
        <button
          aria-label="サムネイルを大きく"
          onClick={() => preferences.set({ size: Math.min(280, size + 20) })}
        >
          +
        </button>
      </div>
      <span className="toolbar-spacer" />
      <div className="header-actions" data-tauri-drag-region="false">
        {onReshuffle && (
          <button
            className="header-icon"
            aria-label="更新"
            title="更新 (R)"
            onClick={onReshuffle}
          >
            <Icon name="refresh" />
          </button>
        )}
        <button
          className="header-icon"
          aria-label="ファイルを登録"
          title="ファイルを登録"
          disabled={busy}
          onClick={onRegisterFiles}
        >
          <Icon name="plus" />
        </button>
        <details className="library-menu">
          <summary aria-label="ライブラリの操作" title="ライブラリの操作">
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
            <button onClick={onSelectAll} disabled={!total}>
              検索結果を全選択
            </button>
            <button disabled={busy} onClick={onFindDuplicates}>
              重複を調べる
            </button>
            <button disabled={busy} onClick={onRescan}>
              再走査
            </button>
          </div>
        </details>

        <details className="view-menu">
          <summary aria-label="表示と並べ替え" title="表示と並べ替え">
            <Icon name={preferences.view} />
          </summary>
          <div className="view-menu-content" data-tauri-drag-region="false">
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
                  preferences.set({ sort: e.target.value as Sort });
                }}
              >
                {Object.entries(sortLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
              <button
                className="sort-direction"
                aria-label={descending ? "降順" : "昇順"}
                onClick={() => {
                  preferences.set({ descending: !descending });
                }}
              >
                {descending ? "↓" : "↑"}
              </button>
            </div>
          </div>
        </details>
        {plugins}
        {jobFailureCount > 0 && (
          <button
            className="header-icon job-warning"
            aria-label="処理の失敗を表示"
            title={"処理の失敗 " + jobFailureCount + " 件"}
            onClick={onOpenJobFailures}
          >
            !
          </button>
        )}
        <button
          className="header-icon"
          aria-label="情報パネルを切り替え"
          title="情報パネルを切り替え (Ctrl+I)"
          aria-pressed={inspectorVisible}
          onClick={onToggleInspector}
        >
          <Icon name="inspector" />
        </button>
        <button
          aria-label="絞り込み"
          title="フィルター"
          aria-pressed={filterBarOpen}
          className={activeFilters ? "has-filters" : ""}
          onClick={onToggleFilterBar}
        >
          <Icon name="filter" />
        </button>
      </div>
      <div className="library-search" data-tauri-drag-region="false">
        <button
          type="button"
          aria-label="検索欄を開く"
          onClick={() => {
            searchInput.current?.focus();
            searchInput.current?.select();
          }}
        >
          <Icon name="search" />
        </button>
        <input
          ref={searchInput}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              onSearchEscape();
            }
          }}
          aria-label="画像を検索"
          placeholder="検索"
          value={searchText}
          onChange={(e) => onSearchText(e.target.value)}
        />
      </div>
      {windowControls}
    </header>
  );
}
