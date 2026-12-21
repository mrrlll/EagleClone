import { invoke } from "./ipc";

let latest: AbortController | undefined;

function invalidateClipboardWrite() {
  latest?.abort();
  latest = undefined;
}

// PDF.js handles copy on the text layer and stops it from bubbling. Key capture
// covers WebView2 shortcuts for which only the key event reaches the renderer.
if (typeof window !== "undefined") {
  window.addEventListener("copy", invalidateClipboardWrite, true);
  window.addEventListener("cut", invalidateClipboardWrite, true);
  window.addEventListener(
    "keydown",
    (event) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        /^(c|x)$/i.test(event.key)
      )
        invalidateClipboardWrite();
    },
    true,
  );
}

export function beginClipboardWrite() {
  invalidateClipboardWrite();
  latest = new AbortController();
  return latest;
}

export async function copyText(
  text: string | (() => Promise<string>),
  request = beginClipboardWrite(),
): Promise<void> {
  const value = typeof text === "string" ? text : await text();
  if (!request.signal.aborted) await navigator.clipboard.writeText(value);
}

/** Start before awaiting PDF text work. The native request is shared by all
 * windows and includes a snapshot of the OS clipboard. */
export async function copyPdfText(
  text: () => Promise<string>,
  request = beginClipboardWrite(),
): Promise<void> {
  const nativeRequest = await invoke("begin_pdf_copy");
  if (request.signal.aborted) return;
  const value = await text();
  if (!request.signal.aborted)
    await invoke("copy_pdf_text_if_current", {
      text: value,
      request: nativeRequest,
    });
}
