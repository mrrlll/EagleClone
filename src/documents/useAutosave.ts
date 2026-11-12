import { useCallback, useEffect, useRef, useState } from "react";
import { NativeError } from "../ipc";

export type SaveState = "saved" | "dirty" | "saving" | "conflict" | "error";

/**
 * Saves about a second after the last change, one save at a time.
 *
 * `save(force)` writes the current content and returns nothing; it should
 * throw a `conflict` error when the file changed on disk since it was loaded.
 * After a conflict nothing is saved until the user reloads or overwrites.
 */
export function useAutosave(
  save: (force: boolean) => Promise<void>,
  delay = 1000,
) {
  const [state, setState] = useState<SaveState>("saved");
  const [error, setError] = useState("");
  const saveRef = useRef(save);
  saveRef.current = save;
  const dirty = useRef(false);
  const blocked = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const running = useRef<Promise<void> | null>(null);

  const run = useCallback(async (force = false): Promise<void> => {
    window.clearTimeout(timer.current);
    if (running.current) {
      await running.current;
      if (!dirty.current && !force) return;
    }
    if ((!dirty.current && !force) || (blocked.current && !force)) return;
    dirty.current = false;
    setState("saving");
    const task = saveRef
      .current(force)
      .then(() => {
        blocked.current = false;
        setError("");
        setState(dirty.current ? "dirty" : "saved");
      })
      .catch((e) => {
        dirty.current = true;
        if (e instanceof NativeError && e.code === "conflict") {
          blocked.current = true;
          setState("conflict");
        } else {
          setState("error");
          setError(String(e instanceof Error ? e.message : e));
        }
      })
      .finally(() => {
        running.current = null;
      });
    running.current = task;
    await task;
    // Changes typed while saving get their own save.
    if (dirty.current && !blocked.current) {
      timer.current = window.setTimeout(() => void run(), delay);
    }
  }, [delay]);

  const changed = useCallback(() => {
    dirty.current = true;
    setState((s) => (s === "conflict" ? s : "dirty"));
    if (blocked.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void run(), delay);
  }, [delay, run]);

  /** Saves pending changes now (closing the document, switching files). */
  const flush = useCallback(() => run(), [run]);
  /** Writes over the file on disk after a conflict. */
  const overwrite = useCallback(() => run(true), [run]);
  /** Forgets pending changes (the document was reloaded from disk). */
  const reset = useCallback(() => {
    window.clearTimeout(timer.current);
    dirty.current = false;
    blocked.current = false;
    setError("");
    setState("saved");
  }, []);

  useEffect(
    () => () => {
      // Leaving the document: write what is pending.
      if (dirty.current && !blocked.current) void saveRef.current(false).catch(() => {});
      window.clearTimeout(timer.current);
    },
    [],
  );
  return { state, error, changed, flush, overwrite, reset };
}

export const saveStateLabels: Record<SaveState, string> = {
  saved: "保存済み",
  dirty: "未保存",
  saving: "保存中…",
  conflict: "外部で変更されています",
  error: "保存できませんでした",
};
