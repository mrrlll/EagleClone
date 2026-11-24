export type PdfPanelTab = "outline" | "thumbnails";

type Preferences = {
  open?: boolean;
  tab?: PdfPanelTab;
  width: number;
};

const key = "pdf-panel";

export function readPdfPanel(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    return {
      open: typeof saved?.open === "boolean" ? saved.open : undefined,
      tab:
        saved?.tab === "outline" || saved?.tab === "thumbnails"
          ? saved.tab
          : undefined,
      width:
        typeof saved?.width === "number" && Number.isFinite(saved.width)
          ? Math.max(160, Math.min(360, saved.width))
          : 230,
    };
  } catch {
    return { width: 230 };
  }
}

export function savePdfPanel(
  current: Preferences,
  patch: Partial<Preferences>,
): Preferences {
  const next = { ...current, ...patch };
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // The panel is still usable if storage is unavailable.
  }
  return next;
}
