import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Icon } from "./Icon";
export const folderSymbols = [
  "folder",
  "collection",
  "star",
  "tag",
  "music",
  "library",
  "grid",
  "play",
  "search",
  "settings",
] as const;
export type FolderAppearance = {
  symbol: (typeof folderSymbols)[number];
  color: string;
  emoji?: string;
};
export const useFolderAppearance = create<{
  items: Record<string, FolderAppearance>;
  set: (key: string, value: FolderAppearance | null) => void;
}>()(
  persist(
    (set) => ({
      items: {},
      set: (key, value) =>
        set((state) => {
          const items = { ...state.items };
          if (value) items[key] = value;
          else delete items[key];
          return { items };
        }),
    }),
    { name: "eagleclone.folder-appearance.v1" },
  ),
);
export function FolderSymbol({
  id,
  fallback = "folder",
}: {
  id: string;
  fallback?: (typeof folderSymbols)[number];
}) {
  const value = useFolderAppearance((state) => state.items[id]);
  return value?.emoji ? (
    <span className="folder-emoji" aria-hidden="true">
      {value.emoji}
    </span>
  ) : (
    <Icon
      name={value?.symbol ?? fallback}
      style={value ? { color: value.color } : undefined}
    />
  );
}
