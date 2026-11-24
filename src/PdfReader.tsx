import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";

import { convertFileSrc } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import { installPdfViewerStyles } from "./pdfViewerStyles";
import "./pdf-reader.css";
import { PdfOutline, type OutlineEntry } from "./PdfOutline";
import { Icon } from "./Icon";
import type { Asset } from "./generated/Asset";
import type { ReaderHandle } from "./viewer/ReaderHandle";
import { readPdfPosition, savePdfPosition } from "./viewer/pdfPosition";
import type {
  PDFViewer,
  PDFLinkService,
  EventBus,
} from "pdfjs-dist/web/pdf_viewer.mjs";

installPdfViewerStyles();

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
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!onClose) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  const container = useRef<HTMLDivElement>(null);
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
    [scale, setScale] = useState("page-width"),
    [count, setCount] = useState(0),
    [query, setQuery] = useState(""),
    [matches, setMatches] = useState(""),
    [error, setError] = useState(""),
    [ready, setReady] = useState(false),
    [outline, setOutline] = useState<OutlineEntry[]>([]),
    [showOutline, setShowOutline] = useState(false),
    [password, setPassword] = useState(""),
    [needsPassword, setNeedsPassword] = useState(false);
  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    let destroy: () => void = () => {};
    let positionTimer: ReturnType<typeof setTimeout> | undefined;
    let savePending = () => {};
    let restoreObserver: ResizeObserver | undefined;
    let restoringPage: number | undefined;
    flush.current = () => savePending();
    const flushOnHide = () => {
      if (document.hidden) savePending();
    };
    document.addEventListener("visibilitychange", flushOnHide);
    async function load() {
      const pdfjs = await import("pdfjs-dist");
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      const { PDFViewer, PDFLinkService, PDFFindController, EventBus } =
        await import("pdfjs-dist/web/pdf_viewer.mjs");
      if (disposed) return;
      const bus = new EventBus();
      const links = new PDFLinkService({ eventBus: bus });
      links.externalLinkEnabled = false;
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
        });
      };
      const scheduleSave = () => {
        if (!initialized || disposed) return;
        clearTimeout(positionTimer);
        positionTimer = setTimeout(savePending, 200);
      };
      bus.on("pagesinit", () => {
        if (!disposed) {
          const stored = readPdfPosition(asset.id);
          viewer.currentScaleValue = stored?.scale ?? "page-width";
          const target = Math.min(stored?.page ?? 1, viewer.pagesCount);
          if (target > 1) {
            restoringPage = target;
            viewer.currentPageNumber = target;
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
          scheduleSave();
          setReady(true);
        }
      });
      bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => {
        if (!disposed) setPage(pageNumber);
        scheduleSave();
      });
      bus.on("scalechanging", () => {
        if (!disposed) setScale(viewer.currentScaleValue ?? "page-width");
        scheduleSave();
      });
      bus.on(
        "updatefindmatchescount",
        ({
          matchesCount,
        }: {
          matchesCount: { current: number; total: number };
        }) => {
          if (!disposed)
            setMatches(`${matchesCount.current} / ${matchesCount.total}`);
        },
      );
      const url = `${convertFileSrc(asset.id, "media")}?pdf=1`;
      const head = await fetch(url, {
        method: "HEAD",
        signal: controller.signal,
      });
      if (!head.ok)
        throw Error("PDFを読み込めません。参照先を確認してください。");
      const length = Number(head.headers.get("content-length"));
      if (!length || length > 512 * 1024 * 1024)
        throw Error("PDFのサイズを確認できません（上限512MiB）。");
      async function read(begin: number, end: number) {
        const chunks: Uint8Array[] = [];
        for (let start = begin; start < end; start += 1024 * 1024) {
          const stop = Math.min(start + 1024 * 1024, end);
          const response = await fetch(url, {
            headers: { Range: `bytes=${start}-${stop - 1}` },
            signal: controller.signal,
          });
          if (!response.ok)
            throw Error(
              "PDFの読み込み中に参照先が変更されたか、読み取りに失敗しました。",
            );
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length !== stop - start)
            throw Error("PDFを最後まで読み込めませんでした。");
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
            .catch((e) => {
              if (!disposed) setError(String(e));
            });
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
      task.onPassword = (update: (value: string) => void) => {
        if (!disposed) {
          passwordCallback.current = update;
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
      viewer.setDocument(document);
      links.setDocument(document);
      const entries = await document.getOutline();
      if (!disposed) {
        setOutline(entries ?? []);
        setShowOutline((entries?.length ?? 0) > 0);
      }
    }
    void load().catch((e) => {
      if (!disposed) setError(String(e));
    });
    return () => {
      savePending();
      disposed = true;
      restoreObserver?.disconnect();
      document.removeEventListener("visibilitychange", flushOnHide);
      controller.abort();
      destroy();
      engine.current = null;
    };
  }, [asset.id]);
  function search(text: string, again = false, previous = false) {
    engine.current?.bus.dispatch("find", {
      source: engine.current.viewer,
      type: again ? "again" : "",
      query: text,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: previous,
      matchDiacritics: false,
    });
  }
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(() => search(query), 180);
    return () => clearTimeout(timer);
  }, [query, ready]);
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
    if (n >= 1 && n <= count && engine.current)
      engine.current.viewer.currentPageNumber = n;
  }
  return (
    <section
      ref={root}
      tabIndex={-1}
      className="pdf-reader"
      aria-label="PDFビューアー"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.currentTarget
            .querySelector<HTMLInputElement>('[aria-label="PDF内を検索"]')
            ?.focus();
        }
      }}
    >
      <h2 className="sr-only">{asset.name}</h2>
      <div className="pdf-toolbar">
        <button
          disabled={!ready}
          aria-label="PDFのアウトラインを表示"
          title="PDFのアウトラインを表示"
          aria-pressed={showOutline}
          onClick={() => setShowOutline((v) => !v)}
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
          key={page}
          aria-label="PDFのページ番号"
          type="number"
          min={1}
          max={count || 1}
          defaultValue={page}
          disabled={!ready}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          onBlur={(e) => {
            go(Number(e.target.value));
            e.target.value = String(page);
          }}
        />
        <span>/ {count || "…"}</span>
        <button
          aria-label="PDFの次のページ"
          title="PDFの次のページ"
          disabled={!ready || page >= count}
          onClick={() => go(page + 1)}
        >
          <Icon name="chevron" />
        </button>
        <span className="pdf-divider" />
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
          <option value="page-width">幅に合わせる</option>
          <option value="page-fit">ページ全体</option>
          {[0.5, 1, 1.5, 2].map((n) => (
            <option key={n} value={String(n)}>
              {n * 100}%
            </option>
          ))}
          {!["page-width", "page-fit", "0.5", "1", "1.5", "2"].includes(
            scale,
          ) && (
            <option value={scale}>
              {Math.round((engine.current?.viewer.currentScale ?? 1) * 100)}%
            </option>
          )}
        </select>
        <input
          aria-label="PDF内を検索"
          placeholder="文書内を検索"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") search(query, true, e.shiftKey);
          }}
        />
        <small>{query ? matches : ""}</small>
        <button
          disabled={!query}
          aria-label="前の検索結果"
          title="前の検索結果（Shift+Enter）"
          onClick={() => search(query, true, true)}
        >
          <Icon name="up" />
        </button>
        <button
          disabled={!query}
          aria-label="次の検索結果"
          title="次の検索結果（Enter）"
          onClick={() => search(query, true)}
        >
          <Icon name="down" />
        </button>
        <button
          aria-label="PDFを外部アプリで開く"
          title="外部アプリで開く"
          onClick={() =>
            void invoke("open_asset", { id: asset.id, reveal: false }).catch(
              (e) => setError(String(e)),
            )
          }
        >
          <Icon name="popout" />
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {needsPassword && (
        <form
          className="pdf-password"
          onSubmit={(e) => {
            e.preventDefault();
            passwordCallback.current?.(password);
            setPassword("");
            setNeedsPassword(false);
          }}
        >
          <label>
            PDFのパスワード
            <input
              aria-label="PDFのパスワード"
              autoFocus
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <button>開く</button>
        </form>
      )}
      <div className="pdf-body">
        {showOutline && (
          <PdfOutline
            items={outline}
            onNavigate={(dest) => {
              void engine.current?.links
                .goToDestination(dest)
                .catch((e) => setError(String(e)));
            }}
          />
        )}
        <div className="pdf-reading-area">
          <div ref={container} className="pdf-scroll">
            <div ref={pages} className="pdfViewer" />
          </div>
          {!ready && !needsPassword && !error && (
            <div className="pdf-loading" role="status">
              PDFを読み込んでいます…
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
