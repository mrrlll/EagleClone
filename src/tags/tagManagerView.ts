import { create } from "zustand";
import type { Sort } from "./tagSort";

export interface TagManagerView {
  text: string;
  scope: string;
  sort: Sort;
  grouping: "alphabet" | "group";
  picked: string[];
  anchor: string | null;
  scrollTop: number;
}

export function createTagManagerView(saved?: Partial<TagManagerView>) {
  return create<TagManagerView>(() => ({
    text: "",
    scope: "all",
    sort: "az",
    grouping: "alphabet",
    picked: [],
    anchor: null,
    scrollTop: 0,
    ...saved,
  }));
}
