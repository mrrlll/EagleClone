import { expect, it, vi } from "vitest";
import type { Asset } from "../generated/Asset";
import { useNotifications } from "../app/useNotifications";
import { createMetadataSaver, edits } from "./metadataSave";

it("reports a failed draft after the selection moves on and saves a newer queued edit", async () => {
  useNotifications.setState({ messages: [] });
  const asset: Asset = {
    id: "file",
    path: "a.png",
    kind: "image",
    thumbnail: null,
    missing: false,
    width: 20,
    height: 20,
    size: 12,
    duration_ms: null,
    indexed_ms: 0,
    modified_ms: 0,
    used_ms: null,
    annotation_match: false,
    name: "file",
    tags: "",
    note: "",
    rating: 0,
  };
  const saved = { current: edits(asset) };
  let reject!: (reason: unknown) => void;
  const first = vi.fn(
    () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      }),
  );
  const second = vi.fn(async () => {});
  const save = createMetadataSaver(saved, vi.fn());
  const inFlight = save(asset, { ...saved.current, note: "first" }, first);
  await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
  const pending = save(asset, { ...saved.current, note: "final" }, second);
  expect(second).not.toHaveBeenCalled();
  reject(Error("could not write"));
  await inFlight;
  await pending;
  expect(saved.current.note).toBe("final");
  expect(useNotifications.getState().messages).toEqual([
    expect.objectContaining({
      kind: "error",
      text: "ファイル情報を保存できませんでした",
      detail: "Error: could not write",
    }),
    expect.objectContaining({ kind: "success", text: "保存しました" }),
  ]);
});
