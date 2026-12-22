import { invoke } from "../../ipc";
import { uiState } from "../../persist";

export const pdfHtmlModes = {
  compact: "容量優先",
  fast: "書き出し速度優先",
} as const;

export type PdfHtmlMode = keyof typeof pdfHtmlModes;
const key = "pdf-html-mode";
export const pdfHtmlModeQuery = [key] as const;
export const defaultPdfHtmlMode: PdfHtmlMode = "compact";

const preference = uiState<PdfHtmlMode>(key, {
  decode: (value) => (value === "fast" ? value : defaultPdfHtmlMode),
  fallback: defaultPdfHtmlMode,
});

export async function readPdfHtmlMode() {
  return (await preference.load()).value;
}

export function savePdfHtmlMode(mode: PdfHtmlMode) {
  return invoke("save_ui_state", { key, value: JSON.stringify(mode) });
}
