import { expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { invoke as nativeInvoke } from "@tauri-apps/api/core";
import { invoke, NativeError } from "./ipc";

it("共有エラーの理由とコードを保持し、画面には日本語の理由を表示する", async () => {
  vi.mocked(nativeInvoke).mockRejectedValueOnce({
    code: "permission_denied",
    message: "元ファイルを読めません",
    retryable: false,
  });
  const error = await invoke("open_asset", { id: "item", reveal: false }).catch(
    (e) => e,
  );
  expect(error).toBeInstanceOf(NativeError);
  if (!(error instanceof NativeError))
    throw new Error("NativeErrorを受け取れませんでした");
  expect(error.code).toBe("permission_denied");
  expect(String(error)).toBe("元ファイルを読めません");
  expect(error.retryable).toBe(false);
});
it("旧文字列や通常のErrorを読めるままにし、失敗した変更を自動再実行しない", async () => {
  expect(String(new NativeError("参照先がありません"))).toBe(
    "参照先がありません",
  );
  expect(new NativeError(new Error("接続に失敗"))).toMatchObject({
    message: "接続に失敗",
    code: "operation_failed",
  });
  vi.mocked(nativeInvoke).mockClear().mockRejectedValueOnce({
    code: "busy",
    message: "ファイルを使用中です",
    retryable: true,
  });
  await expect(
    invoke("execute_operation", { id: "plan" }),
  ).rejects.toMatchObject({ code: "busy", retryable: true });
  expect(nativeInvoke).toHaveBeenCalledTimes(1);
});
