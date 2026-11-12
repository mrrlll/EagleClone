import { Icon } from "../Icon";
import { FilterEditor, emptyFilter } from "../Filters";
import { usePreferences } from "../store";
import { useSmartFolderDialog } from "../smart/dialogStore";
import "./toolbar.css";
import type { Asset } from "../generated/Asset";
import type { Sort } from "../generated/Sort";

type FilterGroup = typeof emptyFilter;

const sortLabels: Record<Sort, string> = {
  name: "名前",
  modified: "更新日時",
  added: "登録日時",
  size: "容量",
  rating: "評価",
  width: "横幅",
  height: "高さ",
  aspect_ratio: "縦横比",
};

export function Toolbar({
  reader,
  onCloseReader,
  title,
  titleHint,
  total,
  history,
  busy,
  advanced,
  searchText,
  onAdvanced,
  onSearchText,
  onRegisterFiles,
  onSelectAll,
  onFindDuplicates,
  onRescan,
  onQueryChanged,
}: {
  /** The PDF or font shown in the centre pane, which replaces the library controls. */
  reader: Asset | null;
  onCloseReader: () => void;
  title: string;
  titleHint: string;
  total: number | undefined;
  history: {
    canBack: boolean;
    canForward: boolean;
    go: (delta: number) => void;
  };
  busy: boolean;
  advanced: FilterGroup;
  searchText: string;
  onAdvanced: (filter: FilterGroup) => void;
  onSearchText: (text: string) => void;
  onRegisterFiles: () => void;
  onSelectAll: () => void;
  onFindDuplicates: () => void;
  onRescan: () => void;
  /** Sorting or filtering changed, so the caller should return to the first page. */
  onQueryChanged: () => void;
}) {
  const preferences = usePreferences();
  const saveAsSmartFolder = useSmartFolderDialog((state) => state.open);
  const { sort, descending, size } = preferences;
  if (reader)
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
        <small>Escで一覧に戻る</small>
      </header>
    );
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
      </nav>
      <div className="location-title" title={titleHint}>
        <strong>{title}</strong>
        <small>{total?.toLocaleString() ?? "—"}</small>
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
                  onQueryChanged();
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
                  onQueryChanged();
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
          <div className="filter-menu-content" data-tauri-drag-region="false">
            <div className="filter-menu-heading">
              <strong>絞り込み</strong>
              <button
                disabled={!advanced.rules.length}
                onClick={() => {
                  onAdvanced(emptyFilter);
                  onQueryChanged();
                }}
              >
                リセット
              </button>
            </div>
            <FilterEditor
              value={advanced}
              onChange={(value) => {
                onAdvanced(value);
                onQueryChanged();
              }}
            />
            <button
              className="save-smart-folder"
              disabled={!advanced.rules.length}
              onClick={(event) => {
                event.currentTarget.closest("details")!.open = false;
                saveAsSmartFolder({ initial: advanced });
              }}
            >
              スマートフォルダとして保存…
            </button>
          </div>
        </details>
      </div>
      <div className="library-search" data-tauri-drag-region="false">
        <Icon name="search" />
        <input
          aria-label="画像を検索"
          placeholder="検索"
          value={searchText}
          onChange={(e) => onSearchText(e.target.value)}
        />
      </div>
    </header>
  );
}
