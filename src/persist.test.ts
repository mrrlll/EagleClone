import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "./ipc";
import { readLocal, uiState, writeLocal } from "./persist";
import {
  defaultPdfView,
  readPdfPosition,
  savePdfPosition,
} from "./viewer/pdfPosition";

vi.mock("./ipc", () => ({ invoke: vi.fn() }));

const native = vi.mocked(invoke);
beforeEach(() => {
  native.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

function useStorage(entries = new Map<string, string>()) {
  vi.stubGlobal("localStorage", {
    get length() {
      return entries.size;
    },
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, raw: string) => entries.set(key, raw),
    key: (index: number) => [...entries.keys()][index] ?? null,
    removeItem: (key: string) => entries.delete(key),
  });
  return entries;
}

describe("local preferences", () => {
  it("preserves JSON and falls back after malformed or inaccessible storage", () => {
    const entries = useStorage();
    expect(writeLocal("layout", { open: true })).toBe(true);
    expect(entries.get("layout")).toBe('{"open":true}');
    const decode = (value: unknown) =>
      (value as { open?: boolean })?.open ?? false;
    expect(readLocal("layout", decode, false)).toBe(true);
    entries.set("layout", "{");
    expect(readLocal("layout", decode, false)).toBe(false);
    vi.stubGlobal("localStorage", undefined);
    expect(readLocal("layout", decode, false)).toBe(false);
    expect(writeLocal("layout", { open: true })).toBe(false);
  });

  it("reads legacy PDF positions and keeps the newest 200 without touching other keys", () => {
    const entries = useStorage(
      new Map([
        ["pdf-position:old", "malformed"],
        ["pdf-panel", '{"open":true}'],
      ]),
    );
    for (let i = 0; i < 199; i++) {
      entries.set(
        `pdf-position:${i}`,
        JSON.stringify({
          page: 2,
          scale: "page-fit",
          updated: i + 1,
        }),
      );
    }
    expect(readPdfPosition("0")).toEqual({
      page: 2,
      scale: "page-fit",
      ...defaultPdfView,
    });
    expect(readPdfPosition("old")).toBeNull();
    savePdfPosition("current", { page: 3, scale: "1.2", ...defaultPdfView });
    expect(entries.has("pdf-position:old")).toBe(false);
    expect(entries.get("pdf-panel")).toBe('{"open":true}');
    expect(entries.size).toBe(201);
    expect(readPdfPosition("current")?.page).toBe(3);
  });
});

describe("library preferences", () => {
  const state = uiState("extended", {
    decode: (value) => (value ?? {}) as Record<string, boolean>,
    fallback: {},
  });

  it("retains the raw value even when decoding fails", async () => {
    native.mockResolvedValueOnce("[");
    await expect(state.load()).resolves.toEqual({ raw: "[", value: {} });
    expect(native).toHaveBeenCalledWith("ui_state", { key: "extended" });
  });

  it("serializes writes and continues after a failed save", async () => {
    let fail!: (error: Error) => void;
    native.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    native.mockResolvedValueOnce(undefined);
    const writer = state.writer();
    const first = writer.write({ first: true });
    const second = writer.writeRaw('{"second":true}');
    await Promise.resolve();
    expect(native).toHaveBeenCalledTimes(1);
    expect(native).toHaveBeenNthCalledWith(1, "save_ui_state", {
      key: "extended",
      value: '{"first":true}',
    });
    fail(Error("first write failed"));
    await Promise.all([first, second]);
    expect(native).toHaveBeenNthCalledWith(2, "save_ui_state", {
      key: "extended",
      value: '{"second":true}',
    });
  });

  it("merges changes into the latest persisted state and reports IPC failures", async () => {
    const error = Error("reading failed");
    native
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce('{"first":true}')
      .mockResolvedValueOnce(undefined);
    const writer = state.writer();
    const onError = vi.fn();
    await writer.update(
      (previous) => ({ ...previous, skipped: true }),
      onError,
    );
    await writer.update(
      (previous) => ({ ...previous, second: false }),
      onError,
    );
    expect(onError).toHaveBeenCalledWith(error);
    expect(native).toHaveBeenNthCalledWith(3, "save_ui_state", {
      key: "extended",
      value: '{"first":true,"second":false}',
    });
  });
});
