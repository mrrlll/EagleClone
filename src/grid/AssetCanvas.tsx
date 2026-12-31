import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEventHandler,
  type ReactNode,
  type CSSProperties,
} from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { explorerScrollTop } from "../explorer/explorerScroll";
import { invoke } from "../ipc";
import type { Asset } from "../generated/Asset";
import { recordRender } from "../measurement";
import { useSettings } from "../settings/settingsStore";
import { layoutMasonry, masonryNeighbor, type ViewMode } from "./masonry";
import { ContextMenu } from "../ui/ContextMenu";
import {
  clampWidth,
  columnWidth,
  listColumns as allListColumns,
  listTemplate,
  type ListColumn,
  type ListColumnSettings,
} from "./listColumns";

export interface AssetCanvasHandle {
  element(): HTMLDivElement | null;
  columns(): number;
  verticalNeighbor(index: number, delta: -1 | 1): number;
  focusItem(index: number, id: string): void;
  scrollToItem(index: number, offset?: number): void;
}

interface Props {
  items: readonly Asset[];
  view: ViewMode;
  size: number;
  onSizeChange: (size: number) => void;
  onViewportScroll?: (element: HTMLDivElement) => void;
  onViewportInput?: () => void;
  onVisibleAssets?: (ids: string[]) => void;
  onKeyDown: KeyboardEventHandler<HTMLDivElement>;
  onError: (message: string) => void;
  renderItem: (
    asset: Asset,
    index: number,
    column: number,
    imageHeight?: number,
  ) => ReactNode;
  beforeItems?: ReactNode;
  empty: ReactNode;
  updating?: boolean;
  sort?: import("../generated/Sort").Sort;
  descending?: boolean;
  onSort?: (sort: import("../generated/Sort").Sort) => void;
  /** A new value means a new result list, so scrolling starts from the top. */
  resetKey?: string;
  /** Called when the visible rows come close to the end of the loaded items. */
  onEndReached?: () => void;
  /** Whether a further page can be requested now. Checked again whenever it changes. */
  canLoadMore?: boolean;
  /** The list view's columns after the name, in order. */
  listColumns?: readonly ListColumn[];
  listSettings?: ListColumnSettings;
  onListSettingsChange?: (settings: ListColumnSettings) => void;
}

// Scroll state belongs to the canvas. A virtual row change must not rerender
// the search controls, folder tree, editor, dialogs, or their subscriptions.
export const AssetCanvas = forwardRef<AssetCanvasHandle, Props>(
  function AssetCanvas(
    {
      items,
      view,
      size,
      onSizeChange,
      onViewportScroll,
      onViewportInput,
      onVisibleAssets,
      onKeyDown,
      onError,
      renderItem,
      beforeItems,
      empty,
      updating,
      sort,
      descending,
      onSort,
      resetKey,
      onEndReached,
      canLoadMore = false,
      listColumns = [],
      listSettings,
      onListSettingsChange,
    },
    ref,
  ) {
    recordRender("canvas");
    const parent = useRef<HTMLDivElement>(null);
    const prefix = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(800);
    const [prefixHeight, setPrefixHeight] = useState(0);
    const zoom = useRef({ size, onSizeChange });
    zoom.current = { size, onSizeChange };
    useEffect(() => {
      const element = parent.current;
      if (!element) return;
      const wheel = (event: WheelEvent) => {
        if (!event.ctrlKey || event.deltaY === 0) return;
        // 環境設定 → コントロール → Ctrl＋ホイール: 何もしない.
        if (!useSettings.getState().saved.controls.wheelZoom) {
          event.preventDefault();
          return;
        }
        event.preventDefault();
        const current = zoom.current;
        const delta =
          event.deltaY *
          (event.deltaMode === 1
            ? 16
            : event.deltaMode === 2
              ? element.clientHeight
              : 1);
        const next = Math.max(
          100,
          Math.min(
            280,
            current.size - Math.max(-20, Math.min(20, delta * 0.2)),
          ),
        );
        zoom.current = { ...current, size: next };
        current.onSizeChange(next);
      };
      element.addEventListener("wheel", wheel, { passive: false });
      return () => element.removeEventListener("wheel", wheel);
    }, []);
    const listThumbnail = Math.round((size * 32) / 170);
    useEffect(() => {
      if (!parent.current) return;
      const observer = new ResizeObserver(([entry]) =>
        setWidth(entry.contentRect.width),
      );
      observer.observe(parent.current);
      return () => observer.disconnect();
    }, []);
    useEffect(() => {
      if (!prefix.current) return;
      const observer = new ResizeObserver(([entry]) =>
        setPrefixHeight(entry.borderBoxSize[0].blockSize),
      );
      observer.observe(prefix.current, { box: "border-box" });
      return () => observer.disconnect();
    }, []);
    const columns =
      view === "list" ? 1 : Math.max(1, Math.floor(width / (size + 16)));
    const masonry = useMemo(
      () => (view === "masonry" ? layoutMasonry(items, width, size) : null),
      [items, width, size, view],
    );
    const bandSize = size + 60;
    const scrollMargin = prefixHeight + (view === "list" ? 30 : 0);
    const rows = useVirtualizer({
      count: masonry
        ? Math.ceil(masonry.height / bandSize)
        : Math.ceil(items.length / columns),
      getScrollElement: () => parent.current,
      estimateSize: (index) =>
        masonry
          ? Math.max(1, Math.min(bandSize, masonry.height - index * bandSize))
          : view === "list"
            ? listThumbnail + 8
            : size + 60,
      overscan: 3,
      scrollMargin,
      scrollPaddingStart: view === "list" ? 30 : 0,
    });
    useEffect(() => rows.measure(), [rows, size, columns, view, masonry]);
    useImperativeHandle(
      ref,
      () => ({
        element: () => parent.current,
        columns: () => columns,
        verticalNeighbor: (index, delta) =>
          masonry
            ? masonryNeighbor(masonry, index, delta)
            : index + delta * columns,
        scrollToItem(index, offset) {
          const cell = masonry?.cells[index];
          const row = rows.measurementsCache[Math.floor(index / columns)];
          const start = cell ? cell.top + scrollMargin : row?.start;
          if (start === undefined) return;
          const measuredPrefix = prefix.current?.getBoundingClientRect().height ?? prefixHeight;
          rows.scrollToOffset(explorerScrollTop(
            start + measuredPrefix - prefixHeight,
            rows.options.scrollPaddingStart,
            offset,
          ));
        },
        focusItem(index, id) {
          const cell = masonry?.cells[index];
          if (cell && parent.current) {
            const viewport = parent.current;
            const top = cell.top + scrollMargin;
            if (top < viewport.scrollTop) rows.scrollToOffset(top);
            else if (
              top + cell.height >
              viewport.scrollTop + viewport.clientHeight
            ) {
              rows.scrollToOffset(
                top +
                  Math.min(cell.height, viewport.clientHeight) -
                  viewport.clientHeight,
              );
            }
          } else rows.scrollToIndex(Math.floor(index / columns));
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              parent.current
                ?.querySelector<HTMLElement>(
                  `[data-asset-id="${CSS.escape(id)}"]`,
                )
                ?.focus({ preventScroll: true });
            }),
          );
        },
      }),
      [rows, columns, masonry, scrollMargin, prefixHeight],
    );
    const virtualRows = rows.getVirtualItems();
    const [columnMenu, setColumnMenu] = useState<{
      x: number;
      y: number;
    } | null>(null);
    // While a column edge is dragged, its width stays here and is saved on release.
    const [draftWidth, setDraftWidth] = useState<{
      key: ListColumn["key"];
      width: number;
    } | null>(null);
    const shownSettings: ListColumnSettings | undefined = draftWidth
      ? {
          ...listSettings,
          widths: { ...listSettings?.widths, [draftWidth.key]: draftWidth.width },
        }
      : listSettings;
    const listMinWidth =
      listThumbnail +
      12 +
      110 +
      listColumns.reduce(
        (sum, column) => sum + columnWidth(shownSettings, column.key) + 12,
        12 + 16,
      );
    const settings = useRef({ listSettings, onListSettingsChange });
    settings.current = { listSettings, onListSettingsChange };
    function setColumnWidth(key: ListColumn["key"], width: number | undefined) {
      const { listSettings, onListSettingsChange } = settings.current;
      const widths = { ...listSettings?.widths };
      if (width === undefined) delete widths[key];
      else widths[key] = clampWidth(width);
      onListSettingsChange?.({ ...listSettings, widths });
    }
    function startResize(
      event: React.PointerEvent<HTMLElement>,
      key: ListColumn["key"],
    ) {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const handle = event.currentTarget;
      handle.setPointerCapture(event.pointerId);
      const start = event.clientX;
      const initial = columnWidth(settings.current.listSettings, key);
      let width = initial;
      const move = (next: PointerEvent) => {
        width = clampWidth(initial + next.clientX - start);
        setDraftWidth({ key, width });
      };
      const end = () => {
        setDraftWidth(null);
        if (width !== initial) setColumnWidth(key, width);
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", end);
        handle.removeEventListener("pointercancel", end);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", end);
      handle.addEventListener("pointercancel", end);
    }
    useLayoutEffect(() => {
      parent.current?.scrollTo({ top: 0 });
    }, [resetKey]);
    // Ask for the next page a few rows before the end, so scrolling rarely waits.
    const lastVisible = virtualRows.at(-1)?.index ?? -1;
    const rowCount = rows.options.count;
    const endReached = useRef(onEndReached);
    endReached.current = onEndReached;
    useEffect(() => {
      // Re-checked when loading becomes possible again, e.g. after a
      // background refresh finishes while the list sits at the bottom.
      if (canLoadMore && items.length && lastVisible >= rowCount - 4)
        endReached.current?.();
    }, [lastVisible, rowCount, items.length, canLoadMore]);
    const masonryCells =
      masonry && virtualRows.length
        ? masonry.cells.filter(
            (cell) =>
              cell.top + scrollMargin + cell.height >= virtualRows[0].start &&
              cell.top + scrollMargin <= virtualRows[virtualRows.length - 1].end,
          )
        : [];
    const visible = masonry
      ? masonryCells.map((cell) => items[cell.index])
      : virtualRows.flatMap((row) =>
          items.slice(row.index * columns, (row.index + 1) * columns),
        );
    const signature = visible
      .map((asset) => `${asset.id}:${asset.thumbnail}`)
      .join(",");
    const reportsVisible = !!onVisibleAssets;
    const reportVisible = useRef(onVisibleAssets);
    reportVisible.current = onVisibleAssets;
    useEffect(() => {
      reportVisible.current?.(visible.map((asset) => asset.id));
    }, [signature, resetKey, reportsVisible]);
    useEffect(() => {
      const timer = setTimeout(() => {
        invoke("prioritize_assets", {
          ids: visible.map((asset) => asset.id).slice(0, 256),
        }).catch((error) => onError(String(error)));
      }, 100);
      return () => clearTimeout(timer);
    }, [signature, onError]);
    return (
      <div
        ref={parent}
        className={`canvas${masonry ? " masonry" : ""}${view === "list" ? " list-canvas" : ""}`}
        role={masonry ? "listbox" : "grid"}
        aria-label="画像一覧"
        aria-busy={updating}
        data-updating={updating || undefined}
        aria-multiselectable="true"
        tabIndex={0}
        onScroll={(event) => onViewportScroll?.(event.currentTarget)}
        onWheelCapture={onViewportInput}
        onPointerDownCapture={onViewportInput}
        onKeyDown={(event) => {
          if (!prefix.current?.contains(event.target as Node)) onKeyDown(event);
        }}
        style={
          {
            "--list-thumbnail": `${listThumbnail}px`,
            "--list-row-height": `${listThumbnail + 8}px`,
            "--list-columns": listTemplate(
              shownSettings,
              listColumns,
              listThumbnail,
            ),
            "--list-min-width": `${listMinWidth}px`,
          } as CSSProperties
        }
      >
        <div ref={prefix} className="canvas-prefix">
          {beforeItems}
        </div>
        {view === "list" && (
          <div
            className="asset-list-header"
            role="row"
            title="右クリックで表示する列を選べます"
            onContextMenu={(event) => {
              event.preventDefault();
              setColumnMenu({ x: event.clientX, y: event.clientY });
            }}
          >
            <span />
            {(
              [
                { key: "name", label: "名前", sort: "name", align: "left" },
                ...listColumns,
              ] as const
            ).map((column) => (
              <span
                role="columnheader"
                key={column.key}
                data-column={column.key}
                data-align={column.align}
                aria-sort={
                  column.sort && sort === column.sort
                    ? descending
                      ? "descending"
                      : "ascending"
                    : undefined
                }
              >
                {column.sort ? (
                  <button onClick={() => onSort?.(column.sort!)}>
                    {column.label}{" "}
                    {sort === column.sort ? (descending ? "↓" : "↑") : ""}
                  </button>
                ) : (
                  column.label
                )}
                {column.key !== "name" && (
                  <span
                    className="column-resize"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`${column.label}の幅`}
                    onPointerDown={(event) =>
                      startResize(event, column.key as ListColumn["key"])
                    }
                    onDoubleClick={() =>
                      setColumnWidth(column.key as ListColumn["key"], undefined)
                    }
                  />
                )}
              </span>
            ))}
          </div>
        )}
        {columnMenu && (
          <ContextMenu
            x={columnMenu.x}
            y={columnMenu.y}
            title="表示する列"
            onClose={() => setColumnMenu(null)}
            onError={onError}
            groups={[
              allListColumns.map((column) => {
                const shown = listColumns.some(
                  (visible) => visible.key === column.key,
                );
                return {
                  id: `list-column-${column.key}`,
                  label: column.label,
                  checked: shown,
                  run: () =>
                    onListSettingsChange?.({
                      ...listSettings,
                      shown: { ...listSettings?.shown, [column.key]: !shown },
                    }),
                };
              }),
              [
                {
                  id: "list-columns-reset",
                  label: "列を元に戻す",
                  detail: "解像度と長さはファイルの種類に合わせます",
                  disabled: !listSettings,
                  run: () => onListSettingsChange?.({}),
                },
              ],
            ]}
          />
        )}
        {items.length === 0 ? (
          empty
        ) : (
          <div style={{ height: rows.getTotalSize(), position: "relative" }}>
            {masonry
              ? masonryCells.map((cell) => (
                  <div
                    key={items[cell.index].id}
                    className="masonry-cell"
                    data-lane={cell.lane}
                    style={{
                      position: "absolute",
                      top: cell.top,
                      left: cell.left,
                      width: cell.width,
                      height: cell.height,
                    }}
                  >
                    {renderItem(
                      items[cell.index],
                      cell.index,
                      cell.lane,
                      cell.imageHeight,
                    )}
                  </div>
                ))
              : virtualRows.map((row) => (
                  <div
                    key={row.key}
                    role="row"
                    aria-rowindex={row.index + 1}
                    style={{
                      position: "absolute",
                      top: row.start - scrollMargin,
                      width: "100%",
                      display: "grid",
                      gridTemplateColumns: `repeat(${columns}, 1fr)`,
                      gap: 16,
                    }}
                  >
                    {items
                      .slice(row.index * columns, (row.index + 1) * columns)
                      .map((asset, column) =>
                        renderItem(asset, row.index * columns + column, column),
                      )}
                  </div>
                ))}
          </div>
        )}
      </div>
    );
  },
);
