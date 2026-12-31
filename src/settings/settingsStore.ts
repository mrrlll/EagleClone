import { create } from "zustand";
import { subscribeTauriEvent, tauriEvents } from "../events";
import { invoke } from "../ipc";
import type { AppSettings } from "../generated/AppSettings";

/** The same values as `AppSettings::default()` in Rust, until the saved ones arrive. */
export const defaultSettings: AppSettings = {
  paneLayout: "three",
  explorerPosition: "left",
  general: {
    zoom: 100,
    showCounts: true,
    autostart: false,
    closeToTray: true,
    externalSeparateWindow: false,
    externalImportDirectory: "",
    explorerTabs: false,
    readerTabs: false,
  },
  sidebar: { hidden: [], folderDoubleClick: "toggle" },
  controls: {
    wheelZoom: true,
    hoverAnimation: true,
    doubleClick: "preview",
    space: "preview",
  },
  preview: {
    smoothing: "smooth",
    transparencyGrid: true,
    videoAutoplay: false,
    loopShortVideos: false,
    mediaDisplay: "overlay",
  },
  capture: { autoTag: false },
  notifications: { collector: true },
  inspector: { order: [], hidden: [] },
};

export type Section = Exclude<
  keyof AppSettings,
  "paneLayout" | "explorerPosition"
>;

/** A copy of `settings` with one value changed. */
export function withValue<S extends Section, K extends keyof AppSettings[S]>(
  settings: AppSettings,
  section: S,
  key: K,
  value: AppSettings[S][K],
): AppSettings {
  return { ...settings, [section]: { ...settings[section], [key]: value } };
}

export function sameSettings(a: AppSettings, b: AppSettings) {
  return JSON.stringify(a) === JSON.stringify(b);
}

type SaveSettings = (next: AppSettings) => Promise<AppSettings>;
type ReaderSettingsSave = (next: AppSettings, persist: SaveSettings) => Promise<AppSettings>;
let saveWithReaders: ReaderSettingsSave | undefined;

export function registerReaderSettingsSave(handler: ReaderSettingsSave) {
  saveWithReaders = handler;
  return () => {
    if (saveWithReaders === handler) saveWithReaders = undefined;
  };
}

/**
 * Saved settings, which the rest of the app reads, and whether the 環境設定
 * screen is open. The screen keeps its unsaved edits to itself.
 */
export const useSettings = create<{
  saved: AppSettings;
  open: boolean;
  category: string;
  show: (category?: string) => void;
  close: () => void;
  /** Saves and carries out `next`; the saved (normalised) value comes back. */
  save: (next: AppSettings) => Promise<AppSettings>;
}>()((set) => ({
  saved: defaultSettings,
  open: false,
  category: "general",
  show: (category) =>
    set((state) => ({ open: true, category: category ?? state.category })),
  close: () => set({ open: false }),
  save: async (next) => {
    const persist: SaveSettings = (settings) => invoke("save_settings", { settings });
    const saved = await (saveWithReaders ? saveWithReaders(next, persist) : persist(next));
    set({ saved });
    return saved;
  },
}));

/** Settings that only change how things are drawn go to the root element for CSS. */
function reflect({ preview }: AppSettings) {
  const root = document.documentElement;
  root.dataset.smoothing = preview.smoothing;
  root.toggleAttribute("data-transparency-grid", preview.transparencyGrid);
}

/** Reads the saved settings once at start, and follows later saves. */
export function loadSettings() {
  reflect(useSettings.getState().saved);
  useSettings.subscribe((state, previous) => {
    if (state.saved !== previous.saved) reflect(state.saved);
  });
  void invoke("get_settings")
    .then((saved) => useSettings.setState({ saved }))
    .catch(() => {
      // Defaults stay; the screen shows an error if saving fails too.
    });
  const settings = subscribeTauriEvent<AppSettings>(tauriEvents.settingsChanged, (event) =>
    useSettings.setState({ saved: event.payload }),
  );
  void settings.ready.catch(() => {});
}
