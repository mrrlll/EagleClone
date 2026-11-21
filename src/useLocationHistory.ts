import { useEffect } from "react";
import { create } from "zustand";

export function createLocationHistory<T>(location: T, key: string) {
  return create<{ entries: { key: string; location: T }[]; index: number }>(
    () => ({ entries: [{ key, location }], index: 0 }),
  );
}

/** Location navigation is separate from image selection and pagination. */
export function useLocationHistory<T>(
  useHistory: ReturnType<typeof createLocationHistory<T>>,
  location: T,
  key: string,
  visit: (location: T) => void,
) {
  const history = useHistory();
  useEffect(() => {
    useHistory.setState((previous) => {
      const current = previous.entries[previous.index];
      // The same place shown another way (e.g. with its subfolders' files)
      // is not a new step: the entry just keeps how it looks now.
      if (current.key === key) {
        if (current.location === location) return previous;
        const entries = [...previous.entries];
        entries[previous.index] = { key, location };
        return { ...previous, entries };
      }
      return {
        entries: [
          ...previous.entries.slice(0, previous.index + 1),
          { key, location },
        ].slice(-100),
        index: Math.min(previous.index + 1, 99),
      };
    });
  }, [useHistory, key, location]);
  return {
    canBack: history.index > 0,
    canForward: history.index < history.entries.length - 1,
    go(delta: number) {
      const index = history.index + delta;
      if (index < 0 || index >= history.entries.length) return;
      useHistory.setState({ index });
      visit(history.entries[index].location);
    },
  };
}
