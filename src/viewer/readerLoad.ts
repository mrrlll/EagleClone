import { createContext, useContext, useEffect } from "react";

export const ReaderLoad = createContext<((loaded: boolean) => void) | null>(null);

/** A move is ready only after the format's own loader completes. */
export function useReaderLoad(ready: boolean, failed: boolean) {
  const report = useContext(ReaderLoad);
  useEffect(() => {
    if (failed) report?.(false);
    else if (ready) report?.(true);
  }, [ready, failed, report]);
}
