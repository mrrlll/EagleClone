import { describe, expect, it } from "vitest";
import { actions, matchesShortcut } from "../actions";
import {
  advances,
  clock,
  defaultPrefs,
  nextRepeat,
  readPrefs,
  spoken,
} from "./audioStore";

const key = (key: string, shiftKey = false, ctrlKey = false) => ({
  key,
  shiftKey,
  ctrlKey,
  altKey: false,
  metaKey: false,
});

describe("audio player preferences", () => {
  it("reads what was saved and ignores what is broken", () => {
    expect(readPrefs(null)).toEqual(defaultPrefs);
    expect(readPrefs("{")).toEqual(defaultPrefs);
    expect(
      readPrefs(
        JSON.stringify({
          volume: 0.3,
          muted: true,
          repeat: "one",
          autoAdvance: false,
        }),
      ),
    ).toEqual({ volume: 0.3, muted: true, repeat: "one", autoAdvance: false });
    expect(
      readPrefs(JSON.stringify({ volume: 4, repeat: "x", autoAdvance: 1 })),
    ).toEqual({ volume: 1, muted: false, repeat: "off", autoAdvance: null });
  });

  it("plays on through long files and stops after short sounds by default", () => {
    expect(advances(defaultPrefs, 9 * 60_000)).toBe(true);
    expect(advances(defaultPrefs, 800)).toBe(false);
    expect(advances(defaultPrefs, null)).toBe(true);
    expect(advances({ ...defaultPrefs, autoAdvance: true }, 800)).toBe(true);
    expect(advances({ ...defaultPrefs, autoAdvance: false }, 9e6)).toBe(false);
    // Repeating the whole queue always moves on.
    expect(
      advances({ ...defaultPrefs, repeat: "all", autoAdvance: false }, 800),
    ).toBe(true);
  });

  it("cycles repeat off → all → one → off", () => {
    expect(nextRepeat.off).toBe("all");
    expect(nextRepeat.all).toBe("one");
    expect(nextRepeat.one).toBe("off");
  });

  it("shows and reads times", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(268.3)).toBe("4:28");
    expect(clock(3725)).toBe("1:02:05");
    expect(clock(NaN)).toBe("0:00");
    expect(spoken(268.3)).toBe("4 分 28 秒");
    expect(spoken(9)).toBe("9 秒");
    expect(spoken(3725)).toBe("1 時間 2 分 5 秒");
  });
});

describe("audio keys", () => {
  it("leave M to the note and the arrows to the list", () => {
    expect(matchesShortcut("audioToggle", key("k"))).toBe(true);
    expect(matchesShortcut("audioToggle", key("k", false, true))).toBe(false);
    expect(matchesShortcut("audioBack", key("j"))).toBe(true);
    expect(matchesShortcut("audioForward", key("l"))).toBe(true);
    expect(matchesShortcut("audioPrevious", key("J", true))).toBe(true);
    expect(matchesShortcut("audioBack", key("J", true))).toBe(false);
    expect(matchesShortcut("audioNext", key("L", true))).toBe(true);
    expect(matchesShortcut("audioMute", key("M", true))).toBe(true);
    expect(matchesShortcut("audioMute", key("m"))).toBe(false);
    expect(matchesShortcut("inspectorNote", key("m"))).toBe(true);
    expect(matchesShortcut("inspectorNote", key("M", true))).toBe(false);
    // No other shortcut answers to the player's keys.
    const others = Object.keys(actions).filter(
      (name) => !name.startsWith("audio"),
    ) as (keyof typeof actions)[];
    for (const event of [
      key("k"),
      key("j"),
      key("l"),
      key("M", true),
      key("J", true),
      key("L", true),
    ])
      for (const other of others)
        expect(matchesShortcut(other, event), `${other} ${event.key}`).toBe(
          false,
        );
  });
});
