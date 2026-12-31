import { describe, expect, it, vi } from "vitest";
import { saveReaderLayout } from "./readerSettingsTransition";
import { defaultSettings, withValue } from "../settings/settingsStore";
import type { AppSettings } from "../generated/AppSettings";
import type { ReaderHandle } from "../viewer/ReaderHandle";

const off = { ...defaultSettings, paneLayout: "four" as const };
const enabled = withValue(off, "general", "readerTabs", true);
const three = { ...enabled, paneLayout: "three" as const };

function transition(handles: ReaderHandle[]) {
  const commit = vi.fn();
  const rollback = vi.fn(async () => {});
  const stage = vi.fn(async () => ({ commit, rollback }));
  return { handles: () => handles, stage, commit, rollback };
}

describe("settings that change the file reader layout", () => {
  it("blocks a conflicting legacy document before changing the setting or tab state", async () => {
    const legacy = transition([{ flush: async () => false }]);
    const save = vi.fn(async (next: AppSettings) => next);
    await expect(saveReaderLayout(off, enabled, save, legacy, transition([]))).rejects.toThrow("表示設定");
    expect(save).not.toHaveBeenCalled();
    expect(legacy.stage).not.toHaveBeenCalled();
    expect(legacy.commit).not.toHaveBeenCalled();
  });

  it.each([off, three])("retains a legacy Excel trial when enabling is cancelled", async (previous) => {
    const legacy = transition([{ flush: () => true, hasUnsavedTrial: () => true }]);
    const confirm = vi.fn(async () => false);
    const save = vi.fn(async (next: AppSettings) => next);
    await expect(saveReaderLayout(previous, enabled, save, legacy, transition([]), confirm))
      .rejects.toThrow("表示設定");
    expect(confirm).toHaveBeenCalledWith(1);
    expect(save).not.toHaveBeenCalled();
    expect(legacy.commit).not.toHaveBeenCalled();
  });

  it("waits for the legacy save, stages the tab and keeps the old mount until settings save succeeds", async () => {
    let completeFlush!: (ok: boolean) => void;
    let completeSave!: (settings: AppSettings) => void;
    const flush = new Promise<boolean>((resolve) => { completeFlush = resolve; });
    const written = new Promise<AppSettings>((resolve) => { completeSave = resolve; });
    const legacy = transition([{ flush: () => flush }]);
    const save = vi.fn(() => written);
    const attempt = saveReaderLayout(three, enabled, save, legacy, transition([]));
    expect(legacy.stage).not.toHaveBeenCalled();
    completeFlush(true);
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(enabled));
    expect(legacy.stage).toHaveBeenCalledOnce();
    expect(legacy.commit).not.toHaveBeenCalled();
    completeSave(enabled);
    await expect(attempt).resolves.toBe(enabled);
    expect(legacy.commit).toHaveBeenCalledOnce();
  });

  it("rolls back a staged tab if the settings write fails", async () => {
    const legacy = transition([{ flush: () => true }]);
    const save = vi.fn(async () => {
      throw Error("設定を書き込めません");
    });
    await expect(saveReaderLayout(off, enabled, save, legacy, transition([]))).rejects.toThrow("設定を書き込めません");
    expect(legacy.rollback).toHaveBeenCalledOnce();
    expect(legacy.commit).not.toHaveBeenCalled();
  });

  it.each([off, three])("preserves background tabs if disabling cannot save them", async (next) => {
    const disabled = transition([{ flush: () => false }]);
    const save = vi.fn(async (settings: AppSettings) => settings);
    await expect(saveReaderLayout(enabled, next, save, transition([]), disabled)).rejects.toThrow("表示設定");
    expect(disabled.commit).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });
});
