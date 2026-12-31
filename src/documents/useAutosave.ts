import { useEffect, useRef, useState } from "react";
import { notifyError } from "../app/useNotifications";
import { createAutosave, type SaveState } from "./autosave";

export function useAutosave(
  save: (force: boolean) => Promise<void>,
  delay = 1000,
) {
  const [status, setStatus] = useState<{ state: SaveState; error: string }>({
    state: "saved",
    error: "",
  });
  const latest = useRef({ save, delay });
  latest.current = { save, delay };
  const [controller] = useState(() =>
    createAutosave({
      save: (force) => latest.current.save(force),
      delay: () => latest.current.delay,
      onState: (state, error) => setStatus({ state, error }),
      onError: (detail) => notifyError(detail, "文書を保存できませんでした"),
    }),
  );
  useEffect(() => {
    controller.mount();
    return () => void controller.unmount();
  }, [controller]);
  const { changed, flush, overwrite, reset, isClean } = controller;
  return { ...status, changed, flush, overwrite, reset, isClean };
}

export const saveStateLabels: Record<SaveState, string> = {
  saved: "保存済み",
  dirty: "未保存",
  saving: "保存中…",
  conflict: "外部で変更されています",
  error: "保存できませんでした",
};
