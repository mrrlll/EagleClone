import { create } from "zustand";
import type { Collection } from "../generated/Collection";
import type { Filter } from "../generated/Filter";

interface Request {
  /** The smart folder being edited, or undefined to create one. */
  collection?: Collection;
  /** Starting rules for a new smart folder, such as the active toolbar filter. */
  initial?: Filter;
}

/** Any part of the UI can open the smart-folder editor; the app renders it once. */
export const useSmartFolderDialog = create<{
  request: Request | null;
  open: (request?: Request) => void;
  close: () => void;
}>((set) => ({
  request: null,
  open: (request = {}) => set({ request }),
  close: () => set({ request: null }),
}));
