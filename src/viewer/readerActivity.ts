import { createContext, useContext, useRef } from "react";

export const ReaderActivity = createContext({ active: true, autoFocus: true });

export function useReaderActivity() {
  const activity = useContext(ReaderActivity);
  const latest = useRef(activity);
  latest.current = activity;
  return { ...activity, latest };
}
