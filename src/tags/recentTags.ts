import { create } from "zustand";
import { persist } from "zustand/middleware";

const LIMIT = 10;

/** Tags most recently added to a file, newest first (「最近」 in the tag picker). */
export const useRecentTags = create<{
  tags: string[];
  use: (tag: string) => void;
}>()(
  persist(
    (set) => ({
      tags: [],
      use: (tag) =>
        set((state) => ({
          tags: [tag, ...state.tags.filter((t) => t !== tag)].slice(0, LIMIT),
        })),
    }),
    { name: "eagleclone.recent-tags.v1" },
  ),
);
