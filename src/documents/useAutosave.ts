import { useCallback, useEffect, useRef, useState } from "react";
import { NativeError } from "../ipc";
import { notifyError } from "../app/useNotifications";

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
  const running = useRef<Promise<boolean> | null>(null);
  const mounted = useRef(true);
  const run = useCallback(
    async (force = false, closing = false): Promise<boolean> => {
      window.clearTimeout(timer.current);
      // Each waiter must recheck the slot. A preceding waiter may have taken it.
      while (running.current) {
        if (!(await running.current) && !force) return false;
      }
      if (blocked.current && !force) return false;
      if (!dirty.current && !force) return true;
      dirty.current = false;
      if (mounted.current) setState("saving");
      const task = Promise.resolve()
        .then(() => saveRef.current(force))
        .then(
          () => {
            blocked.current = false;
            if (mounted.current) {
              setError("");
              setState(dirty.current ? "dirty" : "saved");
            }
            return true;
          },
          (e) => {
            dirty.current = true;
            const conflict = e instanceof NativeError && e.code === "conflict";
            blocked.current = conflict;
            const detail = e instanceof Error ? e.message : String(e);
            if (mounted.current) {
              setError(detail);
              setState(conflict ? "conflict" : "error");
            }
            if (!conflict || !mounted.current)
              notifyError(detail, "文書を保存できませんでした");
            return false;
          },
        )
        .finally(() => {
          running.current = null;
        });
      running.current = task;
      const ok = await task;
      if (ok && dirty.current && !blocked.current) {
        if (closing || !mounted.current) return run(false, true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => void run(), delay);
      }
      return ok;
    },
    [delay],
  );

  const changed = useCallback(() => {
    dirty.current = true;
    setState((s) => (s === "conflict" ? s : "dirty"));
    if (blocked.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void run(), delay);
  }, [delay, run]);

  /** Saves pending changes now (closing the document, switching files). */
  const flush = useCallback(() => run(false, true), [run]);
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

  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
      if (dirty.current && blocked.current) {
        notifyError(
          "編集内容とディスク上の変更が競合しています",
          "文書を保存できませんでした",
        );
      } else if (dirty.current || running.current) {
        void flushRef.current();
      }
    };
  }, []);
  return { state, error, changed, flush, overwrite, reset };
}

export const saveStateLabels: Record<SaveState, string> = {
  saved: "保存済み",
  dirty: "未保存",
  saving: "保存中…",
  conflict: "外部で変更されています",
  error: "保存できませんでした",
};
