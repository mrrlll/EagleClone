import { afterEach, expect, it, vi } from "vitest";

const id = "19dbf3f7-cb14-4a0a-a431-9b2f6f2e18d0";
function pending(patch = {}) {
  return {
    meta: {
      id,
      display_name: "image.png",
      image_url: "https://example.test/image.png",
      page_url: null,
      page_title: "",
      kind: "image",
      folders: ["folder-1"],
      tags: ["参考"],
    },
    suggested: "image.png",
    hash: "unused",
    status: "downloading",
    created: 1,
    ...patch,
  };
}
async function worker(
  record: ReturnType<typeof pending>,
  downloads: unknown[],
) {
  vi.resetModules();
  const data: Record<string, unknown> = { ["capture:" + id]: record };
  const event = () => ({ addListener: vi.fn() });
  const native = vi.fn().mockResolvedValue({ ok: true });
  const chromeMock = {
    storage: {
      local: {
        get: vi.fn(async (key: string | null) =>
          structuredClone(key ? { [key]: data[key] } : data),
        ),
        set: vi.fn(async (patch: Record<string, unknown>) => {
          Object.assign(data, structuredClone(patch));
        }),
        remove: vi.fn(async (key: string | string[]) => {
          for (const item of [key].flat()) delete data[item];
        }),
      },
      onChanged: event(),
    },
    runtime: {
      id: "fixture",
      getURL: (path: string) => "chrome-extension://fixture/" + path,
      sendNativeMessage: native,
      onInstalled: event(),
      onStartup: event(),
      onMessage: event(),
    },
    downloads: {
      search: vi.fn(async () => downloads),
      onDeterminingFilename: event(),
      onChanged: event(),
    },
    contextMenus: { onClicked: event() },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
    },
  };
  vi.stubGlobal("chrome", chromeMock);
  await import("./background");
  return { data, native, chromeMock };
}
afterEach(() => vi.unstubAllGlobals());

it("worker再起動で保存IDが未記録でも固有名の完了ダウンロードを復旧する", async () => {
  const filePath = `C:\\Downloads\\EagleClone\\${id}-image.png`;
  const { data, native } = await worker(pending(), [
    {
      id: 42,
      byExtensionId: "fixture",
      filename: filePath,
      state: "complete",
      danger: "safe",
    },
  ]);
  await vi.waitFor(() =>
    expect(data["capture:" + id]).toMatchObject({
      status: "sent",
      downloadId: 42,
      filePath,
    }),
  );
  expect(native).toHaveBeenCalledWith(
    "local.eagleclone.collector",
    expect.objectContaining({
      command: "collect",
      request: expect.objectContaining({
        file_path: filePath,
        display_name: "image.png",
        folders: ["folder-1"],
        tags: ["参考"],
      }),
    }),
  );
});

it("ブラウザー履歴を消した後も検証済み保存先から未送信を再送する", async () => {
  const filePath = `C:\\Downloads\\EagleClone\\${id}-image.png`;
  const { data, native } = await worker(
    pending({ status: "sending", downloadId: 42, filePath }),
    [],
  );
  await vi.waitFor(() =>
    expect(data["capture:" + id]).toMatchObject({ status: "sent" }),
  );
  expect(native).toHaveBeenCalledOnce();
});

it("中断したダウンロードを処理中のまま残さず再開案内を出す", async () => {
  const { data, native } = await worker(pending({ downloadId: 42 }), [
    { id: 42, state: "interrupted" },
  ]);
  await vi.waitFor(() =>
    expect(data["capture:" + id]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("中断"),
    }),
  );
  expect(native).not.toHaveBeenCalled();
});

it("保存履歴と保存先の両方が不明なら失敗として残す", async () => {
  const { data, native } = await worker(pending({ downloadId: 42 }), []);
  await vi.waitFor(() =>
    expect(data["capture:" + id]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("保存状況"),
    }),
  );
  expect(native).not.toHaveBeenCalled();
});

it("未承認の危険判定ではNativeホストへ送らない", async () => {
  const { data, native } = await worker(pending({ downloadId: 42 }), [
    {
      id: 42,
      state: "complete",
      danger: "dangerous",
      filename: "C:\\Downloads\\image.png",
    },
  ]);
  await vi.waitFor(() =>
    expect(data["capture:" + id]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("安全性"),
    }),
  );
  expect(native).not.toHaveBeenCalled();
});

it("タブで開いた設定画面からの要求には答え、ページからはパネル用の要求だけ受ける", async () => {
  const { chromeMock, native } = await worker(pending({ status: "sent" }), []);
  const listener = chromeMock.runtime.onMessage.addListener.mock.calls[0][0];
  const ask = (message: unknown, sender: unknown) =>
    new Promise((resolve) => {
      const handled = listener(message, sender, resolve);
      if (handled !== true) resolve("ignored");
    });
  const optionsTab = {
    id: "fixture",
    url: "chrome-extension://fixture/options.html",
    tab: { id: 7 },
  };
  expect(await ask({ type: "status" }, optionsTab)).toEqual({
    value: { ok: true },
  });
  expect(native).toHaveBeenCalledWith("local.eagleclone.collector", {
    command: "status",
  });
  const page = {
    id: "fixture",
    url: "https://example.test/",
    tab: { id: 8 },
  };
  expect(await ask({ type: "discard", id }, page)).toBe("ignored");
  expect(await ask({ type: "status" }, { ...page, id: "other" })).toBe(
    "ignored",
  );
});
