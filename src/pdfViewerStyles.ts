/**
 * pdf.js's viewer stylesheet, applied only inside the PDF reader.
 *
 * Loaded as a plain global stylesheet it restyles the app: its `.sidebar`
 * rule sets `--sidebar-width`, a fixed width and an offset on our left pane
 * (the centre pane then slid over it), `.dialog` restyles our dialogs, and
 * `:root` changes the colour scheme and fonts. Vite never removes an imported
 * stylesheet, so the damage stayed after the PDF was closed.
 *
 * `@scope (.pdf-reader)` keeps every rule inside the reader, and its `:root`
 * variables move to the reader element (`:scope`).
 */
import viewerCss from "pdfjs-dist/web/pdf_viewer.css?inline";

export function scopePdfViewerCss(css: string, scope = ".pdf-reader") {
  return `@scope (${scope}) {\n${css.replace(/:root\b/g, ":scope")}\n}\n`;
}

let installed = false;
export function installPdfViewerStyles() {
  if (installed) return;
  installed = true;
  const style = document.createElement("style");
  style.dataset.pdfViewer = "";
  style.textContent = scopePdfViewerCss(viewerCss);
  document.head.appendChild(style);
}
