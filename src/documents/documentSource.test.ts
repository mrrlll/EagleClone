import { afterEach, expect, it, vi } from "vitest";
import { invoke as nativeInvoke } from "@tauri-apps/api/core";
import { NativeError } from "../ipc";
import { createAutosave } from "./autosave";
import { createDocumentSource } from "./documentSource";
import { createDocumentRefresh } from "./documentRefresh";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const native = vi.mocked(nativeInvoke);
const document = {
  text: "initial", revision: "revision-1", identity: "file-1",
  encoding: "utf8", crlf: false, read_only: false,
} as const;
const replaced = { code: "source_replaced", message: "原本が差し替えられています" };
afterEach(() => native.mockReset());

it("sends the saved tab identity on the first read and keeps it across a verified move", async () => {
  native.mockResolvedValueOnce({ ...document, identity: "moved-id" })
    .mockResolvedValueOnce("revision-2")
    .mockResolvedValueOnce("revision-3")
    .mockResolvedValueOnce("revision-4")
    .mockResolvedValueOnce({ ...document, revision: "revision-4", identity: "moved-id" });
  const source = createDocumentSource("asset", "original-id");
  source.pin(await source.read());
  await source.write("saved edit", "revision-1");
  await source.write("force edit", null);
  await source.restore("backup", "revision-3");
  await source.read();

  expect(native.mock.calls.map(([command, args]) => [command, args])).toEqual([
    ["read_text_file", { id: "asset", identity: "original-id" }],
    ["write_text_file", { id: "asset", text: "saved edit", revision: "revision-1", identity: "original-id" }],
    ["write_text_file", { id: "asset", text: "force edit", revision: null, identity: "original-id" }],
    ["restore_document_backup", { id: "asset", version: "backup", revision: "revision-3", identity: "original-id" }],
    ["read_text_file", { id: "asset", identity: "original-id" }],
  ]);
});

it("pins the first handle in a legacy reader and rejects a replaced file before comparing revisions", async () => {
  native.mockResolvedValueOnce(document).mockRejectedValueOnce(replaced);
  const source = createDocumentSource("asset");
  const opened = await source.read();
  source.pin(opened);
  const replace = vi.fn();
  const onError = vi.fn();
  const refresh = createDocumentRefresh({
    current: () => ({ revision: opened.revision, generation: 0 }),
    read: source.read, replace, onError,
  });
  await refresh.check();

  expect(native).toHaveBeenNthCalledWith(1, "read_text_file", { id: "asset", identity: null }, undefined);
  expect(native).toHaveBeenNthCalledWith(2, "read_text_file", { id: "asset", identity: "file-1" }, undefined);
  expect(replace).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(replaced));
});

it("keeps the draft dirty when the original file is replaced", async () => {
  native.mockRejectedValueOnce(replaced);
  const source = createDocumentSource("asset", "file-1");
  const onError = vi.fn();
  const draft = "unsaved edit";
  const autosave = createAutosave({
    save: async (force) => {
      try {
        await source.write(draft, force ? null : document.revision);
      } catch (error) {
        if (error instanceof NativeError && error.code === "source_replaced")
          source.rejectReplacement(error);
        throw error;
      }
    },
    delay: () => 1000,
    onState: vi.fn(),
    onError,
  });
  autosave.changed();
  expect(await autosave.flush()).toBe(false);
  expect(autosave.isClean()).toBe(false);
  expect(onError).toHaveBeenCalledExactlyOnceWith(replaced.message);

  expect(await autosave.overwrite()).toBe(false);
  await expect(source.read()).rejects.toMatchObject(replaced);
  await expect(source.restore("backup", "revision-1")).rejects.toMatchObject(replaced);
  expect(autosave.isClean()).toBe(false);
  expect(native).toHaveBeenCalledExactlyOnceWith("write_text_file", {
    id: "asset", identity: "file-1", revision: "revision-1", text: draft,
  }, undefined);
});
