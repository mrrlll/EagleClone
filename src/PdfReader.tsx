import { isEditableTarget, shouldIgnoreKey } from "./keyboard";
import { copyText } from "./clipboard";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type CSSProperties,
  type Ref,
} from "react";

import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import { installPdfViewerStyles } from "./pdfViewerStyles";
import "./pdf-reader.css";
import { PdfOutline, type OutlineEntry } from "./PdfOutline";
import { PdfThumbnails } from "./PdfThumbnails";
import { ColumnResizer } from "./ColumnResizer";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { joinWrappedLines } from "./joinWrappedLines";
import {
  readPdfPanel,
  savePdfPanel,
  type PdfPanelTab,
} from "./viewer/pdfPanel";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Icon } from "./Icon";
import { notifyError } from "./app/useNotifications";
import type { Asset } from "./generated/Asset";
import type { ReaderHandle } from "./viewer/ReaderHandle";
import {
  defaultPdfView,
  pdfScroll,
  pdfSpread,
  readPdfPosition,
  savePdfPosition,
  type PdfViewMode,
} from "./viewer/pdfPosition";
import { pdfLocation, type PdfLocation } from "./viewer/pdfNavigation";
import type {
  PDFViewer,
  PDFLinkService,
  EventBus,
} from "pdfjs-dist/web/pdf_viewer.mjs";

installPdfViewerStyles();

const zoomPresets = {
  "page-width": "幅に合わせる",
  "page-fit": "ページ全体",
  "page-actual": "実際のサイズ",
  auto: "自動",
  "page-height": "高さに合わせる",
};
const zoomSteps = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(String);
const fitScales = ["page-width", "page-fit", "auto", "page-height"];

function refit(viewer: PDFViewer, page: number) {
  const scale = viewer.currentScaleValue;
  if (!scale || !fitScales.includes(scale)) return;
  viewer.currentScaleValue = scale;
  if (viewer.currentPageNumber !== page) viewer.currentPageNumber = page;
}

type FindCount = { current: number; total: number };
type FindResult = FindCount & { missing?: boolean; wrapped?: string };

function loadError(error: unknown) {
  const name = error instanceof Error ? error.name : "";
  switch (name) {
    case "InvalidPDFException":
      return "PDFが破損しているか、PDFの形式が正しくありません。";
    case "MissingPDFException":
    case "ResponseException":
      return "PDFが見つからないか、参照先を読み取れません。";
    case "PasswordException":
      return "PDFのパスワードを確認できませんでした。";
    default:
      return error instanceof PdfReadError
        ? error.message
        : "PDFを読み込めませんでした。参照先を確認してください。";
  }
}

class PdfReadError extends Error {}

export default function PdfReader({
  asset,
  onClose,
  ref,
}: {
  asset: Asset;
  onClose?: () => void;
  ref?: Ref<ReaderHandle>;
}) {
  const root = useRef<HTMLElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const pageInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchQuery = useRef("");
  const searchOptions = useRef({ caseSensitive: false, entireWord: false });
  const history = useRef<{ back: PdfLocation[]; forward: PdfLocation[] }>({
    back: [],
    forward: [],
  });
  const historyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [backPage, setBackPage] = useState<number>();
  const [context, setContext] = useState<{
    x: number;
    y: number;
    page: number;
    text: string;
  }>();
  const closeContext = useCallback(() => setContext(undefined), []);
  const [viewMode, setViewMode] = useState<PdfViewMode>(defaultPdfView);
  const viewMenu = useRef<HTMLDetailsElement>(null);
  const viewMenuButton = useRef<HTMLElement>(null);
  const rememberJump = useCallback((position: PdfLocation) => {
    const { back, forward } = history.current;
    back.push(position);
    if (back.length > 50) back.shift();
    forward.length = 0;
    clearTimeout(historyTimer.current);
    setBackPage(position.page);
    historyTimer.current = setTimeout(() => setBackPage(undefined), 8000);
  }, []);
  useEffect(() => {
    container.current?.focus({ preventScroll: true });
  }, [asset.id]);
  const pages = useRef<HTMLDivElement>(null);
  const engine = useRef<{
    viewer: PDFViewer;
    links: PDFLinkService;
    bus: EventBus;
  } | null>(null);
  const passwordCallback = useRef<((value: string) => void) | null>(null);
  const flush = useRef<() => void>(() => {});
  useImperativeHandle(
    ref,
    () => ({
      flush: () => {
        flush.current();
        return true;
      },
    }),
    [],
  );
  const [page, setPage] = useState(1),
    [zoom, setZoom] = useState({ value: "page-width", percent: 100 }),
    [count, setCount] = useState(0),
    [labels, setLabels] = useState<string[] | null>(null),
    [pageDraft, setPageDraft] = useState<string | null>(null),
    [invalidPage, setInvalidPage] = useState(false),
    [query, setQuery] = useState(""),
    [result, setResult] = useState<FindResult | null>(null),
    [options, setOptions] = useState(searchOptions.current),
    [error, setError] = useState(""),
    [attempt, retry] = useState(0),
    [ready, setReady] = useState(false),
    [outline, setOutline] = useState<OutlineEntry[]>([]),
    [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null),
    [panel, setPanel] = useState(readPdfPanel),
    [compact, setCompact] = useState(false),
    [drawerDismissed, setDrawerDismissed] = useState(false),
    [searchOpen, setSearchOpen] = useState(false),
    [password, setPassword] = useState(""),
    [needsPassword, setNeedsPassword] = useState(false),
    [wrongPassword, setWrongPassword] = useState(false);
  const panelId = useId();
  const panelOpen =
    ready &&
    !!pdfDocument &&
    (panel.open ?? outline.length > 0) &&
    !(compact && drawerDismissed);
  const panelTab = panel.tab ?? (outline.length ? "outline" : "thumbnails");
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      setCompact(entry.contentRect.width < 600);
    });
    observer.observe(root.current!);
    const sync = () => setPanel(readPdfPanel());
    window.addEventListener("storage", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    if (!invalidPage) return;
    const timer = setTimeout(() => setInvalidPage(false), 1500);
    return () => clearTimeout(timer);
  }, [invalidPage]);
  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    let destroy: () => void = () => {};
    let positionTimer: ReturnType<typeof setTimeout> | undefined;
    let savePending = () => {};
    let restoreObserver: ResizeObserver | undefined;
    let fitObserver: ResizeObserver | undefined;
    let fitFrame = 0;
    let restoringPage: number | undefined;
    setReady(false);
    setError("");
    setNeedsPassword(false);
    setWrongPassword(false);
    setCount(0);
    setPage(1);
    setLabels(null);
    setPageDraft(null);
    setOutline([]);
    setPdfDocument(null);
    setDrawerDismissed(false);
    setResult(null);
    setViewMode(defaultPdfView);
    setBackPage(undefined);
    history.current = { back: [], forward: [] };
    passwordCallback.current = null;
    const fail = (error: unknown) => {
      if (disposed) return;
      setReady(false);
      setNeedsPassword(false);
      setError(loadError(error));
    };
    flush.current = () => savePending();
    const flushOnHide = () => {
      if (document.hidden) savePending();
    };
    document.addEventListener("visibilitychange", flushOnHide);
    async function load() {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const {
        PDFViewer,
        PDFLinkService,
        PDFFindController,
        EventBus,
        FindState,
      } = await import("pdfjs-dist/web/pdf_viewer.mjs");
      if (disposed) return;
      const bus = new EventBus();
      class ReaderLinks extends PDFLinkService {
        override addLinkAttributes(link: HTMLAnchorElement, url: string) {
          const parsed = URL.parse(url);
          const allowed =
            parsed && ["http:", "https:", "mailto:"].includes(parsed.protocol);
          link.title = `${allowed ? "既定のアプリで開く" : "開けないリンク"}: ${url}`;
          if (!allowed) return;
          link.href = "#";
          const open = (event: MouseEvent) => {
            event.preventDefault();
            if (event.button < 2)
              void invoke("open_link", { url: parsed.href }).catch((error) =>
                notifyError(
                  error instanceof Error ? error.message : String(error),
                ),
              );
          };
          link.onclick = link.onauxclick = open;
        }
        override async goToDestination(
          dest: Parameters<PDFLinkService["goToDestination"]>[0],
        ) {
          if (disposed || !initialized) return;
          const scroll = container.current!;
          const before = pdfLocation(viewer, scroll);
          try {
            await super.goToDestination(dest);
            if (disposed) return;
            const after = pdfLocation(viewer, scroll);
            if (
              before.page !== after.page ||
              before.left !== after.left ||
              before.top !== after.top
            )
              rememberJump(before);
            scroll.focus({ preventScroll: true });
          } catch (error) {
            if (!disposed) notifyError(String(error));
          }
        }
      }
      const links = new ReaderLinks({ eventBus: bus });
      const find = new PDFFindController({ eventBus: bus, linkService: links });
      const viewer = new PDFViewer({
        container: container.current!,
        viewer: pages.current!,
        eventBus: bus,
        linkService: links,
        findController: find,
        textLayerMode: 1,
        annotationMode: 1,
      });
      fitObserver = new ResizeObserver(() => {
        cancelAnimationFrame(fitFrame);
        fitFrame = requestAnimationFrame(() => {
          if (initialized && !disposed)
            refit(viewer, restoringPage ?? viewer.currentPageNumber);
        });
      });
      fitObserver.observe(container.current!);
      links.setViewer(viewer);
      engine.current = { viewer, links, bus };
      let initialized = false;
      savePending = () => {
        if (positionTimer === undefined) return;
        clearTimeout(positionTimer);
        positionTimer = undefined;
        savePdfPosition(asset.id, {
          page: restoringPage ?? viewer.currentPageNumber,
          scale: viewer.currentScaleValue ?? "page-width",
          rotation: viewer.pagesRotation,
          scrollMode: viewer.scrollMode,
          spreadMode: viewer.spreadMode,
        });
      };
      const scheduleSave = () => {
        if (!initialized || disposed) return;
        clearTimeout(positionTimer);
        positionTimer = setTimeout(savePending, 200);
      };
      const syncViewMode = () => {
        if (disposed) return;
        setViewMode({
          rotation: viewer.pagesRotation,
          scrollMode: viewer.scrollMode,
          spreadMode: viewer.spreadMode,
        });
        scheduleSave();
      };
      for (const event of [
        "rotationchanging",
        "scrollmodechanged",
        "spreadmodechanged",
      ])
        bus.on(event, syncViewMode);
      bus.on("pagesinit", () => {
        if (!disposed) {
          const stored = readPdfPosition(asset.id);
          viewer.scrollMode = stored?.scrollMode ?? pdfScroll.continuous;
          viewer.spreadMode = stored?.spreadMode ?? pdfSpread.single;
          viewer.pagesRotation = stored?.rotation ?? 0;
          viewer.currentScaleValue = stored?.scale ?? "page-width";
          const target = Math.min(stored?.page ?? 1, viewer.pagesCount);
          if (target > 1) {
            restoringPage = target;
            viewer.currentPageNumber = target;
            refit(viewer, target);
            // With range loading, earlier pages can change height as their
            // real dimensions arrive. Keep the restored page in view while
            // layout settles, until the reader starts interacting with it.
            restoreObserver = new ResizeObserver(() => {
              if (!disposed && restoringPage !== undefined)
                viewer.currentPageNumber = restoringPage;
            });
            restoreObserver.observe(pages.current!);
            restoreObserver.observe(container.current!);
            const release = () => {
              restoreObserver?.disconnect();
              restoringPage = undefined;
            };
            for (const event of ["pointerdown", "wheel", "keydown"])
              root.current?.addEventListener(event, release, {
                signal: controller.signal,
              });
          }
          initialized = true;
          syncViewMode();
          setReady(true);
        }
      });
      bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
        if (!disposed) setPage(pageNumber);
        scheduleSave();
      });
      bus.on("scalechanging", () => {
        if (!disposed)
          setZoom({
            value: viewer.currentScaleValue ?? "page-width",
            percent: Math.round(viewer.currentScale * 100),
          });
        scheduleSave();
      });
      bus.on(
        "updatefindmatchescount",
        ({ matchesCount }: { matchesCount: FindCount }) => {
          const active = find.state as { query: string } | null;
          if (!disposed && active?.query === searchQuery.current)
            setResult((previous) => ({ ...previous, ...matchesCount }));
        },
      );
      bus.on(
        "updatefindcontrolstate",
        ({
          state,
          previous,
          rawQuery,
          matchesCount,
        }: {
          state: number;
          previous: boolean;
          rawQuery: string;
          matchesCount: FindCount;
        }) => {
          if (disposed || !rawQuery || rawQuery !== searchQuery.current) return;
          setResult(
            state === FindState.PENDING
              ? null
              : {
                  ...matchesCount,
                  missing: state === FindState.NOT_FOUND,
                  wrapped:
                    state === FindState.WRAPPED
                      ? previous
                        ? "末尾に戻りました"
                        : "先頭に戻りました"
                      : undefined,
                },
          );
        },
      );
      const url = `${convertFileSrc(asset.id, "media")}?pdf=1`;
      const head = await fetch(url, {
        method: "HEAD",
        signal: controller.signal,
      });
      if (!head.ok)
        throw new PdfReadError(
          "PDFを読み込めません。参照先を確認してください。",
        );
      const length = Number(head.headers.get("content-length"));
      if (!length || length > 512 * 1024 * 1024)
        throw new PdfReadError("PDFのサイズを確認できません（上限512MiB）。");
      async function read(begin: number, end: number) {
        const chunks: Uint8Array[] = [];
        for (let start = begin; start < end; start += 1024 * 1024) {
          const stop = Math.min(start + 1024 * 1024, end);
          const response = await fetch(url, {
            headers: { Range: `bytes=${start}-${stop - 1}` },
            signal: controller.signal,
          });
          if (!response.ok)
            throw new PdfReadError(
              "PDFの読み込み中に参照先が変更されたか、読み取りに失敗しました。",
            );
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length !== stop - start)
            throw new PdfReadError("PDFを最後まで読み込めませんでした。");
          chunks.push(bytes);
        }
        const result = new Uint8Array(end - begin);
        let offset = 0;
        for (const bytes of chunks) {
          result.set(bytes, offset);
          offset += bytes.length;
        }
        return result;
      }
      class Transport extends pdfjs.PDFDataRangeTransport {
        override requestDataRange(begin: number, end: number) {
          void read(begin, end)
            .then((data) => {
              if (!disposed) this.onDataRange(begin, data);
            })
            .catch(fail);
        }
        override abort() {
          controller.abort();
        }
      }
      const transport = new Transport(
        length,
        await read(0, Math.min(length, 65536)),
        true,
      );
      const assets = new URL("/pdf-assets/", window.location.href).href;
      const task = pdfjs.getDocument({
        range: transport,
        rangeChunkSize: 65536,
        disableAutoFetch: true,
        disableStream: true,
        cMapUrl: `${assets}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${assets}standard_fonts/`,
        wasmUrl: `${assets}wasm/`,
        enableXfa: false,
      });
      task.onPassword = (update: (value: string) => void, reason: number) => {
        if (!disposed) {
          passwordCallback.current = update;
          setWrongPassword(
            reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD,
          );
          setNeedsPassword(true);
        }
      };
      destroy = () => {
        viewer.setDocument(null);
        links.setDocument(null);
        void task.destroy();
      };
      const document = await task.promise;
      if (disposed) {
        await task.destroy();
        return;
      }
      setCount(document.numPages);
      setPdfDocument(document);
      viewer.setDocument(document);
      links.setDocument(document);
      const [entries, pageLabels] = await Promise.all([
        document.getOutline(),
        document.getPageLabels(),
      ]);
      if (!disposed) {
        setLabels(pageLabels);
        viewer.setPageLabels(pageLabels);
        setOutline(entries ?? []);
      }
    }
    void load().catch(fail);
    return () => {
      savePending();
      disposed = true;
      restoreObserver?.disconnect();
      fitObserver?.disconnect();
      cancelAnimationFrame(fitFrame);
      clearTimeout(historyTimer.current);
      document.removeEventListener("visibilitychange", flushOnHide);
      controller.abort();
      destroy();
      engine.current = null;
    };
  }, [asset.id, attempt, rememberJump]);
  function search(text: string, again = false, previous = false) {
    engine.current?.bus.dispatch("find", {
      source: engine.current.viewer,
      type: again ? "again" : "",
      query: text,
      ...searchOptions.current,
      highlightAll: true,
      findPrevious: previous,
      matchDiacritics: false,
    });
  }
  useEffect(() => {
    if (!ready || !query) return;
    const timer = setTimeout(() => search(query), 180);
    return () => clearTimeout(timer);
  }, [query, ready, options]);
  useEffect(() => {
    const scroll = container.current;
    if (!scroll) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const viewer = engine.current?.viewer;
      if (!viewer || !event.deltaY) return;
      const delta =
        event.deltaY *
        (event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? scroll.clientHeight
            : 1);
      const target = Math.max(
        0.1,
        Math.min(
          25,
          viewer.currentScale *
            Math.exp(Math.max(-20, Math.min(20, -delta * 0.002))),
        ),
      );
      viewer.updateScale({
        scaleFactor: target / viewer.currentScale,
        origin: [event.clientX, event.clientY],
        drawingDelay: 150,
      });
    };
    scroll.addEventListener("wheel", wheel, { passive: false });
    return () => scroll.removeEventListener("wheel", wheel);
  }, []);
  function go(n: number) {
    if (n >= 1 && n <= count && engine.current) {
      const { viewer } = engine.current;
      viewer.currentPageNumber = n;
      refit(viewer, n);
      focusDocument();
    }
  }
  function jump(n: number) {
    const viewer = engine.current?.viewer;
    if (!viewer || n === viewer.currentPageNumber) return;
    rememberJump(pdfLocation(viewer, container.current!));
    viewer.currentPageNumber = n;
    refit(viewer, n);
  }
  function goHistory(direction: "back" | "forward") {
    const viewer = engine.current?.viewer;
    const links = engine.current?.links;
    if (!viewer || !links) return;
    const { back, forward } = history.current;
    const target = (direction === "back" ? back : forward).pop();
    if (!target) return;
    (direction === "back" ? forward : back).push(
      pdfLocation(viewer, container.current!),
    );
    viewer.currentPageNumber = target.page;
    refit(viewer, target.page);
    links.goToXY(target.page, target.left, target.top, {
      allowNegativeOffset: true,
    });
    clearTimeout(historyTimer.current);
    setBackPage(undefined);
    focusDocument();
  }
  function rotate(by: number) {
    const viewer = engine.current?.viewer;
    if (!viewer) return;
    viewer.pagesRotation = (viewer.pagesRotation + by + 360) % 360;
  }
  function finishViewMenu() {
    if (viewMenu.current) viewMenu.current.open = false;
    focusDocument();
  }
  function focusDocument() {
    container.current?.focus({ preventScroll: true });
  }
  function focusSearch() {
    setSearchOpen(true);
    requestAnimationFrame(() => {
      searchInput.current?.focus();
      searchInput.current?.select();
    });
  }
  function dismissDrawer() {
    if (compact) setDrawerDismissed(true);
    focusDocument();
  }
  function togglePanel() {
    if (!panelOpen && compact && drawerDismissed) {
      setDrawerDismissed(false);
    } else {
      setPanel(savePdfPanel(panel, { open: !panelOpen }));
    }
  }
  function commitPage() {
    if (pageDraft === null) return;
    const value = pageDraft.trim();
    const index = labels?.indexOf(value) ?? -1;
    const number =
      index >= 0 ? index + 1 : /^\d+$/.test(value) ? Number(value) : 0;
    setPageDraft(null);
    if (number < 1 || number > count) setInvalidPage(true);
    else jump(number);
  }
  function updateQuery(value: string) {
    searchQuery.current = value;
    setQuery(value);
    setResult(null);
    if (!value)
      engine.current?.bus.dispatch("findbarclose", { source: root.current });
  }
  function openFile(reveal: boolean) {
    void invoke("open_asset", { id: asset.id, reveal }).catch((error) =>
      notifyError(error instanceof Error ? error.message : String(error)),
    );
  }
  function handleKey(e: KeyboardEvent<HTMLElement>) {
    if (shouldIgnoreKey(e, "defaultPrevented", "isComposing")) return;
    const target = e.target as HTMLElement;
    const inDocument = container.current?.contains(target);
    const inSearch = target === searchInput.current;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (key === "escape") {
      e.preventDefault();
      if (viewMenu.current?.open) {
        viewMenu.current.open = false;
        viewMenuButton.current?.focus();
      } else if (inSearch && query) updateQuery("");
      else if (inSearch) {
        setSearchOpen(false);
        focusDocument();
      } else if (
        compact &&
        panelOpen &&
        (inDocument || target.closest(".pdf-panel"))
      ) {
        dismissDrawer();
      } else if (inDocument) onClose?.();
      else if (!needsPassword) focusDocument();
      return;
    }
    if (!ready || !engine.current) return;
    if (e.altKey) {
      if (
        !ctrl &&
        !e.shiftKey &&
        !isEditableTarget(target, "input,select") &&
        (key === "arrowleft" || key === "arrowright")
      ) {
        e.preventDefault();
        e.stopPropagation();
        goHistory(key === "arrowleft" ? "back" : "forward");
      }
      return;
    }
    if (ctrl && key === "f") {
      e.preventDefault();
      focusSearch();
    } else if (key === "f3" || (ctrl && key === "g" && inSearch)) {
      e.preventDefault();
      if (query) search(query, true, e.shiftKey);
      else focusSearch();
    } else if (ctrl && key === "g") {
      e.preventDefault();
      pageInput.current?.focus();
    } else if (inDocument) {
      const { viewer } = engine.current;
      if (ctrl && (key === "[" || key === "]")) {
        e.preventDefault();
        rotate(key === "]" ? 90 : -90);
      } else if (key === "home" || key === "end") {
        e.preventDefault();
        go(key === "home" ? 1 : count);
      } else if (
        !ctrl &&
        viewer.scrollMode === pdfScroll.page &&
        (key === "arrowleft" || key === "arrowright")
      ) {
        e.preventDefault();
        if (key === "arrowright") viewer.nextPage();
        else viewer.previousPage();
        refit(viewer, viewer.currentPageNumber);
      } else if (!ctrl && (key === "pageup" || key === "pagedown")) {
        e.preventDefault();
        const forward = key === "pagedown";
        if (
          viewer.currentScaleValue === "page-fit" ||
          viewer.scrollMode === pdfScroll.page
        ) {
          if (forward) viewer.nextPage();
          else viewer.previousPage();
          refit(viewer, viewer.currentPageNumber);
        } else {
          const scroll = container.current!;
          scroll.scrollBy(
            0,
            forward ? scroll.clientHeight : -scroll.clientHeight,
          );
        }
      } else if (!ctrl && ["+", "=", "-", "0", "f"].includes(key)) {
        e.preventDefault();
        if (key === "+" || key === "=") viewer.increaseScale();
        else if (key === "-") viewer.decreaseScale();
        else viewer.currentScaleValue = "page-fit";
      }
    }
  }
  const pageLabel = labels?.[page - 1] ?? String(page);
  const scale = zoom.value;
  const numberedScales =
    scale in zoomPresets || zoomSteps.includes(scale)
      ? zoomSteps
      : [...zoomSteps, scale].sort((a, b) => Number(a) - Number(b));
  const returnLabel =
    backPage === undefined
      ? ""
      : `${labels?.[backPage - 1] ?? backPage} ページへ戻る`;
  const contextActions: MenuItem[][] = context
    ? [
        context.text
          ? [
              {
                id: "copy-text",
                label: "コピー",
                icon: "copy",
                run: () => copyText(context.text),
              },
              {
                id: "copy-text-joined",
                label: "改行なしでコピー",
                icon: "copy",
                run: () =>
                  copyText(joinWrappedLines(context.text)),
              },
              {
                id: "find-text",
                label: "この語で文書内を検索",
                icon: "search",
                run: () => {
                  updateQuery(context.text);
                  focusSearch();
                },
              },
            ]
          : [],
        [
          {
            id: "copy-page",
            label: "このページ番号をコピー",
            icon: "copy",
            run: () =>
              copyText(
                labels?.[context.page - 1] ?? String(context.page),
              ),
          },
          {
            id: "open-pdf",
            label: "外部アプリで開く",
            icon: "popout",
            run: () => openFile(false),
          },
          {
            id: "rotate-left",
            label: "左に回転",
            icon: "rotateLeft",
            shortcut: "Ctrl+[",
            run: () => rotate(-90),
          },
          {
            id: "rotate-right",
            label: "右に回転",
            icon: "refresh",
            shortcut: "Ctrl+]",
            run: () => rotate(90),
          },
        ],
      ]
    : [];
  return (
    <section
      ref={root}
      tabIndex={-1}
      className="pdf-reader"
      aria-label="PDFビューアー"
      onKeyDown={handleKey}
    >
      <h2 className="sr-only">{asset.name}</h2>
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group pdf-navigation">
          <button
            disabled={!ready}
            aria-label="PDFのパネル"
            title="PDFのパネル"
            aria-pressed={panelOpen}
            aria-controls={panelOpen ? panelId : undefined}
            onClick={togglePanel}
          >
            <Icon name="sidebar" />
          </button>
          <button
            aria-label="PDFの前のページ"
            title="PDFの前のページ"
            disabled={!ready || page <= 1}
            onClick={() => go(page - 1)}
          >
            <Icon name="back" />
          </button>
          <input
            ref={pageInput}
            aria-label="PDFのページ番号"
            aria-invalid={invalidPage || undefined}
            title={
              invalidPage
                ? `1〜${count}のページ番号かラベルを入力してください`
                : "PDFのページ番号（Ctrl+G）"
            }
            type="text"
            inputMode={labels ? "text" : "numeric"}
            value={pageDraft ?? pageLabel}
            disabled={!ready}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              setInvalidPage(false);
              setPageDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                focusDocument();
              } else if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                setPageDraft(null);
              }
            }}
            onBlur={commitPage}
          />
          <span className="pdf-page-count">
            {pageLabel === String(page)
              ? `/ ${count || "…"}`
              : `(${page} / ${count})`}
          </span>
          <button
            aria-label="PDFの次のページ"
            title="PDFの次のページ"
            disabled={!ready || page >= count}
            onClick={() => go(page + 1)}
          >
            <Icon name="chevron" />
          </button>
        </div>
        <div className="pdf-toolbar-group pdf-zoom">
          <button
            aria-label="PDFを縮小"
            title="PDFを縮小"
            disabled={!ready}
            onClick={() => engine.current?.viewer.decreaseScale()}
          >
            <Icon name="minus" />
          </button>
          <button
            aria-label="PDFを拡大"
            title="PDFを拡大"
            disabled={!ready}
            onClick={() => engine.current?.viewer.increaseScale()}
          >
            <Icon name="plus" />
          </button>
          <select
            aria-label="PDFの倍率"
            value={scale}
            disabled={!ready}
            onChange={(e) => {
              if (engine.current)
                engine.current.viewer.currentScaleValue = e.target.value;
            }}
          >
            {Object.entries(zoomPresets).map(([value, label]) => (
              <option key={value} value={value}>
                {compact && value === "page-width" ? "幅" : label}
                {scale === value ? `（${zoom.percent}%）` : ""}
              </option>
            ))}
            {numberedScales.map((value) => (
              <option key={value} value={value}>
                {Math.round(Number(value) * 100)}%
              </option>
            ))}
          </select>
        </div>
        <div
          className={`pdf-toolbar-group pdf-search${searchOpen ? " pdf-search-open" : ""}`}
        >
          <input
            ref={searchInput}
            aria-label="PDF内を検索"
            aria-invalid={result?.missing || undefined}
            placeholder="文書内を検索"
            value={query}
            onChange={(e) => updateQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && query)
                search(query, true, e.shiftKey);
            }}
          />
          <small className="pdf-find-status" role="status">
            {result?.missing
              ? "0件・見つかりません"
              : result?.total
                ? `${result.current} / ${result.total}${result.wrapped ? ` · ${result.wrapped}` : ""}`
                : ""}
          </small>
          <button
            disabled={!query}
            aria-label="前の検索結果"
            title="前の検索結果（Shift+F3）"
            onClick={() => search(query, true, true)}
          >
            <Icon name="up" />
          </button>
          <button
            disabled={!query}
            aria-label="次の検索結果"
            title="次の検索結果（F3）"
            onClick={() => search(query, true)}
          >
            <Icon name="down" />
          </button>
          <details className="pdf-search-options">
            <summary aria-label="検索オプション" title="検索オプション">
              <Icon name="filter" />
            </summary>
            <div>
              {(
                [
                  ["caseSensitive", "大文字と小文字を区別"],
                  ["entireWord", "単語単位"],
                ] as const
              ).map(([key, text]) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={options[key]}
                    onChange={(event) => {
                      searchOptions.current = {
                        ...options,
                        [key]: event.target.checked,
                      };
                      setOptions(searchOptions.current);
                      setResult(null);
                    }}
                  />
                  {text}
                </label>
              ))}
            </div>
          </details>
        </div>
        <button
          className="pdf-search-toggle"
          aria-label="PDFの検索欄"
          title="PDFの検索欄（Ctrl+F）"
          aria-pressed={searchOpen}
          disabled={!ready}
          onClick={() => {
            if (searchOpen) {
              setSearchOpen(false);
              focusDocument();
            } else focusSearch();
          }}
        >
          <Icon name="search" />
        </button>
        <div className="pdf-toolbar-group pdf-other">
          {returnLabel && (
            <button
              aria-label={returnLabel}
              title={`${returnLabel}（Alt+←）`}
              className="pdf-history-back"
              onClick={() => goHistory("back")}
            >
              <Icon name="back" />
              <span>{returnLabel}</span>
            </button>
          )}
          <details
            ref={viewMenu}
            className="pdf-view-menu"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget))
                e.currentTarget.open = false;
            }}
          >
            <summary
              ref={viewMenuButton}
              aria-label="PDFの表示と操作"
              title="PDFの表示と操作"
            >
              <Icon name="menu" />
            </summary>
            <div className="pdf-view-menu-content">
              <div role="group" aria-label="ページの並べ方">
                {(
                  [
                    [pdfSpread.single, "単ページ"],
                    [pdfSpread.facing, "見開き"],
                    [pdfSpread.cover, "見開き（表紙を独立）"],
                  ] as const
                ).map(([mode, name]) => (
                  <button
                    key={mode}
                    disabled={!ready}
                    aria-pressed={viewMode.spreadMode === mode}
                    onClick={() => {
                      if (engine.current)
                        engine.current.viewer.spreadMode = mode;
                      finishViewMenu();
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="スクロールの種類">
                {(
                  [
                    [pdfScroll.continuous, "連続スクロール"],
                    [pdfScroll.page, "ページ単位"],
                  ] as const
                ).map(([mode, name]) => (
                  <button
                    key={mode}
                    disabled={!ready}
                    aria-pressed={viewMode.scrollMode === mode}
                    onClick={() => {
                      if (engine.current)
                        engine.current.viewer.scrollMode = mode;
                      finishViewMenu();
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="ページの回転">
                <button
                  disabled={!ready}
                  title="Ctrl+["
                  onClick={() => {
                    rotate(-90);
                    finishViewMenu();
                  }}
                >
                  <Icon name="rotateLeft" /> 左に回転
                </button>
                <button
                  disabled={!ready}
                  title="Ctrl+]"
                  onClick={() => {
                    rotate(90);
                    finishViewMenu();
                  }}
                >
                  <Icon name="refresh" /> 右に回転
                </button>
              </div>
              <button
                onClick={() => {
                  openFile(false);
                  finishViewMenu();
                }}
              >
                <Icon name="popout" /> 外部アプリで開く
              </button>
            </div>
          </details>
        </div>
      </div>
      <div
        className="pdf-body"
        style={{ "--pdf-panel-width": `${panel.width}px` } as CSSProperties}
      >
        {panelOpen && pdfDocument && (
          <>
            <aside id={panelId} className="pdf-panel" aria-label="PDFのパネル">
              <div
                className="pdf-panel-tabs"
                role="tablist"
                aria-label="PDFのパネルの表示"
              >
                {(
                  [
                    ["thumbnails", "サムネイル"],
                    ["outline", "アウトライン"],
                  ] as const
                ).map(([tab, label]) => (
                  <button
                    key={tab}
                    id={`${panelId}-${tab}`}
                    type="button"
                    role="tab"
                    aria-controls={`${panelId}-content`}
                    aria-selected={panelTab === tab}
                    tabIndex={panelTab === tab ? 0 : -1}
                    onClick={() => setPanel(savePdfPanel(panel, { tab }))}
                    onKeyDown={(event) => {
                      if (
                        event.key !== "ArrowLeft" &&
                        event.key !== "ArrowRight"
                      )
                        return;
                      event.preventDefault();
                      const other: PdfPanelTab =
                        tab === "outline" ? "thumbnails" : "outline";
                      setPanel(savePdfPanel(panel, { tab: other }));
                      window.document
                        .getElementById(`${panelId}-${other}`)
                        ?.focus();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div
                id={`${panelId}-content`}
                className="pdf-panel-content"
                role="tabpanel"
                aria-labelledby={`${panelId}-${panelTab}`}
              >
                {panelTab === "outline" ? (
                  <PdfOutline
                    items={outline}
                    document={pdfDocument}
                    page={page}
                    onNavigate={(dest) => {
                      void engine.current?.links
                        .goToDestination(dest)
                        .then(dismissDrawer)
                        .catch((e) => notifyError(String(e)));
                    }}
                  />
                ) : (
                  <PdfThumbnails
                    key={viewMode.rotation}
                    document={pdfDocument}
                    page={page}
                    labels={labels}
                    rotation={viewMode.rotation}
                    onNavigate={(number) => {
                      jump(number);
                      dismissDrawer();
                    }}
                  />
                )}
              </div>
            </aside>
            {!compact && (
              <ColumnResizer
                side="pdf"
                width={panel.width}
                onWidthChange={(width) =>
                  setPanel(savePdfPanel(panel, { width }))
                }
              />
            )}
          </>
        )}
        <div className="pdf-reading-area">
          <div
            ref={container}
            className="pdf-scroll"
            tabIndex={0}
            aria-label="PDFの本文"
            onContextMenu={(event) => {
              if (!ready) return;
              event.preventDefault();
              const selection = window.getSelection();
              const text =
                selection &&
                event.currentTarget.contains(selection.anchorNode) &&
                event.currentTarget.contains(selection.focusNode)
                  ? selection.toString()
                  : "";
              const clicked = (
                event.target as HTMLElement
              ).closest<HTMLElement>(".page");
              setContext({
                x: event.clientX,
                y: event.clientY,
                page: Number(clicked?.dataset.pageNumber) || page,
                text,
              });
            }}
          >
            <div ref={pages} className="pdfViewer" />
          </div>
          {!ready && !needsPassword && !error && (
            <div className="pdf-loading" role="status">
              <div className="pdf-loading-page" aria-hidden="true" />
              <span>PDFを読み込んでいます…</span>
            </div>
          )}
          {error && (
            <div className="pdf-reader-message">
              <div className="pdf-reader-card">
                <Icon name="missing" />
                <p role="alert">{error}</p>
                <div className="pdf-reader-card-actions">
                  <button
                    onClick={() => {
                      focusDocument();
                      retry((value) => value + 1);
                    }}
                  >
                    再読み込み
                  </button>
                  <button onClick={() => openFile(false)}>
                    外部アプリで開く
                  </button>
                  <button onClick={() => openFile(true)}>
                    エクスプローラーで表示
                  </button>
                </div>
              </div>
            </div>
          )}
          {needsPassword && (
            <div className="pdf-reader-message">
              <form
                className="pdf-reader-card"
                onSubmit={(e) => {
                  e.preventDefault();
                  passwordCallback.current?.(password);
                  setPassword("");
                  setNeedsPassword(false);
                  focusDocument();
                }}
              >
                <label>
                  PDFのパスワード
                  <input
                    autoFocus
                    type="password"
                    required
                    value={password}
                    aria-invalid={wrongPassword || undefined}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
                {wrongPassword && <p role="alert">パスワードが違います。</p>}
                <div className="pdf-reader-card-actions">
                  <button type="submit">開く</button>
                  <button type="button" onClick={onClose}>
                    キャンセル
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
      {context && (
        <ContextMenu
          x={context.x}
          y={context.y}
          title="PDFの操作"
          groups={contextActions}
          onClose={closeContext}
          onError={notifyError}
        />
      )}
    </section>
  );
}
