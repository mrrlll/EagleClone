import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import type { EventBus } from "pdfjs-dist/web/pdf_viewer.mjs";
import { notifyError } from "../../app/useNotifications";
import { beginClipboardWrite, copyText } from "../../clipboard";
import { subscribeTauriEvent, tauriEvents } from "../../events";
import type { PdfReadingEntry } from "../../generated/PdfReadingEntry";
import type { PdfReadingToken } from "../../generated/PdfReadingToken";
import { invoke } from "../../ipc";
import {
  copyReadingText,
  paragraphOffset,
  selectedReadingTarget,
  selectionLayouts,
} from "./pdfReadingCopy";
import type { PdfSelectionPage } from "./pdfParagraphCopy";
import {
  graphemes,
  han,
  maxReadingIndex,
  taggedReadingEvidence,
  readingLayout,
  scanReadingLayout,
  type ReadingLayout,
  type ReadingParagraph,
} from "./pdfReadingLayout";
import {
  resolveReadings,
  wordSpans,
  type IndexedReading,
} from "./pdfReadingResolver";
import { pdfPageTextItems, textLayerSpans } from "./pdfTextRuns";

export type ReadingTarget = {
  row: ReadingParagraph;
  page: number;
  offset: number;
  start: number;
  end: number;
};

type Hit = {
  layout: ReadingLayout;
  row: number;
  at: number;
  page: number;
  rect: DOMRect;
  layer: HTMLElement;
};
const spanSelector = 'span[style*="--font-height"]';
const documentCache = new WeakMap<
  PDFDocumentProxy,
  Map<string, Promise<readonly PdfReadingToken[]>>
>();

function within(rect: DOMRect, x: number, y: number) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function spanRange(span: HTMLElement, start: number, end: number) {
  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let from: { node: Node; offset: number } | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + (node as Text).length;
    if (!from && next > start) from = { node, offset: start - offset };
    if (from && next >= end) {
      const range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
  return null;
}

function wordRects(
  hit: Hit,
  row: ReadingParagraph,
  start: number,
  end: number,
) {
  const spans = textLayerSpans(hit.layer);
  const parts: { item: number; start: number; end: number }[] = [];
  for (const glyph of row.glyphs.slice(start, end)) {
    if (!glyph) continue;
    const prior = parts.at(-1);
    if (prior?.item === glyph.item && prior.end === glyph.offset) prior.end++;
    else
      parts.push({
        item: glyph.item,
        start: glyph.offset,
        end: glyph.offset + 1,
      });
  }
  return parts.flatMap(({ item, start, end }) => {
    const span = spans[item];
    if (!span || span.textContent !== hit.layout.items[item].str) return [];
    return Array.from(spanRange(span, start, end)?.getClientRects() ?? []);
  });
}

async function hitWord(
  scroll: HTMLElement,
  x: number,
  y: number,
  getPage: (page: number) => PDFPageProxy | undefined,
): Promise<Hit | null> {
  const element = document.elementFromPoint(x, y);
  if (
    !element ||
    !scroll.contains(element) ||
    element.closest("a, .annotationLayer")
  )
    return null;
  const caret = document.caretRangeFromPoint(x, y);
  const span =
    caret?.startContainer.parentElement?.closest<HTMLElement>(spanSelector);
  const layer = span?.closest<HTMLElement>(".textLayer");
  if (!caret || !span || !layer || !scroll.contains(layer)) return null;
  const page = Number(layer.closest<HTMLElement>(".page")?.dataset.pageNumber);
  const proxy = getPage(page);
  if (!proxy) return null;
  const spans = Array.from(textLayerSpans(layer));
  const item = spans.indexOf(span);
  const items = pdfPageTextItems(proxy);
  if (
    !items ||
    items.length !== spans.length ||
    item < 0 ||
    items[item].str !== span.textContent
  )
    return null;
  const before = document.createRange();
  before.setStart(span, 0);
  before.setEnd(caret.startContainer, caret.startOffset);
  const at = before.toString().length;
  const text = items[item].str;
  // A caret points to an edge between glyphs. Check both adjacent glyphs
  // using their exact DOM rectangles, including split search/run nodes.
  const nearby = Array.from(graphemes.segment(text)).filter(
    ({ index, segment }) =>
      index <= at && index + segment.length >= at && !!segment.trim(),
  );
  for (const { index, segment } of nearby) {
    const range = spanRange(span, index, index + segment.length);
    if (!range) continue;
    const rect = Array.from(range.getClientRects()).find((r) =>
      within(r, x, y),
    );
    if (!rect) continue;
    const layout = await readingLayout(proxy);
    const position = layout?.positions.get(item)?.[index];
    if (layout && position)
      return {
        layout,
        row: position.paragraph,
        at: position.start,
        page,
        rect,
        layer,
      };
  }
  return null;
}

export function usePdfReadings({
  assetId,
  pdf,
  source,
  enabled,
  blocked,
  view,
  scroll,
  getPage,
  bus,
}: {
  assetId: string;
  pdf: PDFDocumentProxy | null;
  source: string | null;
  enabled: boolean;
  blocked: boolean;
  view: string;
  scroll: RefObject<HTMLDivElement | null>;
  getPage: (page: number) => PDFPageProxy | undefined;
  bus?: EventBus;
}) {
  const [allowedPdf, setAllowedPdf] = useState<PDFDocumentProxy | null>(null);
  const allowed = enabled && !!pdf && pdf === allowedPdf;
  useEffect(() => {
    if (!pdf) return;
    let live = true;
    const check = async () => {
      const { PermissionFlag } = await import("pdfjs-dist");
      const permissions = await pdf.getPermissions();
      if (live && (!permissions || permissions.has(PermissionFlag.COPY)))
        setAllowedPdf(pdf);
    };
    void check().catch(() => {});
    return () => {
      live = false;
    };
  }, [pdf]);

  const client = useQueryClient();
  const key = useMemo(
    () => ["pdf-readings", assetId, source, crypto.randomUUID()] as const,
    [assetId, source, pdf],
  );
  const dictionary = useQuery({
    queryKey: key,
    enabled: allowed && !!source,
    gcTime: 0,
    retry: false,
    queryFn: () =>
      invoke("pdf_reading_dictionary", { assetId, source: source! }),
  });
  useEffect(() => {
    if (!allowed || !source) return;
    const refresh = () => {
      void client.invalidateQueries({ queryKey: key });
    };
    const subscription = subscribeTauriEvent<string>(
      tauriEvents.pdfReadingsChanged,
      ({ payload }) => {
        if (payload === assetId) refresh();
      },
    );
    void subscription.ready.then(refresh).catch(() => {});
    return subscription.stop;
  }, [allowed, source, client, key, assetId]);

  const [hits, setHits] = useState<Hit | null>(null);
  const [resolution, setResolution] = useState<{
    target: ReadingTarget;
    readings: Awaited<ReturnType<typeof resolveReadings>>;
    pending: boolean;
    unavailable?: boolean;
  }>();
  const [scan, setScan] = useState(false);
  const [scannedCount, setScannedCount] = useState(0);
  const [inventoryState, setInventory] = useState<{
    index: IndexedReading[];
    incomplete: boolean;
  }>({
    index: [],
    incomplete: false,
  });
  const { index, incomplete } = inventoryState;
  const activeWord = useRef<{ hit: Hit; rects: DOMRect[] }>(undefined);
  const [copying, setCopying] = useState(false);
  const indexed = useRef(new Set<number>());
  const scanJob = useRef<AbortController | null>(null);
  const copyJob = useRef<AbortController | null>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const current = useRef({ pdf, assetId, source });
  current.current = { pdf, assetId, source };
  const live = useCallback(
    (doc: PDFDocumentProxy) =>
      current.current.pdf === doc && current.current.assetId === assetId,
    [assetId],
  );

  const cancelCopy = useCallback(() => {
    copyJob.current?.abort();
    copyJob.current = null;
    setCopying(false);
  }, []);

  useEffect(() => {
    indexed.current = new Set();
    setScannedCount(0);
    setInventory({ index: [], incomplete: false });
    setScan(false);
    setHits(null);
    setResolution(undefined);
    return () => {
      scanJob.current?.abort();
      copyJob.current?.abort();
      copyJob.current = null;
    };
  }, [pdf, assetId]);

  const inventory = useCallback(
    (document: PDFDocumentProxy, page: number, layout: ReadingLayout) => {
      if (!live(document) || indexed.current.has(page)) return;
      indexed.current.add(page);
      setScannedCount(indexed.current.size);
      const entries = taggedReadingEvidence(layout, page);
      if (entries.length)
        setInventory((current) => {
          if (current.incomplete) return current;
          const combined = [...current.index, ...entries];
          return {
            index: combined.slice(0, maxReadingIndex),
            incomplete: combined.length > maxReadingIndex,
          };
        });
    },
    [live],
  );

  useEffect(() => {
    const element = scroll.current;
    if (!allowed || !pdf || !bus || !element) return;
    const addPage = (page: number, proxy: PDFPageProxy) => {
      if (indexed.current.has(page)) return;
      void readingLayout(proxy)
        .then((layout) => {
          if (layout) inventory(pdf, page, layout);
        })
        .catch(() => {});
    };
    const onRendered = ({
      pageNumber,
      source,
    }: {
      pageNumber: number;
      source: { pdfPage?: PDFPageProxy };
    }) => {
      if (source.pdfPage) addPage(pageNumber, source.pdfPage);
    };
    bus.on("textlayerrendered", onRendered);
    for (const page of element.querySelectorAll<HTMLElement>(
      ".page:has(.textLayer)",
    )) {
      const number = Number(page.dataset.pageNumber);
      const proxy = getPage(number);
      if (proxy) addPage(number, proxy);
    }
    return () => bus.off("textlayerrendered", onRendered);
  }, [allowed, pdf, bus, scroll, getPage, inventory]);

  const analyse = useCallback(
    (text: string): Promise<readonly PdfReadingToken[]> => {
      if (text.length > 10000)
        return Promise.reject(
          new Error("段落が長いため読みの推定を省略しました。"),
        );
      if (!pdf || !han.test(text)) return Promise.resolve([]);
      let cache = documentCache.get(pdf);
      if (!cache) {
        cache = new Map();
        documentCache.set(pdf, cache);
      }
      const existing = cache.get(text);
      if (existing) return existing;
      const pending = invoke("analyse_pdf_readings", { texts: [text] }).then(
        ([tokens]) => tokens ?? [],
      );
      cache.set(text, pending);
      if (cache.size > 128) cache.delete(cache.keys().next().value!);
      return pending;
    },
    [pdf],
  );

  useEffect(() => {
    const element = scroll.current;
    if (!allowed || !element || blocked) {
      setHits(null);
      return;
    }
    let hover: { x: number; y: number } | null = null;
    let activeHit: Hit | null = null;
    let alt = false;
    let epoch = 0;
    let open: ReturnType<typeof setTimeout> | undefined;
    let close: ReturnType<typeof setTimeout> | undefined;
    const focused = () => bubble.current?.contains(document.activeElement);
    const insideBubble = () =>
      !!hover &&
      !!bubble.current &&
      within(bubble.current.getBoundingClientRect(), hover.x, hover.y);
    const cancel = () => {
      epoch++;
      clearTimeout(open);
      clearTimeout(close);
      open = undefined;
      close = undefined;
    };
    const reset = () => {
      cancel();
      activeHit = null;
      activeWord.current = undefined;
      setHits(null);
    };
    const dismiss = () => {
      if (close || !activeHit) return;
      close = setTimeout(() => {
        close = undefined;
        if (!insideBubble() && !focused()) {
          reset();
          hoverNow();
        }
      }, 350);
    };
    const hoverNow = () => {
      if (
        !hover ||
        !alt ||
        insideBubble() ||
        focused() ||
        !window.getSelection()?.isCollapsed ||
        document.querySelector('[aria-modal="true"], .pdf-context-menu')
      )
        return;
      const x = hover.x;
      const y = hover.y;
      if (!element.contains(document.elementFromPoint(x, y))) return;
      const request = ++epoch;
      clearTimeout(open);
      open = setTimeout(async () => {
        open = undefined;
        try {
          const hit = await hitWord(element, x, y, getPage);
          if (!hit || epoch !== request || !alt) return;
          clearTimeout(close);
          close = undefined;
          activeHit = hit;
          setHits(hit);
        } catch {
          if (epoch === request) reset();
        }
      }, 150);
    };
    const pointer = (event: PointerEvent) => {
      hover = { x: event.clientX, y: event.clientY };
      if (event.buttons) {
        reset();
        return;
      }
      if (insideBubble() || focused()) {
        cancel();
        close = undefined;
        return;
      }
      if (activeHit) {
        const rects =
          activeWord.current?.hit === activeHit
            ? activeWord.current.rects
            : [activeHit.rect];
        if (
          alt &&
          rects.some((rect) => within(rect, event.clientX, event.clientY))
        ) {
          cancel();
          return;
        }
        dismiss();
        hoverNow();
        return;
      }
      hoverNow();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && activeHit) {
        event.preventDefault();
        event.stopPropagation();
        alt = false;
        reset();
        return;
      }
      if (
        event.key === "Alt" &&
        !event.repeat &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.isComposing
      ) {
        const target = event.target as HTMLElement | null;
        if (target?.closest("input, textarea, select, [contenteditable]"))
          return;
        alt = true;
        hoverNow();
      } else if (event.key !== "Alt") {
        alt = false;
        if (!insideBubble() && !focused()) reset();
      }
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key !== "Alt") return;
      alt = false;
      ++epoch;
      clearTimeout(open);
      if (!insideBubble() && !focused()) dismiss();
    };
    const blur = () => {
      alt = false;
      reset();
    };
    const down = (event: PointerEvent) => {
      if (!bubble.current?.contains(event.target as Node)) reset();
    };
    window.addEventListener("pointermove", pointer);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", blur);
    window.addEventListener("resize", reset);
    document.addEventListener("visibilitychange", blur);
    const focusOut = () => {
      queueMicrotask(() => {
        if (!insideBubble() && !focused()) dismiss();
      });
    };
    const readingBubble = () => bubble.current;
    const focusChanged = (event: FocusEvent) => {
      if (readingBubble()?.contains(event.target as Node)) focusOut();
    };
    document.addEventListener("focusout", focusChanged);
    element.addEventListener("scroll", reset);
    return () => {
      cancel();
      setHits(null);
      window.removeEventListener("pointermove", pointer);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", reset);
      document.removeEventListener("visibilitychange", blur);
      document.removeEventListener("focusout", focusChanged);
      element.removeEventListener("scroll", reset);
    };
  }, [allowed, blocked, getPage, scroll, view]);

  useEffect(() => {
    if (!hits) {
      setResolution(undefined);
      return;
    }
    let stale = false;
    const row = hits.layout.paragraphs[hits.row];
    const offset = paragraphOffset(hits.layout, hits.row);
    const known = dictionary.isSuccess ? dictionary.data.entries : [];
    const evidence = index.some(({ page }) => page === hits.page)
      ? index
      : [...index, ...taggedReadingEvidence(hits.layout, hits.page)];
    const capped = incomplete || evidence.length > maxReadingIndex;
    const pick = (
      readings: Awaited<ReturnType<typeof resolveReadings>>,
      tokens: readonly PdfReadingToken[],
      pending: boolean,
      unavailable = false,
    ) => {
      if (stale) return;
      const contains = ({ start, end }: { start: number; end: number }) =>
        start <= hits.at && hits.at < end;
      const match =
        readings.find(contains) ??
        tokens.find(contains) ??
        wordSpans(row.text).find(contains);
      if (!match) {
        setResolution(undefined);
        return;
      }
      const rects = wordRects(hits, row, match.start, match.end);
      activeWord.current = {
        hit: hits,
        rects: rects.length ? rects : [hits.rect],
      };
      setResolution({
        target: {
          row,
          page: hits.page,
          offset,
          start: match.start,
          end: match.end,
        },
        readings,
        pending,
        unavailable,
      });
    };
    void (async () => {
      try {
        const readings = await resolveReadings(
          row,
          hits.page,
          offset,
          known,
          evidence,
          [],
          capped,
        );
        pick(readings, [], true);
        if (
          readings.some(
            ({ start, end, needsContext }) =>
              !needsContext && start <= hits.at && hits.at < end,
          )
        ) {
          pick(readings, [], false);
          return;
        }
        let unavailable = false;
        const tokens = await analyse(row.text).catch(() => {
          unavailable = true;
          return [];
        });
        if (!stale)
          pick(
            await resolveReadings(
              row,
              hits.page,
              offset,
              known,
              evidence,
              tokens,
              capped,
            ),
            tokens,
            false,
            unavailable,
          );
      } catch {
        pick([], [], false, true);
      }
    })();
    return () => {
      stale = true;
    };
  }, [hits, dictionary.data, dictionary.isSuccess, index, incomplete, analyse]);

  const readSnapshot = useCallback(
    async (verify: boolean) => {
      if (!allowed || !source || !pdf || !live(pdf))
        throw new Error("このPDFの辞書を確認できません。");
      const snapshot = await invoke("pdf_reading_dictionary", {
        assetId,
        source,
        verify,
      });
      if (!live(pdf) || current.current.source !== source)
        throw new Error("PDFが切り替わりました。");
      return snapshot;
    },
    [allowed, source, pdf, live, assetId],
  );

  function startScan() {
    if (!pdf || !allowed || scanJob.current) return;
    const job = new AbortController();
    scanJob.current = job;
    setScan(true);
    void (async () => {
      try {
        for (let number = 1; number <= pdf.numPages; number++) {
          job.signal.throwIfAborted();
          if (indexed.current.has(number)) continue;
          const layout = await scanReadingLayout(await pdf.getPage(number));
          if (!job.signal.aborted) inventory(pdf, number, layout);
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      } catch {
        if (!job.signal.aborted)
          notifyError("ルビの調査を続けられませんでした。");
      } finally {
        if (scanJob.current === job) {
          scanJob.current = null;
          setScan(false);
        }
      }
    })();
  }

  async function save(entries: PdfReadingEntry[], snapshot = dictionary.data) {
    if (
      !allowed ||
      !source ||
      !snapshot?.version ||
      !pdf ||
      !live(pdf) ||
      current.current.source !== source
    )
      throw new Error("このPDFの辞書を確認できません。");
    try {
      await invoke("save_pdf_reading_dictionary", {
        assetId,
        source,
        version: snapshot.version,
        revision: snapshot.revision,
        entries,
      });
    } finally {
      await client.invalidateQueries({ queryKey: key });
    }
  }

  async function copy(pages: PdfSelectionPage[]) {
    cancelCopy();
    if (!allowed) return;
    const job = beginClipboardWrite();
    copyJob.current = job;
    const timer = setTimeout(() => {
      if (!job.signal.aborted) setCopying(true);
    }, 300);
    const onAbort = () => {
      if (copyJob.current === job) setCopying(false);
    };
    job.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const snapshot = await readSnapshot(false);
      job.signal.throwIfAborted();
      const text = await copyReadingText(
        pages,
        snapshot.entries,
        index,
        async (text) => analyse(text).catch(() => []),
        job.signal,
        incomplete,
      );
      job.signal.throwIfAborted();
      if (!text) throw new Error("本文を選択し直してください。");
      if (copyJob.current === job && pdf && live(pdf))
        await copyText(text, job);
    } catch (error) {
      if (!job.signal.aborted) notifyError(String(error));
    } finally {
      clearTimeout(timer);
      job.signal.removeEventListener("abort", onAbort);
      if (copyJob.current === job) {
        copyJob.current = null;
        setCopying(false);
      }
    }
  }

  async function fromSelection(pages: PdfSelectionPage[]) {
    try {
      if (!allowed || pages.length !== 1) throw new Error();
      const [{ page, layout }] = await selectionLayouts(pages);
      const target = selectedReadingTarget(page, layout);
      if (!target || !pdf || !live(pdf)) throw new Error();
      return target;
    } catch {
      notifyError(
        "同じページの一つの段落内で、本文の範囲を選択し直してください。",
      );
      return null;
    }
  }

  return {
    allowed,
    dictionary,
    readSnapshot,
    save,
    copy,
    copying,
    cancelCopy,
    fromSelection,
    anchor: hits?.rect,
    resolution: hits ? resolution : undefined,
    hide: () => setHits(null),
    bubble,
    totalPages: pdf?.numPages ?? 0,
    index,
    incompleteIndex: incomplete,
    scan,
    startScan,
    stopScan: () => scanJob.current?.abort(),
    scannedCount,
  };
}

export type PdfReadings = ReturnType<typeof usePdfReadings>;
