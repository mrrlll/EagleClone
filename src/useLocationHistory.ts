import { useEffect, useState } from "react";
/** Location navigation is separate from image selection and pagination. */
export function useLocationHistory<T>(
  location: T,
  key: string,
  visit: (location: T) => void,
) {
  const [history, setHistory] = useState(() => ({
    entries: [{ key, location }],
    index: 0,
  }));
  useEffect(() => {
    setHistory((previous) =>
      previous.entries[previous.index].key === key
        ? previous
        : {
            entries: [
              ...previous.entries.slice(0, previous.index + 1),
              { key, location },
            ].slice(-100),
            index: Math.min(previous.index + 1, 99),
          },
    );
  }, [key]);
  return {
    canBack: history.index > 0,
    canForward: history.index < history.entries.length - 1,
    go(delta: number) {
      const index = history.index + delta;
      if (index < 0 || index >= history.entries.length) return;
      setHistory({ ...history, index });
      visit(history.entries[index].location);
    },
  };
}
