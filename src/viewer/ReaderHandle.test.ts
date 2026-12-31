import { expect, it, vi } from "vitest";
import { prepareReaderClose } from "./ReaderHandle";

it("waits for all targets and skips discard confirmation when any save fails", async () => {
  let finish!: (ok: boolean) => void;
  const slow = new Promise<boolean>((resolve) => { finish = resolve; });
  const settled = vi.fn();
  const confirm = vi.fn(async () => true);
  const result = prepareReaderClose([
    { flush: () => false },
    { flush: () => slow, hasUnsavedTrial: () => true },
  ], confirm).then(settled);
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  finish(true);
  await result;
  expect(settled).toHaveBeenCalledWith(false);
  expect(confirm).not.toHaveBeenCalled();
});

it("asks once for distinct trial workbooks and honors cancellation", async () => {
  const first = { flush: vi.fn(() => true), hasUnsavedTrial: () => true };
  const second = { flush: () => true, hasUnsavedTrial: () => true };
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await prepareReaderClose([first, null, first, second], confirm)).toBe(false);
  expect(first.flush).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(2);
  expect(await prepareReaderClose([first, second], confirm)).toBe(true);
});

it("keeps the entire group when a save rejects", async () => {
  const another = vi.fn(() => true);
  expect(await prepareReaderClose([
    { flush: async () => { throw Error("save failure"); } },
    { flush: another },
  ])).toBe(false);
  expect(another).toHaveBeenCalledOnce();
});
