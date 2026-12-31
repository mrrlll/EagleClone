import { useReaderActivity } from "../viewer/readerActivity";
import { useReaderLoad } from "../viewer/readerLoad";
import { isUnregistered } from "../externalAsset";
import { copyText } from "../clipboard";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "../ipc";
import type { ReaderHandle } from "../viewer/ReaderHandle";
import type { Asset } from "../generated/Asset";
import type { SheetBook } from "../generated/SheetBook";
import type { SheetCell } from "../generated/SheetCell";
import type { SheetInfo } from "../generated/SheetInfo";
import type { Structure } from "../generated/Structure";
import { ContextMenu } from "../ui/ContextMenu";
import { saveStateLabels, useAutosave } from "../documents/useAutosave";
import {
  area,
  axes,
  cellName,
  columnName,
  fromTsv,
  HEADER_HEIGHT,
  ROW_HEADER_WIDTH,
  summarize,
  toTsv,
  type Area,
  type Cell,
} from "./layout";
import { sheetContextItems } from "./sheetContextMenu";
import { SheetStatusBar } from "./SheetStatusBar";
import "./sheets.css";

const CHUNK_ROWS = 60;
const CHUNK_COLUMNS = 26;
const key = (sheet: number, row: number, column: number) => `${sheet}:${row}:${column}`;
const message = (e: unknown) => String(e instanceof Error ? e.message : e);

type Editing = { value: string; arrows: boolean } | null;
type Undo = { sheet: number; edits: { row: number; column: number; input: string }[] };

/**
 * CSV and Excel files as a sheet. Formulas are calculated by the catalog's
 * engine; CSV edits are saved back to the file, Excel edits only recalculate.
 */
export default function SheetView({
  asset,
  onClose,
  ref,
}: {
  asset: Asset;
  onClose: () => void;
  ref?: React.Ref<ReaderHandle>;
}) {
  const { active: visibleReader, autoFocus, latest: activity } = useReaderActivity();
  const trialEdited = useRef(false);
  const [book, setBook] = useState<SheetBook | null>(null);
  const [sheets, setSheets] = useState<SheetInfo[]>([]);
  const [sheet, setSheet] = useState(0);
  const [error, setError] = useState("");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed">("loading");
  useReaderLoad(loadState === "ready", loadState === "failed");
  const [loadKey, setLoadKey] = useState(0);
  const cells = useRef(new Map<string, SheetCell>());
  const loaded = useRef(new Set<string>());
  /** Bumped whenever cached cells become stale (edits, reloads). */
  const generation = useRef(0);
  const [version, setVersion] = useState(0);
  const [anchor, setAnchor] = useState<Cell>({ row: 1, column: 1 });
  const [focus, setFocus] = useState<Cell>({ row: 1, column: 1 });
  const [editing, setEditing] = useState<Editing>(null);
  const [formula, setFormula] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [summary, setSummary] = useState<ReturnType<typeof summarize> | null>(null);
  const undo = useRef<Undo[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(new Set<Promise<boolean>>());
  const cellCommit = useRef<Promise<boolean> | null>(null);
  const [viewport, setViewport] = useState({ top: 0, left: 0, width: 800, height: 600 });
  const session = book?.session ?? null;
  const editable = !!book?.editable;
  const readOnly = isUnregistered(asset.id);
  const info = sheets[sheet];

  const save = useCallback(
    async (force: boolean) => {
      if (session) await invoke("sheet_save", { session, force });
    },
    [session],
  );
  const autosave = useAutosave(save);
  const readerActions = useRef<ReaderHandle>({ flush });
  readerActions.current = {
    flush,
    hasUnsavedTrial: () => !editable && !readOnly && (trialEdited.current || !!editing || formula !== null),
    escape: () => {
      if (!editing && formula === null) return false;
      cancel();
      setFormula(null);
      input.current?.focus();
      return true;
    },
  };
  useImperativeHandle(ref, () => ({
    flush: () => readerActions.current.flush(),
    hasUnsavedTrial: () => !!readerActions.current.hasUnsavedTrial?.(),
    escape: () => readerActions.current.escape?.() ?? false,
  }), []);
  async function flush() {
    const committing = cellCommit.current;
    if (committing) {
      if (!(await committing)) return false;
    } else if (editable && (editing || formula !== null)) {
      const value = formula ?? input.current?.value ?? editing?.value ?? "";
      if (!(await commit(value))) return false;
    }
    if (!(await Promise.all([...pending.current])).every(Boolean)) return false;
    return autosave.flush();
  }

  async function trackEdit(edit: Promise<boolean>) {
    pending.current.add(edit);
    try {
      return await edit;
    } finally {
      pending.current.delete(edit);
    }
  }

  // Open the workbook; close the session when leaving.
  useEffect(() => {
    let disposed = false;
    let opened: string | null = null;
    setError("");
    setLoadState("loading");
    setBook(null);
    generation.current++;
    cells.current.clear();
    loaded.current.clear();
    undo.current = [];
    trialEdited.current = false;
    void invoke("sheet_open", { id: asset.id })
      .then((result) => {
        opened = result.session;
        if (disposed) {
          // The workbook was never opened in the editor.
          void invoke("sheet_close", { session: result.session }).catch(() => {});
          return;
        }
        setBook(result);
        setSheets(result.sheets);
        const first = result.sheets.findIndex((s) => !s.hidden);
        setSheet(Math.max(0, first));
        if (!result.sheets.length) setLoadState("ready");
        setVersion((v) => v + 1);
      })
      .catch((e) => {
        if (disposed) return;
        setError(message(e));
        setLoadState("failed");
      });
    return () => {
      disposed = true;
      const session = opened;
      if (session) {
        void autosave.flush().finally(() => {
          // The autosave controller reports any write failure before cleanup.
          void invoke("sheet_close", { session }).catch(() => {});
        });
      }
    };
  }, [asset.id, loadKey]);

  const layout = useMemo(() => (info ? axes(info) : null), [info]);
  const merged = useMemo(() => {
    const anchors = new Map<string, { rows: number; columns: number }>();
    const covered = new Set<string>();
    for (const m of info?.merged ?? []) {
      anchors.set(`${m.row}:${m.column}`, { rows: m.rows, columns: m.columns });
      for (let r = m.row; r < m.row + m.rows; r++)
        for (let c = m.column; c < m.column + m.columns; c++)
          if (r !== m.row || c !== m.column) covered.add(`${r}:${c}`);
    }
    return { anchors, covered };
  }, [info]);

  const frozenRows = Math.min(info?.frozen_rows ?? 0, 20);
  const frozenColumns = Math.min(info?.frozen_columns ?? 0, 10);
  const frozenHeight = layout ? layout.rows.start(frozenRows + 1) : 0;
  const frozenWidth = layout ? layout.columns.start(frozenColumns + 1) : 0;

  // Visible area, from the scroll position.
  const visible = useMemo(() => {
    if (!layout) return null;
    const top = layout.rows.at(viewport.top + frozenHeight);
    const bottom = layout.rows.at(viewport.top + viewport.height);
    const left = layout.columns.at(viewport.left + frozenWidth);
    const right = layout.columns.at(viewport.left + viewport.width);
    return {
      top: Math.max(1, top - 2),
      bottom: Math.min(layout.rows.count, bottom + 2),
      left: Math.max(1, left - 1),
      right: Math.min(layout.columns.count, right + 1),
    };
  }, [layout, viewport, frozenHeight, frozenWidth]);

  // Load the chunks of cells around the visible area.
  useEffect(() => {
    if (!visibleReader || !session || !visible || !info) return;
    const wanted: Area[] = [];
    const rowsFrom = frozenRows ? 1 : visible.top;
    const columnsFrom = frozenColumns ? 1 : visible.left;
    for (let r = Math.floor((rowsFrom - 1) / CHUNK_ROWS); r <= Math.floor((visible.bottom - 1) / CHUNK_ROWS); r++)
      for (let c = Math.floor((columnsFrom - 1) / CHUNK_COLUMNS); c <= Math.floor((visible.right - 1) / CHUNK_COLUMNS); c++) {
        const id = `${sheet}:${r}:${c}`;
        if (loaded.current.has(id)) continue;
        // Nothing to fetch beyond the used area.
        if (r * CHUNK_ROWS + 1 > info.rows || c * CHUNK_COLUMNS + 1 > info.columns) {
          loaded.current.add(id);
          continue;
        }
        loaded.current.add(id);
        wanted.push({
          top: r * CHUNK_ROWS + 1,
          left: c * CHUNK_COLUMNS + 1,
          bottom: (r + 1) * CHUNK_ROWS,
          right: (c + 1) * CHUNK_COLUMNS,
        });
      }
    if (!wanted.length) {
      if (!info.rows || !info.columns) setLoadState("ready");
      return;
    }
    // Results are kept even when the view moved on meanwhile: the chunks are
    // already marked as loaded. Only a reload (new generation) drops them.
    const requested = generation.current;
    void Promise.all(
      wanted.map((range) =>
        invoke("sheet_cells", { session, range: { sheet, ...range } }),
      ),
    )
      .then((results) => {
        if (requested !== generation.current) return;
        for (const list of results)
          for (const cell of list) cells.current.set(key(sheet, cell.row, cell.column), cell);
        setLoadState("ready");
        setVersion((v) => v + 1);
      })
      .catch((e) => {
        if (requested !== generation.current) return;
        loaded.current.clear();
        setLoadState((state) => state === "ready" ? state : "failed");
        setError(message(e));
      });
  }, [visibleReader, session, sheet, visible, info, frozenRows, frozenColumns, version]);

  /** Recalculated values can change anywhere: drop the cache and reload. */
  const refresh = useCallback((next?: SheetInfo[]) => {
    generation.current++;
    cells.current.clear();
    loaded.current.clear();
    if (next) setSheets(next);
    setVersion((v) => v + 1);
    setViewport((v) => ({ ...v }));
  }, []);

  const cellAt = (row: number, column: number) => cells.current.get(key(sheet, row, column));
  const selection = area(anchor, focus);

  const apply = useCallback(
    async (edits: { row: number; column: number; input: string }[], record = true) => {
      if (!session || !edits.length) return true;
      if (readOnly) return false;
      const previous = record ? {
          sheet,
          edits: edits.map((e) => ({
            row: e.row,
            column: e.column,
            input: cells.current.get(key(sheet, e.row, e.column))?.input ?? "",
          })),
        } : null;
      return trackEdit((async () => {
        try {
          const next = await invoke("sheet_set", { session, sheet, edits });
          if (previous) {
            undo.current.push(previous);
            if (undo.current.length > 100) undo.current.shift();
          }
          refresh(next);
          if (editable) autosave.changed();
          else trialEdited.current = true;
          return true;
        } catch (e) {
          setError(message(e));
          return false;
        }
      })());
    },
    [session, sheet, editable, readOnly, autosave, refresh],
  );
  const restructure = useCallback(
    async (change: Structure) => {
      if (!session) return;
      return trackEdit((async () => {
        try {
          const next = await invoke("sheet_restructure", { session, change });
          undo.current = [];
          refresh(next);
          autosave.changed();
          return true;
        } catch (e) {
          setError(message(e));
          return false;
        }
      })());
    },
    [session, autosave, refresh],
  );

  // Keep the active cell in view.
  const reveal = useCallback(
    (cell: Cell) => {
      const element = scroller.current;
      if (!element || !layout) return;
      const top = layout.rows.start(cell.row);
      const bottom = top + layout.rows.size(cell.row);
      const left = layout.columns.start(cell.column);
      const right = left + layout.columns.size(cell.column);
      const viewTop = element.scrollTop + frozenHeight;
      const viewBottom = element.scrollTop + element.clientHeight - HEADER_HEIGHT;
      const viewLeft = element.scrollLeft + frozenWidth;
      const viewRight = element.scrollLeft + element.clientWidth - ROW_HEADER_WIDTH;
      if (cell.row > frozenRows) {
        if (top < viewTop) element.scrollTop = top - frozenHeight;
        else if (bottom > viewBottom) element.scrollTop = bottom - element.clientHeight + HEADER_HEIGHT;
      }
      if (cell.column > frozenColumns) {
        if (left < viewLeft) element.scrollLeft = left - frozenWidth;
        else if (right > viewRight) element.scrollLeft = right - element.clientWidth + ROW_HEADER_WIDTH;
      }
    },
    [layout, frozenHeight, frozenWidth, frozenRows, frozenColumns],
  );
  const move = useCallback(
    (to: Cell, extend = false) => {
      if (!layout) return;
      const next = {
        row: Math.min(Math.max(1, to.row), layout.rows.count),
        column: Math.min(Math.max(1, to.column), layout.columns.count),
      };
      setFocus(next);
      if (!extend) setAnchor(next);
      reveal(next);
    },
    [layout, reveal],
  );

  // The formula bar follows the active cell.
  useEffect(() => {
    setFormula(null);
  }, [focus.row, focus.column, sheet]);
  useEffect(() => {
    if (visibleReader && autoFocus && !editing) input.current?.focus({ preventScroll: true });
  }, [visibleReader, autoFocus, focus, editing, book]);
  useEffect(() => {
    if (!visibleReader) setMenu(null);
  }, [visibleReader]);

  // Status bar: sum, average and count of the selection.
  useEffect(() => {
    if (!visibleReader || !session) return;
    const size = (selection.bottom - selection.top + 1) * (selection.right - selection.left + 1);
    if (size < 2 || size > 20000) {
      setSummary(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void invoke("sheet_cells", { session, range: { sheet, ...selection } })
        .then((list) => setSummary(summarize(list)))
        .catch(() => setSummary(null));
    }, 150);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleReader, session, sheet, selection.top, selection.left, selection.bottom, selection.right, version]);

  function startEditing(value: string, arrows: boolean) {
    if (readOnly) return;
    const element = input.current;
    if (!element) return;
    element.value = value;
    setEditing({ value, arrows });
    requestAnimationFrame(() => {
      if (!activity.current.active || input.current !== element) return;
      element.focus();
      element.setSelectionRange(value.length, value.length);
    });
  }
  async function commit(value: string, then?: Cell) {
    if (cellCommit.current) return cellCommit.current;
    const current = cellAt(focus.row, focus.column)?.input ?? "";
    const saving = (async () => {
      if (!readOnly && value !== current &&
          !(await apply([{ row: focus.row, column: focus.column, input: value }]))) return false;
      setEditing(null);
      setFormula(null);
      if (input.current) input.current.value = "";
      if (then) move(then);
      return true;
    })();
    cellCommit.current = saving;
    try {
      return await saving;
    } finally {
      cellCommit.current = null;
    }
  }
  function cancel() {
    setEditing(null);
    if (input.current) input.current.value = "";
  }

  async function copy() {
    if (!session) return;
    const list = await invoke("sheet_cells", { session, range: { sheet, ...selection } });
    const map = new Map(list.map((c) => [`${c.row}:${c.column}`, c.text]));
    const rows: string[][] = [];
    for (let r = selection.top; r <= Math.min(selection.bottom, selection.top + 400); r++) {
      const row: string[] = [];
      for (let c = selection.left; c <= Math.min(selection.right, selection.left + 200); c++)
        row.push(map.get(`${r}:${c}`) ?? "");
      rows.push(row);
    }
    await copyText(toTsv(rows));
  }
  async function paste() {
    if (readOnly) return;
    const text = await navigator.clipboard.readText();
    if (!text || !activity.current.active || input.current?.closest("[inert]")) return;
    const rows = fromTsv(text);
    const edits = rows.flatMap((row, r) =>
      row.map((value, c) => ({ row: focus.row + r, column: focus.column + c, input: value })),
    );
    await apply(edits.slice(0, 20000));
    move({ row: focus.row, column: focus.column });
    setFocus({
      row: focus.row + rows.length - 1,
      column: focus.column + Math.max(...rows.map((r) => r.length)) - 1,
    });
  }
  async function clearSelection() {
    if (readOnly) return;
    const edits: { row: number; column: number; input: string }[] = [];
    for (let r = selection.top; r <= selection.bottom && edits.length < 20000; r++)
      for (let c = selection.left; c <= selection.right && edits.length < 20000; c++)
        if (cellAt(r, c)?.input) edits.push({ row: r, column: c, input: "" });
    await apply(edits);
  }
  async function undoLast() {
    const last = undo.current.at(-1);
    if (!last || last.sheet !== sheet) return;
    undo.current.pop();
    if (!(await apply(last.edits, false))) undo.current.push(last);
  }

  function keydown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    const native = event.nativeEvent;
    if (event.defaultPrevented || native.isComposing || event.keyCode === 229)
      return;
    if (event.key === "Escape" && native.repeat) {
      event.preventDefault();
      return;
    }
    const value = event.currentTarget.value;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && event.key === "Tab") return;
    if (editing) {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      } else if (event.key === "Enter" && !event.altKey) {
        event.preventDefault();
        void commit(value, { row: focus.row + (event.shiftKey ? -1 : 1), column: focus.column });
      } else if (event.key === "Tab") {
        event.preventDefault();
        void commit(value, { row: focus.row, column: focus.column + (event.shiftKey ? -1 : 1) });
      } else if (editing.arrows && event.key.startsWith("Arrow")) {
        event.preventDefault();
        const d = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[
          event.key
        ] ?? [0, 0];
        void commit(value, { row: focus.row + d[0], column: focus.column + d[1] });
      }
      return;
    }
    const step = (dr: number, dc: number) => {
      event.preventDefault();
      if (mod && layout) {
        // Jump to the edge of the used area.
        const target = {
          row: dr ? (dr > 0 ? Math.max(info?.rows ?? 1, 1) : 1) : focus.row,
          column: dc ? (dc > 0 ? Math.max(info?.columns ?? 1, 1) : 1) : focus.column,
        };
        move(target, event.shiftKey);
      } else move({ row: focus.row + dr, column: focus.column + dc }, event.shiftKey);
    };
    switch (event.key) {
      case "ArrowUp":
        return step(-1, 0);
      case "ArrowDown":
        return step(1, 0);
      case "ArrowLeft":
        return step(0, -1);
      case "ArrowRight":
        return step(0, 1);
      case "Tab":
        return step(0, event.shiftKey ? -1 : 1);
      case "Enter":
        return step(event.shiftKey ? -1 : 1, 0);
      case "PageDown":
        return step(Math.max(1, Math.floor(viewport.height / 20) - 2), 0);
      case "PageUp":
        return step(-Math.max(1, Math.floor(viewport.height / 20) - 2), 0);
      case "Home":
        event.preventDefault();
        return move({ row: mod ? 1 : focus.row, column: 1 }, event.shiftKey);
      case "F2":
        event.preventDefault();
        return startEditing(cellAt(focus.row, focus.column)?.input ?? "", false);
      case "Delete":
      case "Backspace":
        event.preventDefault();
        return void clearSelection();
      case "Escape":
        event.preventDefault();
        event.stopPropagation();
        return onClose();
    }
    if (mod) {
      const k = event.key.toLowerCase();
      if (k === "c") {
        event.preventDefault();
        void copy().catch((e) => setError(message(e)));
      } else if (k === "v") {
        event.preventDefault();
        void paste().catch((e) => setError(message(e)));
      } else if (k === "z") {
        event.preventDefault();
        void undoLast();
      } else if (k === "a") {
        event.preventDefault();
        setAnchor({ row: 1, column: 1 });
        setFocus({ row: Math.max(info?.rows ?? 1, 1), column: Math.max(info?.columns ?? 1, 1) });
      } else if (k === "s") {
        event.preventDefault();
        void autosave.flush();
      }
    }
  }

  // Scroll and size.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!visibleReader || !element) return;
    const update = () =>
      setViewport({
        top: element.scrollTop,
        left: element.scrollLeft,
        width: element.clientWidth - ROW_HEADER_WIDTH,
        height: element.clientHeight - HEADER_HEIGHT,
      });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    element.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", update);
    };
  }, [book, visibleReader]);

  // Mouse selection.
  const dragging = useRef(false);
  const cellFromPoint = (event: React.MouseEvent): Cell | null => {
    const element = scroller.current;
    if (!element || !layout) return null;
    const rect = element.getBoundingClientRect();
    const x = event.clientX - rect.left - ROW_HEADER_WIDTH;
    const y = event.clientY - rect.top - HEADER_HEIGHT;
    const column =
      x < frozenWidth ? layout.columns.at(x) : layout.columns.at(x + element.scrollLeft);
    const row = y < frozenHeight ? layout.rows.at(y) : layout.rows.at(y + element.scrollTop);
    return { row, column };
  };
  function mouseDown(event: React.MouseEvent) {
    if (event.button !== 0) return;
    const element = scroller.current!;
    const rect = element.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x > element.clientWidth || y > element.clientHeight) return; // scrollbars
    const cell = cellFromPoint(event);
    if (!cell || !layout) return;
    event.preventDefault();
    input.current?.focus({ preventScroll: true });
    if (editing) void commit(input.current?.value ?? "");
    if (y < HEADER_HEIGHT && x >= ROW_HEADER_WIDTH) {
      // Column header: the whole column.
      setAnchor({ row: 1, column: cell.column });
      setFocus({ row: layout.rows.count, column: cell.column });
      return;
    }
    if (x < ROW_HEADER_WIDTH && y >= HEADER_HEIGHT) {
      setAnchor({ row: cell.row, column: 1 });
      setFocus({ row: cell.row, column: layout.columns.count });
      return;
    }
    if (x < ROW_HEADER_WIDTH || y < HEADER_HEIGHT) return;
    setFocus(cell);
    if (!event.shiftKey) setAnchor(cell);
    dragging.current = true;
  }
  function mouseMove(event: React.MouseEvent) {
    if (!dragging.current) return;
    const cell = cellFromPoint(event);
    if (cell) setFocus(cell);
  }
  useEffect(() => {
    const up = () => (dragging.current = false);
    window.addEventListener("mouseup", up);
    return () => window.removeEventListener("mouseup", up);
  }, []);

  const contextItems = sheetContextItems(editable, selection, {
    copy,
    paste,
    clear: clearSelection,
    restructure: async (change) => {
      await restructure(change);
    },
  });

  if (error && !book)
    return (
      <section className="sheet-view" aria-label="シート">
        <p role="alert" className="error">
          {error}
        </p>
        <button onClick={() => setLoadKey((key) => key + 1)}>再試行</button>
      </section>
    );
  if (!book || !info || !layout || !visible)
    return (
      <section className="sheet-view" aria-label="シート">
        <p className="sheet-loading" role="status">
          シートを読み込んでいます…
        </p>
      </section>
    );

  const active = cellAt(focus.row, focus.column);
  const shownFormula = formula ?? (editing ? editing.value : (active?.input ?? ""));
  const x = (c: number) => layout.columns.start(c);
  const y = (r: number) => layout.rows.start(r);
  const w = (c: number, span = 1) => layout.columns.start(c + span) - layout.columns.start(c);
  const h = (r: number, span = 1) => layout.rows.start(r + span) - layout.rows.start(r);

  function renderCells(rows: [number, number], columns: [number, number], offsetX: number, offsetY: number) {
    const out: React.ReactNode[] = [];
    for (let r = rows[0]; r <= rows[1]; r++)
      for (let c = columns[0]; c <= columns[1]; c++) {
        if (merged.covered.has(`${r}:${c}`)) continue;
        const cell = cellAt(r, c);
        const span = merged.anchors.get(`${r}:${c}`);
        if (!cell && !span) continue;
        const align =
          cell?.align ??
          (cell?.kind === "number" ? "right" : cell?.kind === "boolean" || cell?.kind === "error" ? "center" : "left");
        // Like Excel, left-aligned text runs on over empty cells to its right.
        let reach = span?.columns ?? 1;
        if (!span && cell?.text && align === "left" && !cell.wrap && cell.kind === "text")
          while (
            reach < 12 &&
            c + reach <= columns[1] &&
            !cellAt(r, c + reach)?.text &&
            !merged.covered.has(`${r}:${c + reach}`) &&
            !merged.anchors.has(`${r}:${c + reach}`)
          )
            reach++;
        out.push(
          <div
            key={`${r}:${c}`}
            data-cell={cellName(r, c)}
            className={`sheet-cell${cell?.wrap ? " wrap" : ""}${cell?.kind === "error" ? " error-value" : ""}`}
            style={{
              left: x(c) - offsetX,
              top: y(r) - offsetY,
              width: w(c, reach),
              height: h(r, span?.rows ?? 1),
              textAlign: align as React.CSSProperties["textAlign"],
              fontWeight: cell?.bold ? 700 : undefined,
              fontStyle: cell?.italic ? "italic" : undefined,
              textDecoration:
                [cell?.underline && "underline", cell?.strike && "line-through"].filter(Boolean).join(" ") ||
                undefined,
              color: cell?.color ?? undefined,
              background: cell?.fill ?? undefined,
              zIndex: span ? 1 : undefined,
            }}
          >
            {cell?.text}
          </div>,
        );
      }
    return out;
  }

  const selectionBox = (offsetX: number, offsetY: number) => {
    const s = selection;
    const anchorSpan = merged.anchors.get(`${focus.row}:${focus.column}`);
    return (
      <>
        {(s.bottom > s.top || s.right > s.left) && (
          <div
            className="sheet-selection"
            style={{
              left: x(s.left) - offsetX,
              top: y(s.top) - offsetY,
              width: x(s.right + 1) - x(s.left),
              height: y(s.bottom + 1) - y(s.top),
            }}
          />
        )}
        <div
          className="sheet-active"
          style={{
            left: x(focus.column) - offsetX,
            top: y(focus.row) - offsetY,
            width: w(focus.column, anchorSpan?.columns ?? 1),
            height: h(focus.row, anchorSpan?.rows ?? 1),
          }}
        />
      </>
    );
  };

  const bodyRows: [number, number] = [Math.max(visible.top, frozenRows + 1), visible.bottom];
  const bodyColumns: [number, number] = [Math.max(visible.left, frozenColumns + 1), visible.right];
  const headerColumns: number[] = [];
  for (let c = 1; c <= frozenColumns; c++) headerColumns.push(c);
  for (let c = bodyColumns[0]; c <= bodyColumns[1]; c++) headerColumns.push(c);
  const headerRows: number[] = [];
  for (let r = 1; r <= frozenRows; r++) headerRows.push(r);
  for (let r = bodyRows[0]; r <= bodyRows[1]; r++) headerRows.push(r);
  const inSelection = {
    row: (r: number) => r >= selection.top && r <= selection.bottom,
    column: (c: number) => c >= selection.left && c <= selection.right,
  };

  return (
    <section className="sheet-view" aria-label="シート">
      <div className="sheet-bar">
        <span className="sheet-name-box" aria-label="選択中のセル">
          {selection.top === selection.bottom && selection.left === selection.right
            ? cellName(focus.row, focus.column)
            : `${cellName(selection.top, selection.left)}:${cellName(selection.bottom, selection.right)}`}
        </span>
        <span className="sheet-fx">fx</span>
        <input
          className="sheet-formula"
          aria-label="数式バー"
          value={shownFormula}
          readOnly={readOnly}
          onChange={(e) => setFormula(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              e.preventDefault();
              const value = e.currentTarget.value;
              void commit(value, { row: focus.row + 1, column: focus.column });
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setFormula(null);
              input.current?.focus();
            }
          }}
        />
        <span
          className="document-save-state"
          data-state={editable ? autosave.state : "read-only"}
          role="status"
        >
          {editable ? saveStateLabels[autosave.state] : "保存されません"}
        </span>
      </div>
      {!editable && !readOnly && (
        <p className="document-notice">
          Excel ファイルは閲覧モードです。セルを編集して再計算を試せますが、元のファイルには保存されません。
        </p>
      )}
      {autosave.state === "conflict" && (
        <div className="document-notice document-conflict" role="alert">
          <span>このファイルはほかのアプリで変更されています。編集内容はまだ保存されていません。</span>
          <button
            onClick={() => {
              autosave.reset();
              setLoadKey((k) => k + 1);
            }}
          >
            ファイルの内容を読み込む
          </button>
          <button className="primary" onClick={() => void autosave.overwrite()}>
            この内容で上書き
          </button>
        </div>
      )}
      {(error || autosave.error) && (
        <p role="alert" className="error">
          {error || autosave.error}
        </p>
      )}
      <div
        ref={scroller}
        className="sheet-scroller"
        onMouseDown={mouseDown}
        onMouseMove={mouseMove}
        onDoubleClick={(event) => {
          const cell = cellFromPoint(event);
          if (cell && cell.row === focus.row && cell.column === focus.column)
            startEditing(cellAt(cell.row, cell.column)?.input ?? "", false);
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          const cell = cellFromPoint(event);
          if (
            cell &&
            !(cell.row >= selection.top && cell.row <= selection.bottom && cell.column >= selection.left && cell.column <= selection.right)
          ) {
            setAnchor(cell);
            setFocus(cell);
          }
          setMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        <div
          className="sheet-canvas"
          style={{
            width: ROW_HEADER_WIDTH + layout.columns.total,
            height: HEADER_HEIGHT + layout.rows.total,
          }}
        >
          {/*
            Headers and frozen panes are sticky blocks stacked at the top-left
            (each cancels its own height with a negative margin); the cells
            that scroll both ways are positioned absolutely underneath.
          */}
          <div
            className="sheet-column-headers"
            style={{ width: ROW_HEADER_WIDTH + layout.columns.total }}
          >
            <div
              className="sheet-header-pin"
              style={{ width: ROW_HEADER_WIDTH + frozenWidth }}
            >
              {headerColumns
                .filter((c) => c <= frozenColumns)
                .map((c) => (
                  <div
                    key={c}
                    className={inSelection.column(c) ? "selected" : undefined}
                    style={{ left: ROW_HEADER_WIDTH + x(c), width: w(c) }}
                  >
                    {columnName(c)}
                  </div>
                ))}
            </div>
            {headerColumns
              .filter((c) => c > frozenColumns)
              .map((c) => (
                <div
                  key={c}
                  className={inSelection.column(c) ? "selected" : undefined}
                  style={{ left: ROW_HEADER_WIDTH + x(c), width: w(c) }}
                >
                  {columnName(c)}
                </div>
              ))}
          </div>
          <div
            className="sheet-row-headers"
            style={{
              height: HEADER_HEIGHT + layout.rows.total,
              marginBottom: -(HEADER_HEIGHT + layout.rows.total),
            }}
          >
            <div
              className="sheet-header-pin"
              style={{ height: HEADER_HEIGHT + frozenHeight }}
            >
              {headerRows
                .filter((r) => r <= frozenRows)
                .map((r) => (
                  <div
                    key={r}
                    className={inSelection.row(r) ? "selected" : undefined}
                    style={{ top: HEADER_HEIGHT + y(r), height: h(r) }}
                  >
                    {r}
                  </div>
                ))}
            </div>
            {headerRows
              .filter((r) => r > frozenRows)
              .map((r) => (
                <div
                  key={r}
                  className={inSelection.row(r) ? "selected" : undefined}
                  style={{ top: HEADER_HEIGHT + y(r), height: h(r) }}
                >
                  {r}
                </div>
              ))}
          </div>
          {frozenRows > 0 && (
            <div
              className="sheet-frozen-rows"
              style={{
                width: ROW_HEADER_WIDTH + layout.columns.total,
                height: frozenHeight,
                marginBottom: -frozenHeight,
                top: HEADER_HEIGHT,
              }}
            >
              <div className="sheet-cells" style={{ left: ROW_HEADER_WIDTH }}>
                {renderCells([1, frozenRows], bodyColumns, 0, 0)}
                {selectionBox(0, 0)}
              </div>
              {frozenColumns > 0 && (
                <div
                  className="sheet-frozen-corner"
                  style={{
                    width: ROW_HEADER_WIDTH + frozenWidth,
                    height: frozenHeight,
                  }}
                >
                  <div className="sheet-cells" style={{ left: ROW_HEADER_WIDTH }}>
                    {renderCells([1, frozenRows], [1, frozenColumns], 0, 0)}
                    {selectionBox(0, 0)}
                  </div>
                </div>
              )}
            </div>
          )}
          {frozenColumns > 0 && (
            <div
              className="sheet-frozen-columns"
              style={{
                width: ROW_HEADER_WIDTH + frozenWidth,
                height: HEADER_HEIGHT + layout.rows.total,
                marginBottom: -(HEADER_HEIGHT + layout.rows.total),
              }}
            >
              <div
                className="sheet-cells"
                style={{ left: ROW_HEADER_WIDTH, top: HEADER_HEIGHT }}
              >
                {renderCells(bodyRows, [1, frozenColumns], 0, 0)}
                {selectionBox(0, 0)}
              </div>
            </div>
          )}
          {/* Cells that scroll both ways */}
          <div
            className="sheet-layer"
            style={{
              left: ROW_HEADER_WIDTH,
              top: HEADER_HEIGHT,
              width: layout.columns.total,
              height: layout.rows.total,
            }}
          >
            {/* Grid lines for the visible area; filled cells draw their own. */}
            {Array.from({ length: bodyColumns[1] - bodyColumns[0] + 1 }, (_, i) => (
              <div
                key={`v${i}`}
                className="sheet-line-v"
                style={{ left: x(bodyColumns[0] + i + 1) - 1 }}
              />
            ))}
            {Array.from({ length: bodyRows[1] - bodyRows[0] + 1 }, (_, i) => (
              <div
                key={`h${i}`}
                className="sheet-line-h"
                style={{ top: y(bodyRows[0] + i + 1) - 1 }}
              />
            ))}
            {renderCells(bodyRows, bodyColumns, 0, 0)}
            {selectionBox(0, 0)}
            <textarea
              ref={input}
              className={`sheet-input${editing ? " editing" : ""}`}
              aria-label={`${cellName(focus.row, focus.column)} の入力`}
              style={{
                left: x(focus.column),
                top: y(focus.row),
                minWidth: w(focus.column),
                height: editing ? undefined : h(focus.row),
                minHeight: h(focus.row),
              }}
              onKeyDown={keydown}
              readOnly={readOnly}
              onInput={(event) => {
                if (readOnly) return;
                const value = event.currentTarget.value;
                if (!editing) setEditing({ value, arrows: true });
                else setEditing({ ...editing, value });
              }}
              onCompositionStart={() => {
                if (!readOnly && !editing) setEditing({ value: "", arrows: true });
              }}
              onBlur={(event) => {
                if (editing && !scroller.current?.contains(event.relatedTarget as Node))
                  void commit(event.currentTarget.value);
              }}
              spellCheck={false}
            />
          </div>
        </div>
      </div>
      <SheetStatusBar
        sheets={sheets}
        sheet={sheet}
        summary={summary}
        onSheet={(index) => {
          setSheet(index);
          setAnchor({ row: 1, column: 1 });
          setFocus({ row: 1, column: 1 });
          scroller.current?.scrollTo(0, 0);
        }}
      />
      {visibleReader && menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          title="セル"
          groups={contextItems}
          onClose={() => {
            setMenu(null);
            input.current?.focus();
          }}
          onError={setError}
        />
      )}
    </section>
  );
}
