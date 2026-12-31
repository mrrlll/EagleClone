import { afterEach, expect, it, vi } from "vitest";
import { createAutosave } from "./autosave";
import { NativeError } from "../ipc";

afterEach(() => vi.useRealTimers());

it("flushes edits made during a save when the editor unmounts", async () => {
  vi.useFakeTimers();
  let text = "first";
  let finish!: () => void;
  const writes: string[] = [];
  const save = vi.fn(async () => {
    writes.push(text);
    if (writes.length === 1)
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
  });
  const onError = vi.fn();
  const autosave = createAutosave({
    save,
    delay: () => 1000,
    onState: vi.fn(),
    onError,
  });
  autosave.changed();
  await vi.advanceTimersByTimeAsync(1000);
  text = "final";
  autosave.changed();
  const close = autosave.unmount();
  expect(writes).toEqual(["first"]);
  finish();
  expect(await close).toBe(true);
  expect(writes).toEqual(["first", "final"]);
  expect(onError).not.toHaveBeenCalled();
});

it("serializes a regular flush and force save waiting on the same operation", async () => {
  const finishes: (() => void)[] = [];
  const save = vi.fn(
    (_force: boolean) => new Promise<void>((resolve) => finishes.push(resolve)),
  );
  const autosave = createAutosave({
    save,
    delay: () => 1000,
    onState: vi.fn(),
    onError: vi.fn(),
  });
  autosave.changed();
  const first = autosave.flush();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  autosave.changed();
  const second = autosave.flush();
  const overwrite = autosave.overwrite();
  finishes[0]();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith(false);
  finishes[1]();
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(3));
  expect(save).toHaveBeenLastCalledWith(true);
  finishes[2]();
  expect(await Promise.all([first, second, overwrite])).toEqual([
    true,
    true,
    true,
  ]);
});

it("reports a conflict after the editor is gone", async () => {
  const onError = vi.fn();
  const onState = vi.fn();
  const autosave = createAutosave({
    save: async () => {
      throw new NativeError({ code: "conflict", message: "external change" });
    },
    delay: () => 1000,
    onState,
    onError,
  });
  autosave.changed();
  expect(await autosave.unmount()).toBe(false);
  expect(onError).toHaveBeenCalledWith("external change");
  expect(onState).toHaveBeenCalledOnce();
});

it("exposes an editor as clean only after its save has settled", async () => {
  let finish!: () => void;
  const save = () => new Promise<void>((resolve) => { finish = resolve; });
  const autosave = createAutosave({
    save,
    delay: () => 1000,
    onState: vi.fn(),
    onError: vi.fn(),
  });
  expect(autosave.isClean()).toBe(true);
  autosave.changed();
  expect(autosave.isClean()).toBe(false);
  const job = autosave.flush();
  await Promise.resolve();
  expect(autosave.isClean()).toBe(false);
  finish();
  await job;
  expect(autosave.isClean()).toBe(true);
});
