import { create } from "zustand";
import { invoke } from "../ipc";

/** J / L move this far. */
export const seekStep = 5;

export type Repeat = "off" | "all" | "one";

/** What the player remembers between files and across restarts. */
interface AudioPrefs {
  volume: number;
  muted: boolean;
  repeat: Repeat;
  /** Continuous play; null follows the file's length (see `advances`). */
  autoAdvance: boolean | null;
}

const key = "audioPlayer";
export const defaultPrefs: AudioPrefs = {
  volume: 0.8,
  muted: false,
  repeat: "off",
  autoAdvance: null,
};

export function readPrefs(raw: string | null): AudioPrefs {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<AudioPrefs> | null;
    if (!value || typeof value !== "object") return defaultPrefs;
    return {
      volume:
        typeof value.volume === "number" && value.volume >= 0
          ? Math.min(1, value.volume)
          : defaultPrefs.volume,
      muted: value.muted === true,
      repeat: (["off", "all", "one"] as const).includes(value.repeat as Repeat)
        ? (value.repeat as Repeat)
        : "off",
      autoAdvance:
        typeof value.autoAdvance === "boolean" ? value.autoAdvance : null,
    };
  } catch {
    return defaultPrefs;
  }
}

/** Short sounds (effects) stop at the end unless continuous play is chosen. */
const shortSound = 30_000;
export function advances(prefs: AudioPrefs, durationMs: number | null) {
  if (prefs.repeat === "all") return true;
  if (prefs.autoAdvance != null) return prefs.autoAdvance;
  return durationMs == null || durationMs >= shortSound;
}

export const nextRepeat: Record<Repeat, Repeat> = {
  off: "all",
  all: "one",
  one: "off",
};

/** The player's commands, for keys pressed outside it. */
interface AudioControls {
  toggle(): void;
  seekBy(seconds: number): void;
  toggleMute(): void;
  previous(): void;
  next(): void;
  /** Pauses only; the player stays open. */
  pause(): void;
}

export const useAudio = create<{
  prefs: AudioPrefs;
  /** The file in the player and whether it is sounding. */
  current: { id: string; playing: boolean } | null;
  controls: AudioControls | null;
  /** Started (or last played) with Space or Enter: Escape pauses it. */
  keyed: boolean;
}>(() => ({
  prefs: defaultPrefs,
  current: null,
  controls: null,
  keyed: false,
}));

let changed = false;
let saving = Promise.resolve();
/** Reads the saved choices once at start (`ui_state`, kept with the library). */
export async function loadAudioPrefs() {
  const raw = await invoke("ui_state", { key }).catch(() => null);
  if (!changed) useAudio.setState({ prefs: readPrefs(raw) });
}

export function setAudioPrefs(change: Partial<AudioPrefs>) {
  const prefs = { ...useAudio.getState().prefs, ...change };
  changed = true;
  useAudio.setState({ prefs });
  const value = JSON.stringify(prefs);
  saving = saving
    .then(() => invoke("save_ui_state", { key, value }))
    // The choice still holds until the app closes.
    .catch(() => {});
}
