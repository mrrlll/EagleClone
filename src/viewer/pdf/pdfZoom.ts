import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";

/** The named scales of the zoom menu. */
export const zoomPresets = {
  "page-width": "幅に合わせる",
  "page-fit": "ページ全体",
  "page-actual": "実際のサイズ",
  auto: "自動",
  "page-height": "高さに合わせる",
};
/** The numbered scales of the zoom menu. */
export const zoomSteps = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(String);
const fitScales = ["page-width", "page-fit", "auto", "page-height"];

/** Keeps a fitting scale (幅に合わせる…) fitted after the page or view changes. */
export function refit(viewer: PDFViewer, page: number) {
  const scale = viewer.currentScaleValue;
  if (!scale || !fitScales.includes(scale)) return;
  viewer.currentScaleValue = scale;
  if (viewer.currentPageNumber !== page) viewer.currentPageNumber = page;
}
