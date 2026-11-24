import type { PDFViewer, PDFPageView } from "pdfjs-dist/web/pdf_viewer.mjs";

export type PdfLocation = { page: number; left: number; top: number };

export function pdfLocation(
  viewer: PDFViewer,
  scroll: HTMLElement,
): PdfLocation {
  const page = viewer.currentPageNumber;
  const view = viewer.getPageView(page - 1) as PDFPageView;
  const pageRect = view.div.getBoundingClientRect();
  const scrollRect = scroll.getBoundingClientRect();
  const [left, top] = view.getPagePoint(
    scrollRect.left - pageRect.left - view.div.clientLeft,
    scrollRect.top - pageRect.top - view.div.clientTop,
  );
  return { page, left, top };
}
