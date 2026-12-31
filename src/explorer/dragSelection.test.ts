import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Filter } from "../generated/Filter";
import type { Selection } from "../generated/Selection";
import {
  discardTabSelection,
  freezeTabSelection,
  type FrozenSelection,
} from "../tabApi";
import { captureDragSelection } from "./dragSelection";

vi.mock("../tabApi", () => ({
  freezeTabSelection: vi.fn(),
  discardTabSelection: vi.fn(),
}));

const filter: Filter = { kind: "directory", path: "C:/source" };
const shared: FrozenSelection = {
  kind: "frozen",
  key: "source-tab-key",
  included: [],
  excluded: [],
};
const temporary: FrozenSelection = { ...shared, key: "drag-only-key" };

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(freezeTabSelection).mockResolvedValue(temporary);
  vi.mocked(discardTabSelection).mockResolvedValue(undefined);
});

describe("drag selection ownership", () => {
  it("discards after a late freeze on Escape, a missing drop target, or unmount", async () => {
    const freeze = defer<FrozenSelection>();
    vi.mocked(freezeTabSelection).mockReturnValue(freeze.promise);
    const finish = captureDragSelection(shared, filter, true, vi.fn());
    const ended = finish();
    const lateDrop = vi.fn();
    expect(finish(lateDrop)).toBe(ended);
    expect(discardTabSelection).not.toHaveBeenCalled();

    freeze.resolve(temporary);
    await ended;
    expect(lateDrop).not.toHaveBeenCalled();
    expect(discardTabSelection).toHaveBeenCalledExactlyOnceWith(temporary.key);
  });

  it.each([
    "move planning",
    "reader confirmation and paging",
    "native drag",
  ] as const)(
    "waits for %s before it discards a claimed selection",
    async () => {
      const ipc = defer<void>();
      const consume = vi.fn(() => ipc.promise);
      const finish = captureDragSelection(shared, filter, true, vi.fn());
      const ended = finish(consume);
      expect(finish()).toBe(ended);
      await Promise.resolve();
      expect(consume).toHaveBeenCalledExactlyOnceWith(temporary);
      expect(discardTabSelection).not.toHaveBeenCalled();

      ipc.resolve(undefined);
      await ended;
      expect(discardTabSelection).toHaveBeenCalledExactlyOnceWith(
        temporary.key,
      );
    },
  );

  it("discards the temporary key if the operation rejects", async () => {
    const finish = captureDragSelection(shared, filter, true, vi.fn());
    await expect(
      finish(async () => {
        throw Error("operation failed");
      }),
    ).rejects.toThrow("operation failed");
    expect(discardTabSelection).toHaveBeenCalledExactlyOnceWith(temporary.key);
  });

  it("leaves the original, duplicated or historical key alone", async () => {
    vi.mocked(freezeTabSelection).mockResolvedValue(shared);
    const finish = captureDragSelection(shared, filter, true, vi.fn());
    const consume = vi.fn();
    await expect(finish(consume)).rejects.toThrow(
      "ドラッグ用の選択を固定できませんでした",
    );
    expect(consume).not.toHaveBeenCalled();
    expect(freezeTabSelection).toHaveBeenCalledExactlyOnceWith(
      { ...shared, filter },
      true,
    );
    expect(discardTabSelection).not.toHaveBeenCalled();
  });

  it("does not discard a key if creation fails, and retains the old single/list-ID path with tabs off", async () => {
    vi.mocked(freezeTabSelection).mockRejectedValue(Error("freeze failed"));
    await expect(
      captureDragSelection(shared, filter, true, vi.fn())(),
    ).rejects.toThrow("freeze failed");
    const ids: Selection = { kind: "ids", ids: ["a"] };
    const consume = vi.fn();
    await captureDragSelection(ids, filter, false, vi.fn())(consume);
    expect(consume).toHaveBeenCalledExactlyOnceWith({ ...ids, filter });
    expect(freezeTabSelection).toHaveBeenCalledTimes(1);
    expect(discardTabSelection).not.toHaveBeenCalled();
  });

  it.each([
    shared,
    { kind: "ids", ids: ["already-moved", "still-visible"] },
  ] satisfies Selection[])(
    "passes the active scope to the freeze for $kind selections",
    async (selection) => {
      const consume = vi.fn();
      const finish = captureDragSelection(selection, filter, true, vi.fn());
      await finish(consume);
      expect(freezeTabSelection).toHaveBeenCalledExactlyOnceWith(
        { ...selection, filter },
        true,
      );
      // The destination gets a new key whose membership no longer depends on
      // the source result, even if the source tab changes while hovering.
      expect(consume).toHaveBeenCalledExactlyOnceWith(temporary);
      expect(discardTabSelection).toHaveBeenCalledExactlyOnceWith(
        temporary.key,
      );
    },
  );
});
