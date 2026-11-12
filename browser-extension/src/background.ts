import type { CollectorRequest } from "../../src/generated/CollectorRequest";
import type { CollectorMessage } from "../../src/generated/CollectorMessage";
import { filename, imageUrl, urlHash, webUrl } from "./utils";
const HOST = "local.eagleclone.collector";
const PREFIX = "capture:";
type Pending = {
  meta: Omit<CollectorRequest, "file_path">;
  hash: string;
  suggested: string;
  downloadId?: number;
  filePath?: string;
  status: "downloading" | "sending" | "sent" | "failed";
  error?: string;
  created: number;
};
let changes = Promise.resolve();
async function records(): Promise<Pending[]> {
  const data = await chrome.storage.local.get(null);
  return Object.entries(data)
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([, value]) => value as Pending)
    .sort((a, b) => b.created - a.created);
}
async function update(id: string, patch: Partial<Pending>): Promise<void> {
  changes = changes
    .catch(() => {})
    .then(async () => {
      const key = PREFIX + id;
      const data = await chrome.storage.local.get(key);
      if (data[key])
        await chrome.storage.local.set({
          [key]: { ...(data[key] as Pending), ...patch },
        });
    });
  return changes;
}
async function native(message: CollectorMessage): Promise<void> {
  const reply: unknown = await chrome.runtime.sendNativeMessage(HOST, message);
  if (
    !reply ||
    typeof reply !== "object" ||
    !("ok" in reply) ||
    reply.ok !== true
  )
    throw Error(
      reply && typeof reply === "object" && "error" in reply
        ? String(reply.error)
        : "EagleCloneからの応答が不正です。",
    );
}
async function send(
  record: Pending,
  item?: chrome.downloads.DownloadItem,
): Promise<void> {
  try {
    const found =
      item ||
      (record.downloadId === undefined
        ? undefined
        : (await chrome.downloads.search({ id: record.downloadId }))[0]);
    if (found && found.state !== "complete") {
      if (found.state === "interrupted")
        throw Error(
          "ダウンロードが中断されました。ブラウザーで再開するか、画像を選び直してください。",
        );
      return;
    }
    if (!found && !record.filePath)
      throw Error("保存状況を確認できません。画像を選び直してください。");
    if (
      found &&
      !["safe", "accepted", "deepScannedSafe"].includes(found.danger)
    )
      throw Error(
        "ブラウザーのダウンロード画面でファイルの安全性を確認してください。",
      );
    // A successful download was already checked before filePath was recorded.
    // Its history may subsequently have been cleared in the browser.
    const filePath = found?.filename || record.filePath!;
    const base = filePath.split(/[\\/]/).pop() || record.suggested;
    const display = base.startsWith(record.meta.id + "-")
      ? base.slice(37)
      : base;
    await update(record.meta.id, {
      status: "sending",
      filePath,
      error: undefined,
    });
    await native({
      command: "collect",
      request: {
        ...record.meta,
        display_name: display,
        file_path: filePath,
      },
    });
    await update(record.meta.id, {
      status: "sent",
      filePath,
      error: undefined,
    });
    await chrome.storage.local.remove("lastError");
    await chrome.action.setBadgeText({ text: "✓" });
    await chrome.action.setBadgeBackgroundColor({ color: "#2f725a" });
  } catch (error) {
    await update(record.meta.id, { status: "failed", error: String(error) });
    await chrome.action.setBadgeText({ text: "!" });
    await chrome.action.setBadgeBackgroundColor({ color: "#a95844" });
  }
}
async function dataUrl(
  raw: string,
  tabId?: number,
  frameId = 0,
): Promise<string> {
  if (!raw.startsWith("blob:")) return raw;
  if (tabId === undefined)
    throw Error("埋め込み画像は表示中のページから選択してください。");
  const result = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    world: "MAIN",
    func: async (url: string) => {
      try {
        const response = await fetch(url);
        if (!response.ok || !response.body)
          throw Error("画像を取得できません。");
        const reader = response.body.getReader();
        const parts: Uint8Array<ArrayBuffer>[] = [];
        let size = 0;
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > 20 * 1024 * 1024)
              throw Error("埋め込み画像は20MiBまでです。");
            parts.push(chunk.value);
          }
        } finally {
          await reader.cancel();
        }
        const blob = new Blob(parts, {
          type: response.headers.get("Content-Type") || "image/png",
        });
        if (!blob.type.startsWith("image/"))
          throw Error("画像ではありません。");
        const encoded = await new Promise<string>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(String(r.result));
          r.onerror = reject;
          r.readAsDataURL(blob);
        });
        return { url: encoded };
      } catch (error) {
        return { error: String(error) };
      }
    },
    args: [raw],
  });
  const value = result[0]?.result;
  if (!value?.url) throw Error(value?.error || "画像を取得できません。");
  return value.url;
}
async function capture(
  raw: string,
  pageUrl: string | undefined,
  pageTitle: string,
  kind: "image" | "screenshot",
  tabId?: number,
  frameId = 0,
): Promise<string> {
  const entries = await records();
  if (entries.filter((r) => r.status !== "sent").length >= 64)
    throw Error("処理中の画像が多いため、完了後に再試行してください。");
  const requested = imageUrl(raw);
  const download = imageUrl(await dataUrl(requested, tabId, frameId));
  const id = crypto.randomUUID();
  const suggested =
    kind === "screenshot"
      ? `screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.png`
      : filename(webUrl(raw) || "image", download.match(/^data:([^;,]+)/)?.[1]);
  const meta: Pending["meta"] = {
    id,
    display_name: suggested,
    image_url: webUrl(raw),
    page_url: webUrl(pageUrl),
    page_title: Array.from(pageTitle).slice(0, 2048).join(""),
    kind,
  };
  const record: Pending = {
    meta,
    hash: await urlHash(download),
    suggested,
    status: "downloading",
    created: Date.now(),
  };
  await chrome.storage.local.set({ [PREFIX + id]: record });
  try {
    const setting = await chrome.storage.local.get("saveAs");
    const downloadId = await chrome.downloads.download({
      url: download,
      filename: `EagleClone/${id}-${suggested}`,
      conflictAction: "uniquify",
      saveAs: setting.saveAs === true,
    });
    await update(id, { downloadId });
    const item = (await chrome.downloads.search({ id: downloadId }))[0];
    if (item?.state === "complete") await send({ ...record, downloadId }, item);
    const old = entries.filter((r) => r.status === "sent").slice(100);
    if (old.length)
      await chrome.storage.local.remove(old.map((r) => PREFIX + r.meta.id));
    return id;
  } catch (error) {
    await update(id, { status: "failed", error: String(error) });
    throw error;
  }
}
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  if (item.byExtensionId !== chrome.runtime.id) {
    suggest();
    return;
  }
  void (async () => {
    try {
      const hash = await urlHash(item.url);
      const found = (await records()).find(
        (r) =>
          r.downloadId === item.id ||
          item.filename.includes(r.meta.id) ||
          (r.hash === hash && r.status === "downloading"),
      );
      if (!found) {
        suggest();
        return;
      }
      const name = filename(found.suggested, item.mime);
      await update(found.meta.id, { downloadId: item.id, suggested: name });
      suggest({
        filename: `EagleClone/${found.meta.id}-${name}`,
        conflictAction: "uniquify",
      });
    } catch {
      suggest();
    }
  })();
  return true;
});
chrome.downloads.onChanged.addListener((change) => {
  if (!change.state) return;
  void (async () => {
    const found = (await records()).find((r) => r.downloadId === change.id);
    if (!found) return;
    if (change.state?.current === "complete") await send(found);
    else if (change.state?.current === "interrupted")
      await update(found.meta.id, {
        status: "failed",
        error:
          "ダウンロードが中断されました。画像を選び直すか、ブラウザーで再開してください。",
      });
  })();
});
function menu() {
  chrome.contextMenus.removeAll(() =>
    chrome.contextMenus.create({
      id: "eagleclone-image",
      title: "画像をEagleCloneへ送る",
      contexts: ["image"],
    }),
  );
}
chrome.runtime.onInstalled.addListener(menu);
chrome.runtime.onStartup.addListener(() => {
  menu();
  void reconcile();
});
async function reconcile() {
  for (const r of await records()) {
    if (r.status !== "downloading" && r.status !== "sending") continue;
    // A service worker can stop between downloads.download() starting the
    // download and its callback persisting the ID. The unique filename lets us
    // recover that association without storing data-URL image payloads.
    if (r.downloadId === undefined && !r.filePath) {
      const found = (
        await chrome.downloads.search({ filenameRegex: r.meta.id })
      ).find(
        (item) =>
          item.byExtensionId === chrome.runtime.id &&
          item.filename.includes(r.meta.id),
      );
      if (found) {
        r.downloadId = found.id;
        await update(r.meta.id, { downloadId: found.id });
        await send(r, found);
        continue;
      }
    }
    await send(r);
  }
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "eagleclone-image" && info.srcUrl)
    void capture(
      info.srcUrl,
      info.pageUrl,
      tab?.title || "",
      "image",
      tab?.id,
      info.frameId,
    ).catch(async (error) => {
      await chrome.storage.local.set({ lastError: String(error) });
      await chrome.action.setBadgeText({ text: "!" });
    });
});
chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    !sender.url?.startsWith(chrome.runtime.getURL(""))
  )
    return;
  void (async () => {
    if (!message || typeof message !== "object" || !("type" in message))
      throw Error("要求が不正です。");
    const command = message as Record<string, unknown>;
    if (command.type === "status") {
      await native({ command: "status" });
      return { ok: true };
    }
    if (command.type === "retry" && typeof command.id === "string") {
      const r = (await records()).find((r) => r.meta.id === command.id);
      if (!r) throw Error("記録がありません。");
      await send(r);
      return { ok: true };
    }
    if (command.type === "retry-all") {
      for (const record of await records())
        if (record.status === "failed" && record.filePath) await send(record);
      return { ok: true };
    }
    if (command.type === "discard" && typeof command.id === "string") {
      await chrome.storage.local.remove(PREFIX + command.id);
      return { ok: true };
    }
    if (command.type === "capture-url" && typeof command.url === "string") {
      const id = await capture(
        command.url,
        typeof command.pageUrl === "string" ? command.pageUrl : undefined,
        typeof command.title === "string" ? command.title : "",
        "image",
        typeof command.tabId === "number" ? command.tabId : undefined,
      );
      return { id };
    }
    if (command.type === "screenshot" && typeof command.windowId === "number") {
      const image = await chrome.tabs.captureVisibleTab(command.windowId, {
        format: "png",
      });
      const id = await capture(
        image,
        typeof command.pageUrl === "string" ? command.pageUrl : undefined,
        typeof command.title === "string" ? command.title : "",
        "screenshot",
      );
      return { id };
    }
    throw Error("対応していない要求です。");
  })().then(
    (value) => respond({ value }),
    (error) => respond({ error: String(error) }),
  );
  return true;
});
void reconcile();
