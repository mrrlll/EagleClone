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
  try {
    const stored = JSON.parse(localStorage.getItem(prefix + id) ?? "null");
    if (
      Number.isSafeInteger(stored?.page) &&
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
        scrollMode: Object.values(pdfScroll).includes(stored.scrollMode)
          ? stored.scrollMode
          : defaultPdfView.scrollMode,
        spreadMode: Object.values(pdfSpread).includes(stored.spreadMode)
          ? stored.spreadMode
          : defaultPdfView.spreadMode,
      };
  } catch {
    // Storage can be unavailable. The PDF still opens at its default position.
  }
  return null;
}

export function savePdfPosition(id: string, position: Position) {
  try {
    localStorage.setItem(
      prefix + id,
      JSON.stringify({ ...position, updated: Date.now() }),
    );
    const entries: { key: string; updated: number }[] = [];
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      let updated = 0;
      try {
        updated =
          Number(JSON.parse(localStorage.getItem(key) ?? "null")?.updated) || 0;
      } catch {
        // Include malformed entries among the oldest ones.
      }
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
