import { create, type StateCreator } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { invoke } from "./ipc";
import type { SearchRequest } from "./generated/SearchRequest";
import type { Selection } from "./generated/Selection";
import type { DisplayPreferences } from "./generated/DisplayPreferences";
import {
  emptySelection,
  selectAt,
  type SelectionState,
} from "./explorer/selectionState";
type RangeLoader = (args: {
  request: SearchRequest;
  anchorId: string;
  targetId: string;
  addTo: Selection | null;
}) => Promise<Selection>;
type SelectionStore = SelectionState & {
  scope: string;
  anchorId: string | null;
  pending: boolean;
  sequence: number;
  stable: Selection;
  setScope: (scope: string) => void;
  select: (
    scope: string,
    request: SearchRequest,
    id: string,
    index: number,
    toggle: boolean,
    range: boolean,
  ) => void;
  range: (
    scope: string,
    request: SearchRequest,
    id: string,
    index: number,
    toggle: boolean,
    load: RangeLoader,
  ) => Promise<void>;
  all: (scope: string, request: SearchRequest) => void;
  narrow: (scope: string, sequence: number, ids: string[]) => boolean;
  clear: () => void;
};
const selectionStore: StateCreator<SelectionStore> = (set, get) => ({
  ...emptySelection(),
  scope: "",
  anchorId: null,
  pending: false,
  sequence: 0,
  stable: { kind: "ids", ids: [] },
  narrow: (scope, sequence, ids) => {
    const current = get();
    if (current.scope !== scope || current.sequence !== sequence) return false;
    const selection = { kind: "ids" as const, ids };
    set({
      ...emptySelection(),
      selection,
      stable: selection,
      anchorId: null,
      pending: false,
      sequence: sequence + 1,
    });
    return true;
  },
  setScope: (scope) => {
    if (get().scope !== scope)
      set({
        ...emptySelection(),
        scope,
        anchorId: null,
        pending: false,
        sequence: get().sequence + 1,
        stable: { kind: "ids", ids: [] },
      });
  },
  select: (scope, request, id, index, toggle, range) => {
    const before = get();
    const base =
      before.scope === scope
        ? {
            ...before,
            selection: before.pending ? before.stable : before.selection,
          }
        : emptySelection();
    const result = selectAt(base, id, index, { toggle, range }, request);
    set({
      ...result,
      scope,
      anchorId: range ? before.anchorId : id,
      pending: false,
      sequence: before.sequence + 1,
      stable: result.selection,
    });
  },
  range: async (scope, request, id, index, toggle, load) => {
    const before = get();
    if (before.scope !== scope || !before.anchorId) {
      before.select(scope, request, id, index, toggle, false);
      return;
    }
    const stable = before.pending ? before.stable : before.selection;
    const sequence = before.sequence + 1;
    set({
      ...selectAt(before, id, index, { toggle, range: true }, request),
      pending: true,
      sequence,
    });
    try {
      const selection = await load({
        request,
        anchorId: before.anchorId,
        targetId: id,
        addTo: toggle ? stable : null,
      });
      if (get().sequence === sequence && get().scope === scope)
        set({ selection, stable: selection, pending: false });
    } catch (error) {
      if (get().sequence !== sequence || get().scope !== scope) return;
      set({ selection: stable, stable, pending: false });
      throw error;
    }
  },
  all: (scope, request) => {
    const selection: Selection = {
      kind: "query",
      request: { ...request, offset: 0 },
      ranges: null,
      excluded: [],
      included: [],
    };
    set({
      scope,
      anchor: null,
      anchorId: null,
      excludedPositions: {},
      selection,
      stable: selection,
      pending: false,
      sequence: get().sequence + 1,
    });
  },
  clear: () =>
    set({
      ...emptySelection(),
      anchorId: null,
      pending: false,
      sequence: get().sequence + 1,
      stable: { kind: "ids", ids: [] },
    }),
});
export const createSelectionStore = () => create(selectionStore);
type Preferences = DisplayPreferences & {
  set: (patch: Partial<Omit<Preferences, "set">>) => void;
};
export const usePreferenceStatus = create<{ error: string }>(() => ({
  error: "",
}));
let saveQueue = Promise.resolve();
let migrateLegacy = false;
const preferenceStorage = {
  async getItem(name: string) {
    migrateLegacy = false;
    const preferences = await invoke("get_preferences");
    if (preferences) return JSON.stringify({ state: preferences, version: 1 });
    migrateLegacy = true;
    return localStorage.getItem(name);
  },
  async setItem(_name: string, value: string) {
    const preferences = (JSON.parse(value) as { state: DisplayPreferences })
      .state;
    saveQueue = saveQueue
      .then(() => invoke("save_preferences", { preferences }))
      .then(() => usePreferenceStatus.setState({ error: "" }))
      .catch((error) =>
        usePreferenceStatus.setState({
          error: `表示設定を保存できません: ${String(error)}`,
        }),
      );
    await saveQueue;
  },
  async removeItem() {
    saveQueue = saveQueue
      .then(() => invoke("clear_preferences"))
      .catch((error) =>
        usePreferenceStatus.setState({
          error: `表示設定を消去できません: ${String(error)}`,
        }),
      );
    await saveQueue;
  },
};
const number = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
export const usePreferences = create<Preferences>()(
  persist(
    (set) => ({
      view: "grid",
      size: 170,
      leftWidth: 220,
      rightWidth: 290,
      explorerShare: 40,
      sort: "name",
      descending: false,
      set: (patch) => set(patch),
    }),
    {
      name: "eagleclone.preferences",
      version: 1,
      storage: createJSONStorage(() => preferenceStorage),
      skipHydration: true,
      onRehydrateStorage: () => (_state, error) => {
        if (error)
          usePreferenceStatus.setState({
            error: `表示設定を読み込めません: ${String(error)}`,
          });
      },
      merge: (saved, current) => {
        const s = (saved ?? {}) as Partial<Preferences>;
        return {
          ...current,
          view: s.view === "list" || s.view === "masonry" ? s.view : "grid",
          size: number(s.size, 170, 100, 280),
          leftWidth: number(s.leftWidth, 220, 160, 400),
          rightWidth: number(s.rightWidth, 290, 220, 450),
          explorerShare: number(s.explorerShare, 40, 20, 80),
          sort: [
            "name",
            "modified",
            "added",
            "size",
            "rating",
            "width",
            "height",
            "aspect_ratio",
          ].includes(s.sort ?? "")
            ? s.sort!
            : "name",
          descending: s.descending === true,
        };
      },
    },
  ),
);
export async function initializePreferences() {
  await usePreferences.persist.rehydrate();
  if (migrateLegacy && usePreferences.persist.hasHydrated()) {
    await preferenceStorage.setItem(
      "eagleclone.preferences",
      JSON.stringify({ state: usePreferences.getState(), version: 1 }),
    );
  }
  return (
    migrateLegacy && localStorage.getItem("eagleclone.preferences") !== null
  );
}
