import { create } from "zustand";
import type { PluginCategory } from "./plugins";

/** The plugin center dialog: open from the toolbar panel or a menu. */
export const usePluginCenter = create<{
  open: boolean;
  category: PluginCategory | "all";
  show: (category?: PluginCategory | "all") => void;
  close: () => void;
}>()((set) => ({
  open: false,
  category: "all",
  show: (category = "all") => set({ open: true, category }),
  close: () => set({ open: false }),
}));
