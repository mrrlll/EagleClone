import { beforeEach, expect, it, vi } from "vitest";
import { notifyError } from "./app/useNotifications";
import type { OperationPlan } from "./generated/OperationPlan";
import { invoke } from "./ipc";
import { runNow } from "./useOperationPlanner";

vi.mock("./ipc", () => ({ invoke: vi.fn() }));
vi.mock("./app/useNotifications", () => ({ notifyError: vi.fn() }));

const request = {
  kind: "rename",
  asset_id: "asset",
  filename: "new.png",
} as const;
const planned: OperationPlan = {
  id: "plan",
  kind: "rename",
  state: "planned",
  created_ms: 0,
  total: 1,
  items: [],
};
const native = vi.mocked(invoke);
beforeEach(() => {
  native.mockReset();
  vi.mocked(notifyError).mockReset();
});

it("resumes a journal at most once with the same plan id", async () => {
  native
    .mockResolvedValueOnce(planned)
    .mockResolvedValueOnce({ ...planned, state: "needs_review" })
    .mockResolvedValueOnce({ ...planned, state: "completed" });
  await runNow(request);
  expect(native.mock.calls).toEqual([
    ["plan_operation", { request }],
    ["execute_operation", { id: "plan" }],
    ["execute_operation", { id: "plan" }],
  ]);
});

it("reports the rename error after trying to cancel a still unfinished plan", async () => {
  const unfinished: OperationPlan = {
    ...planned,
    state: "needs_review",
    items: [
      {
        asset_id: "asset",
        source: "before.png",
        target: "new.png",
        state: "needs_review",
        message: "名前は使用済みです",
      },
    ],
  };
  native
    .mockResolvedValueOnce(planned)
    .mockResolvedValueOnce(unfinished)
    .mockResolvedValueOnce(unfinished)
    .mockRejectedValueOnce("cancellation refused");
  await expect(runNow(request)).rejects.toThrow("名前は使用済みです");
  expect(native).toHaveBeenCalledTimes(4);
  expect(native).toHaveBeenLastCalledWith("cancel_operation", { id: "plan" });
  expect(notifyError).toHaveBeenCalledWith(
    "cancellation refused",
    "未完了の名前変更を確認してください",
  );
});
