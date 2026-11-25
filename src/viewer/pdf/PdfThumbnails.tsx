import { useEffect, useRef } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";

export function PdfThumbnails({
  document,
  page,
  labels,
  rotation = 0,
  onNavigate,
}: {
  document: PDFDocumentProxy;
  page: number;
  labels: string[] | null;
  rotation?: number;
  onNavigate: (page: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = list.current!;
    const visible = new Set<HTMLCanvasElement>();
    const drawn = new WeakSet<HTMLCanvasElement>();
    const running = new Map<HTMLCanvasElement, AbortController>();
    let disposed = false;

    function schedule() {
      if (disposed) return;
      for (const canvas of visible) {
        if (running.size >= 2) break;
        if (drawn.has(canvas) || running.has(canvas)) continue;
        const controller = new AbortController();
        running.set(canvas, controller);
        void (async () => {
          try {
            const pdfPage = await document.getPage(Number(canvas.dataset.page));
            if (controller.signal.aborted) return;
            const angle = (pdfPage.rotate + rotation) % 360;
            const size = pdfPage.getViewport({ scale: 1, rotation: angle });
            const scale =
              Math.min(120 / size.width, 148 / size.height) *
              window.devicePixelRatio;
            const viewport = pdfPage.getViewport({ scale, rotation: angle });
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            const task = pdfPage.render({ canvas, viewport });
            controller.signal.addEventListener("abort", () => task.cancel(), {
              once: true,
            });
            await task.promise;
            drawn.add(canvas);
            canvas.dataset.rendered = "";
          } catch {
            if (!controller.signal.aborted) drawn.add(canvas);
          } finally {
            if (controller.signal.aborted) canvas.width = canvas.height = 0;
            running.delete(canvas);
            schedule();
          }
        })();
      }
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const canvas = entry.target.querySelector("canvas")!;
          if (entry.isIntersecting) {
            visible.add(canvas);
          } else {
            visible.delete(canvas);
            drawn.delete(canvas);
            delete canvas.dataset.rendered;
            if (running.has(canvas)) running.get(canvas)?.abort();
            else canvas.width = canvas.height = 0;
          }
        }
        schedule();
      },
      { root },
    );
    root
      .querySelectorAll("button")
      .forEach((button) => observer.observe(button));
    return () => {
      disposed = true;
      observer.disconnect();
      for (const controller of running.values()) controller.abort();
      root.querySelectorAll("canvas").forEach((canvas) => {
        delete canvas.dataset.rendered;
        if (!running.has(canvas)) canvas.width = canvas.height = 0;
      });
    };
  }, [document, rotation]);

  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [page]);

  return (
    <div ref={list} className="pdf-thumbnails" aria-label="PDFのサムネイル">
      {Array.from({ length: document.numPages }, (_, index) => (
        <button
          key={index}
          type="button"
          aria-current={page === index + 1 ? "page" : undefined}
          onClick={() => onNavigate(index + 1)}
        >
          <span className="pdf-thumbnail-paper">
            <canvas
              width={0}
              height={0}
              data-page={index + 1}
              aria-hidden="true"
            />
          </span>
          {labels?.[index] ?? index + 1}
        </button>
      ))}
    </div>
  );
}
