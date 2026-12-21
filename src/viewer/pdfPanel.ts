import { readLocal, writeLocal } from "../persist";

export type PdfPanelTab = "outline" | "thumbnails" | "bookmarks" | "readings";

type Preferences = {
  open?: boolean;
  tab?: PdfPanelTab;
  width: number;
};

const key = "pdf-panel";

export function readPdfPanel(): Preferences {
  return readLocal<Preferences>(
    key,
    (value) => {
      const saved = value as Partial<Preferences> | null;
      return {
        open: typeof saved?.open === "boolean" ? saved.open : undefined,
        tab:
          saved?.tab === "outline" ||
          saved?.tab === "thumbnails" ||
          saved?.tab === "bookmarks" ||
          saved?.tab === "readings"
            ? saved.tab
            : undefined,
        width:
          typeof saved?.width === "number" && Number.isFinite(saved.width)
            ? Math.max(160, Math.min(360, saved.width))
            : 230,
      };
    },
    { width: 230 },
  );
}

export function savePdfPanel(
  current: Preferences,
  patch: Partial<Preferences>,
): Preferences {
  const next = { ...current, ...patch };
  writeLocal(key, next);
  return next;
}
