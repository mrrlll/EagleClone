import { describe, expect, it, vi } from "vitest";

vi.mock("../ipc", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
// The categories render other screens; only their names and words matter here.
vi.mock("../app/Collector", () => ({ CollectorSettings: () => null }));
vi.mock("./CacheSettings", () => ({ CacheSettings: () => null }));
vi.mock("../ui/AppVersion", () => ({ AppVersion: () => null }));

const { invoke } = await import("../ipc");
const { defaultSettings, registerReaderSettingsSave, sameSettings, useSettings, withValue } =
  await import("./settingsStore");
const { categories, matchCategories } = await import("./categories");

describe("settings store", () => {
  it("starts with both tab settings off and edits them independently", () => {
    expect(defaultSettings.general.explorerTabs).toBe(false);
    expect(defaultSettings.general.readerTabs).toBe(false);
    const next = withValue(defaultSettings, "general", "explorerTabs", true);
    expect(next.general.explorerTabs).toBe(true);
    expect(next.general.readerTabs).toBe(false);
  });

  it("keeps display settings when the reader cannot prepare to close", async () => {
    const current = {
      ...withValue(defaultSettings, "general", "readerTabs", true),
      paneLayout: "four" as const,
    };
    useSettings.setState({ saved: current });
    vi.mocked(invoke).mockClear();
    const unregister = registerReaderSettingsSave(async () => {
      throw Error("編集中のファイルを保存できません。");
    });
    try {
      await expect(useSettings.getState().save(defaultSettings)).rejects.toThrow("保存できません");
      expect(useSettings.getState().saved).toBe(current);
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      unregister();
      useSettings.setState({ saved: defaultSettings });
    }
  });
  it("changes one value without touching the rest", () => {
    const next = withValue(defaultSettings, "general", "zoom", 125);
    expect(next.general.zoom).toBe(125);
    expect(defaultSettings.general.zoom).toBe(100);
    expect(next.controls).toBe(defaultSettings.controls);
    expect(sameSettings(next, defaultSettings)).toBe(false);
    expect(
      sameSettings(withValue(next, "general", "zoom", 100), defaultSettings),
    ).toBe(true);
  });

  it("keeps the saved value only when saving succeeds", async () => {
    const wanted = withValue(defaultSettings, "general", "showCounts", false);
    vi.mocked(invoke).mockResolvedValueOnce(wanted);
    await useSettings.getState().save(wanted);
    expect(useSettings.getState().saved.general.showCounts).toBe(false);
    expect(invoke).toHaveBeenCalledWith("save_settings", { settings: wanted });

    vi.mocked(invoke).mockRejectedValueOnce(new Error("refused"));
    await expect(useSettings.getState().save(defaultSettings)).rejects.toThrow(
      "refused",
    );
    expect(useSettings.getState().saved.general.showCounts).toBe(false);
  });
});

describe("settings search", () => {
  it("lists every category without a query", () => {
    expect(matchCategories("  ")).toHaveLength(categories.length);
  });
  it("finds categories by their items", () => {
    expect(matchCategories("トレイ").map((c) => c.id)).toEqual(["general"]);
    expect(matchCategories("space").map((c) => c.id)).toContain("controls");
    expect(matchCategories("未分類").map((c) => c.id)).toEqual(["sidebar"]);
    expect(matchCategories("存在しない設定")).toEqual([]);
  });
});
