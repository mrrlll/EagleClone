import { useCallback, useEffect, useRef } from "react";

type ReaderFocus = { panel: HTMLElement; element: HTMLElement };

export function captureReaderFocus(document: Document): ReaderFocus | null {
  const element = document.activeElement;
  if (!(element instanceof HTMLElement)) return null;
  const panel = element.closest<HTMLElement>(".legacy-reader-dock, [data-reader-panel]");
  return panel ? { panel, element } : null;
}

export function restoreReaderFocus(document: Document, focus: ReaderFocus) {
  const { activeElement } = document;
  const { element, panel } = focus;
  if (activeElement && activeElement !== document.body && activeElement !== document.documentElement) return;
  if (!element.isConnected || !panel.contains(element) || element.closest("[inert], [hidden]")) return;
  if (document.querySelector('[role="dialog"]')) return;
  element.focus({ preventScroll: true });
}

export function useReaderFocusRestore() {
  const saved = useRef<ReaderFocus | null>(null);
  const frame = useRef<number | undefined>(undefined);

  const discard = useCallback(() => {
    saved.current = null;
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }, []);

  useEffect(() => {
    const focusChanged = (event: FocusEvent) => {
      if (event.target !== saved.current?.element && event.target !== document.body &&
        event.target !== document.documentElement) discard();
    };
    document.addEventListener("pointerdown", discard, true);
    document.addEventListener("focusin", focusChanged, true);
    return () => {
      document.removeEventListener("pointerdown", discard, true);
      document.removeEventListener("focusin", focusChanged, true);
      discard();
    };
  }, [discard]);

  const capture = useCallback(() => {
    discard();
    saved.current = captureReaderFocus(document);
  }, [discard]);

  const restoreAfterRender = useCallback(() => {
    if (!saved.current || frame.current !== undefined) return;
    frame.current = requestAnimationFrame(() => {
      const focus = saved.current;
      saved.current = null;
      frame.current = undefined;
      if (focus) restoreReaderFocus(document, focus);
    });
  }, []);

  return { capture, discard, restoreAfterRender };
}
