import { readLocal, writeLocal } from "../persist";

const prefix = "pdf-position:";
const limit = 200;

// ScrollMode and SpreadMode values used by pdf.js.
export const pdfScroll = { continuous: 0, page: 3 } as const;
export const pdfSpread = { single: 0, facing: 1, cover: 2 } as const;

export type PdfViewMode = {
  rotation: number;
  scrollMode: number;
  spreadMode: number;
};
export const defaultPdfView: PdfViewMode = {
  rotation: 0,
  scrollMode: pdfScroll.continuous,
  spreadMode: pdfSpread.single,
};
type Position = { page: number; scale: string } & PdfViewMode;

export function readPdfPosition(id: string): Position | null {
  return readLocal(
    prefix + id,
    (value) => {
      const stored = value as Position | null;
      if (
        stored &&
        Number.isSafeInteger(stored.page) &&
        stored.page >= 1 &&
        typeof stored.scale === "string" &&
        ([
          "page-width",
          "page-fit",
          "auto",
          "page-height",
          "page-actual",
        ].includes(stored.scale) ||
          (Number.isFinite(Number(stored.scale)) && Number(stored.scale) > 0))
      )
        return {
          page: stored.page,
          scale: stored.scale,
          rotation: [0, 90, 180, 270].includes(stored.rotation)
            ? stored.rotation
            : defaultPdfView.rotation,
          scrollMode: Object.values(pdfScroll).some(
            (mode) => mode === stored.scrollMode,
          )
            ? stored.scrollMode
            : defaultPdfView.scrollMode,
          spreadMode: Object.values(pdfSpread).some(
            (mode) => mode === stored.spreadMode,
          )
            ? stored.spreadMode
            : defaultPdfView.spreadMode,
        };
      return null;
    },
    null,
  );
}

export function savePdfPosition(id: string, position: Position) {
  if (!writeLocal(prefix + id, { ...position, updated: Date.now() })) return;
  try {
    const entries: { key: string; updated: number }[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      // Include malformed entries among the oldest ones.
      const updated = readLocal(
        key,
        (value) =>
          Number((value as { updated?: unknown } | null)?.updated) || 0,
        0,
      );
      entries.push({ key, updated });
    }
    if (entries.length > limit) {
      entries.sort((a, b) => b.updated - a.updated);
      for (const { key } of entries.slice(limit)) localStorage.removeItem(key);
    }
  } catch {
    // Page navigation should also work when the storage quota is exhausted.
  }
}
