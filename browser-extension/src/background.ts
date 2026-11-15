import type { CollectorRequest } from "../../src/generated/CollectorRequest";
import type { CollectorMessage } from "../../src/generated/CollectorMessage";
import type { CollectorReply } from "../../src/generated/CollectorReply";
import { filename, imageUrl, urlHash, webUrl } from "./utils";
import {
  cleanTarget,
  folderPath,
  loadSettings,
  remember,
  saveSettings,
} from "./shared/store";
import { fit, piece, stops } from "./shared/shots";
import type {
  CollectorCatalog,
  Command,
  PageCommand,
  PageMetrics,
  Region,
  ScreenshotMode,
  Target,
} from "./shared/types";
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
async function native(message: CollectorMessage): Promise<CollectorReply> {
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
  return reply as CollectorReply;
}

/** Folders and tags from the app, kept for a minute (and when it is closed). */
async function catalog(refresh = false): Promise<CollectorCatalog> {
  const { catalog: cached } = (await chrome.storage.local.get("catalog")) as {
    catalog?: { at: number; data: CollectorCatalog };
  };
  if (cached && !refresh && Date.now() - cached.at < 60_000) return cached.data;
  try {
    const reply = await native({ command: "catalog" });
    const data = reply.catalog ?? { folders: [], tags: [] };
    await chrome.storage.local.set({ catalog: { at: Date.now(), data } });
    return data;
  } catch (error) {
    if (cached) return cached.data;
    if (refresh) throw error;
    return { folders: [], tags: [] };
  }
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
        folders: record.meta.folders ?? [],
        tags: record.meta.tags ?? [],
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
  target: Target,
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
  const clean = cleanTarget(target);
  const meta: Pending["meta"] = {
    id,
    display_name: suggested,
    image_url: webUrl(raw),
    page_url: webUrl(pageUrl),
    page_title: Array.from(pageTitle).slice(0, 2048).join(""),
    kind,
    folders: clean.folders,
    tags: clean.tags,
  };
  const record: Pending = {
    meta,
    hash: await urlHash(download),
    suggested,
    status: "downloading",
    created: Date.now(),
  };
  await chrome.storage.local.set({ [PREFIX + id]: record });
  if (clean.folders.length) {
    const settings = await loadSettings();
    await saveSettings({ recent: remember(settings.recent, clean.folders) });
  }
  try {
    // Saved under Downloads\EagleClone first; the app then moves the file to
    // its own folder, so the browser never asks where to save.
    const downloadId = await chrome.downloads.download({
      url: download,
      filename: `EagleClone/${id}-${suggested}`,
      conflictAction: "uniquify",
      saveAs: false,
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

// --- Pages ---------------------------------------------------------------

/** Makes sure the page script runs in the tab (or frame), then sends to it. */
async function toPage<T = unknown>(
  tabId: number,
  command: PageCommand | { type: "ping" } | { type: "best"; url: string },
  frameId = 0,
): Promise<T> {
  const ask = () =>
    chrome.tabs.sendMessage(tabId, command, { frameId }) as Promise<T>;
  try {
    const pong = await chrome.tabs.sendMessage(
      tabId,
      { type: "ping" },
      { frameId },
    );
    if (pong !== "pong") throw Error();
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        files: ["content.js"],
      });
    } catch {
      throw Error(
        "このページでは使えません（ブラウザーの設定画面やストアのページなど）。",
      );
    }
  }
  return ask();
}
async function notice(tabId: number | undefined, text: string, error = false) {
  if (tabId === undefined) return;
  try {
    await toPage(tabId, { type: "notice", text, error });
  } catch {}
}
async function failed(error: unknown, tabId?: number) {
  await chrome.storage.local.set({ lastError: String(error) });
  await chrome.action.setBadgeText({ text: "!" });
  await chrome.action.setBadgeBackgroundColor({ color: "#a95844" });
  await notice(tabId, String(error).replace(/^Error: /, ""), true);
}

/** Saves images found on a page into `target` and reports on the page. */
async function saveItems(
  items: { url: string; title?: string }[],
  target: Target,
  page: { url?: string; title?: string; tabId?: number; frameId?: number },
) {
  let saved = 0;
  const errors: string[] = [];
  for (const item of items.slice(0, 500)) {
    try {
      await capture(
        item.url,
        page.url,
        page.title || item.title || "",
        "image",
        target,
        page.tabId,
        page.frameId,
      );
      saved++;
    } catch (error) {
      errors.push(String(error));
    }
  }
  const data = await catalog();
  const place = target.folders.length
    ? target.folders.map((id) => folderPath(id, data.folders)).join("、")
    : "インポート";
  if (saved)
    await notice(
      page.tabId,
      `${saved}件を「${place}」へ保存しました${errors.length ? `（${errors.length}件は失敗）` : ""}`,
    );
  else if (errors.length) await failed(errors[0], page.tabId);
  return { saved, errors };
}

/** One image from the page: asks for the folder first when set to. */
async function saveImage(
  tab: chrome.tabs.Tab,
  raw: string,
  frameId: number,
  choose: boolean,
  target?: Target,
) {
  if (tab.id === undefined) return;
  // The page knows the element, so it can find a larger version.
  let url = raw;
  try {
    url =
      (await toPage<string | null>(
        tab.id,
        { type: "best", url: raw },
        frameId,
      )) || raw;
  } catch {}
  const settings = await loadSettings();
  if (!target && (choose || settings.ask)) {
    await toPage(
      tab.id,
      {
        type: "choose",
        items: [{ url }],
        settings,
        catalog: await catalog(),
      },
      frameId,
    );
    return;
  }
  await saveItems([{ url }], target ?? settings.target, {
    url: tab.url,
    title: tab.title,
    tabId: tab.id,
    frameId,
  });
}

/** Starts batch save or a screenshot on the page. */
async function start(tabId: number, mode: ScreenshotMode | "batch") {
  const settings = await loadSettings();
  const data = await catalog();
  if (mode === "batch") {
    await toPage(tabId, { type: "batch", settings, catalog: data });
    return;
  }
  if (mode === "visible" && !settings.ask) {
    const tab = await chrome.tabs.get(tabId);
    await shoot(tab, null, settings.target);
    return;
  }
  await toPage(tabId, {
    type: "screenshot",
    mode,
    ask: settings.ask,
    settings,
    catalog: data,
  });
}

let lastShot = 0;
/** captureVisibleTab allows two calls a second. */
async function visible(windowId: number) {
  const wait = lastShot + 550 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastShot = Date.now();
  const url = await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  return createImageBitmap(await (await fetch(url)).blob());
}
function base64(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/**
 * Captures `region` (document CSS pixels; null for what is visible) and
 * saves it. Taller regions are captured a viewport at a time and stitched.
 */
async function screenshotOf(tab: chrome.tabs.Tab, region: Region | null) {
  if (tab.id === undefined || tab.windowId === undefined)
    throw Error("表示中のページがありません。");
  const tabId = tab.id;
  let metrics: PageMetrics;
  try {
    metrics = await toPage<PageMetrics>(tabId, { type: "metrics" });
  } catch {
    // Pages without scripts (PDF viewer, etc.): only the visible part.
    const bitmap = await visible(tab.windowId);
    metrics = {
      width: bitmap.width,
      height: bitmap.height,
      viewportWidth: bitmap.width,
      viewportHeight: bitmap.height,
      scrollX: 0,
      scrollY: 0,
    };
    region = null;
  }
  const wanted = region ?? {
    x: metrics.scrollX,
    y: metrics.scrollY,
    width: metrics.viewportWidth,
    height: metrics.viewportHeight,
  };
  // Our own toasts and panels stay out of the picture.
  const quiet = (hide: boolean) =>
    toPage(tabId, { type: "quiet", hide }).catch(() => {});
  await quiet(true);
  try {
    return await stitch();
  } finally {
    await quiet(false);
  }
  async function stitch() {
    const inView =
      wanted.y >= metrics.scrollY &&
      wanted.y + wanted.height <= metrics.scrollY + metrics.viewportHeight + 1;
    await new Promise((r) => setTimeout(r, 60));
    const first = await visible(tab.windowId);
    const scale = first.width / (metrics.windowWidth ?? metrics.viewportWidth);
    const { region: area, clipped } = fit(wanted, metrics, scale);
    if (area.width < 1 || area.height < 1)
      throw Error("撮影する範囲がありません。");
    const canvas = new OffscreenCanvas(
      Math.round(area.width * scale),
      Math.round(area.height * scale),
    );
    const context = canvas.getContext("2d")!;
    const viewport = {
      width: metrics.viewportWidth,
      height: metrics.viewportHeight,
    };
    if (inView) {
      const part = piece(
        area,
        { x: metrics.scrollX, y: metrics.scrollY },
        viewport,
        scale,
      );
      if (part)
        context.drawImage(
          first,
          part.sx,
          part.sy,
          part.sw,
          part.sh,
          part.dx,
          part.dy,
          part.sw,
          part.sh,
        );
    } else {
      const original = { x: metrics.scrollX, y: metrics.scrollY };
      try {
        for (const [index, y] of stops(area, metrics).entries()) {
          const at = await toPage<{ x: number; y: number }>(tabId, {
            type: "scroll",
            y,
          });
          // Headers that stay on screen would repeat in every slice.
          if (index === 1)
            await toPage(tabId, { type: "hide-fixed", hide: true });
          await new Promise((r) => setTimeout(r, 120));
          const bitmap = await visible(tab.windowId);
          const part = piece(area, at, viewport, scale);
          if (part)
            context.drawImage(
              bitmap,
              part.sx,
              part.sy,
              part.sw,
              part.sh,
              part.dx,
              part.dy,
              part.sw,
              part.sh,
            );
          bitmap.close();
        }
      } finally {
        await toPage(tabId, { type: "hide-fixed", hide: false }).catch(
          () => {},
        );
        await toPage(tabId, { type: "scroll", y: original.y }).catch(() => {});
      }
    }
    first.close();
    return { canvas, clipped };
  }
}
/** Takes the region (null: what is shown) and saves it as a screenshot. */
async function shoot(
  tab: chrome.tabs.Tab,
  region: Region | null,
  target: Target,
) {
  const { canvas, clipped } = await screenshotOf(tab, region);
  const tabId = tab.id!;
  const blob = await canvas.convertToBlob({ type: "image/png" });
  const url =
    "data:image/png;base64," + base64(new Uint8Array(await blob.arrayBuffer()));
  await capture(url, tab.url, tab.title || "", "screenshot", target);
  const data = await catalog();
  const place = target.folders.length
    ? target.folders.map((id) => folderPath(id, data.folders)).join("、")
    : "インポート";
  await notice(
    tabId,
    `スクリーンショットを「${place}」へ保存しました${clipped ? "（大きすぎる部分は切り詰めました）" : ""}`,
  );
}

// --- Menus, shortcuts and page access ------------------------------------

const IMAGE_LINKS = [
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "bmp",
  "svg",
  "avif",
  "tif",
  "tiff",
].flatMap((ext) => [
  `*://*/*.${ext}`,
  `*://*/*.${ext}?*`,
  `*://*/*.${ext.toUpperCase()}`,
]);
let menuBuild = Promise.resolve();
function menus() {
  menuBuild = menuBuild.then(async () => {
    const settings = await loadSettings();
    const { catalog: cached } = (await chrome.storage.local.get("catalog")) as {
      catalog?: { data: CollectorCatalog };
    };
    const folders = cached?.data.folders ?? [];
    const recent = settings.recent
      .filter((id) => folders.some((f) => f.id === id))
      .slice(0, 5);
    await chrome.contextMenus.removeAll();
    const add = (item: chrome.contextMenus.CreateProperties) =>
      new Promise<void>((resolve) =>
        chrome.contextMenus.create(item, () => {
          void chrome.runtime.lastError;
          resolve();
        }),
      );
    await add({
      id: "save-image",
      title: "EagleClone に保存",
      contexts: ["image"],
    });
    await add({
      id: "save-image-choose",
      title: "フォルダを選んで保存…",
      contexts: ["image"],
    });
    if (recent.length) {
      await add({
        id: "save-recent",
        title: "最近のフォルダへ保存",
        contexts: ["image"],
      });
      for (const id of recent)
        await add({
          id: "recent:" + id,
          parentId: "save-recent",
          title: folderPath(id, folders),
          contexts: ["image"],
        });
    }
    await add({
      id: "save-link",
      title: "リンク先の画像を保存",
      contexts: ["link"],
      targetUrlPatterns: IMAGE_LINKS,
    });
    await add({
      id: "batch",
      title: "このページの画像を一括保存…",
      contexts: ["page"],
    });
    await add({
      id: "shot-visible",
      title: "スクリーンショット：表示範囲",
      contexts: ["page"],
    });
    await add({
      id: "shot-area",
      title: "スクリーンショット：範囲を選ぶ",
      contexts: ["page"],
    });
    await add({
      id: "shot-element",
      title: "スクリーンショット：要素を選ぶ",
      contexts: ["page"],
    });
    await add({
      id: "shot-full",
      title: "スクリーンショット：ページ全体",
      contexts: ["page"],
    });
  });
  return menuBuild;
}

/** The always-on page script (drag dock, Alt + right-click), when allowed. */
async function pageAccess() {
  const settings = await loadSettings();
  const allowed = await chrome.permissions.contains({
    origins: ["<all_urls>"],
  });
  const wanted = allowed && (settings.dock || settings.altClick);
  const registered = await chrome.scripting.getRegisteredContentScripts({
    ids: ["eagleclone-page"],
  });
  if (wanted && !registered.length)
    await chrome.scripting.registerContentScripts([
      {
        id: "eagleclone-page",
        js: ["content.js"],
        matches: ["<all_urls>"],
        allFrames: true,
        runAt: "document_start",
        persistAcrossSessions: true,
      },
    ]);
  else if (!wanted && registered.length)
    await chrome.scripting.unregisterContentScripts({
      ids: ["eagleclone-page"],
    });
}

chrome.runtime.onInstalled.addListener(() => {
  void menus();
  void pageAccess();
});
chrome.runtime.onStartup.addListener(() => {
  void menus();
  void pageAccess();
  void reconcile();
});
chrome.permissions?.onAdded?.addListener(() => void pageAccess());
chrome.permissions?.onRemoved?.addListener(() => void pageAccess());
chrome.storage.onChanged.addListener((change, area) => {
  if (area !== "local") return;
  if (change.settings) void pageAccess();
  if (change.catalog || change.settings) void menus();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const id = String(info.menuItemId);
  const frameId = info.frameId ?? 0;
  void (async () => {
    if ((id === "save-image" || id === "save-image-choose") && info.srcUrl)
      await saveImage(tab, info.srcUrl, frameId, id === "save-image-choose");
    else if (id.startsWith("recent:") && info.srcUrl)
      await saveImage(tab, info.srcUrl, frameId, false, {
        folders: [id.slice(7)],
        tags: [],
      });
    else if (id === "save-link" && info.linkUrl)
      await saveImage(tab, info.linkUrl, frameId, false);
    else if (id === "batch") await start(tab.id!, "batch");
    else if (id.startsWith("shot-"))
      await start(tab.id!, id.slice(5) as ScreenshotMode);
  })().catch((error) => failed(error, tab.id));
});
chrome.commands?.onCommand?.addListener((command, tab) => {
  if (!tab?.id) return;
  const modes: Record<string, ScreenshotMode | "batch"> = {
    "screenshot-area": "area",
    "screenshot-visible": "visible",
    "batch-save": "batch",
  };
  if (modes[command])
    void start(tab.id, modes[command]).catch((error) => failed(error, tab.id));
});

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  // Extension pages may ask for anything; pages only for what their panels do.
  // Judge by the sender's URL: the options page (and a popup opened as a
  // page) run in a tab too.
  const fromExtension = !!sender.url?.startsWith(chrome.runtime.getURL(""));
  if (!message || typeof message !== "object" || !("type" in message)) return;
  const command = message as Command;
  const pageCommands = ["catalog", "save", "shoot"];
  const fromPage = !fromExtension && !!sender.tab;
  if (!fromExtension && !(fromPage && pageCommands.includes(command.type)))
    return;
  void (async () => {
    switch (command.type) {
      case "status":
        await native({ command: "status" });
        return { ok: true };
      case "catalog":
        return catalog(command.refresh === true);
      case "retry": {
        const r = (await records()).find((r) => r.meta.id === command.id);
        if (!r) throw Error("記録がありません。");
        await send(r);
        return { ok: true };
      }
      case "retry-all":
        for (const record of await records())
          if (record.status === "failed" && record.filePath) await send(record);
        return { ok: true };
      case "discard":
        await chrome.storage.local.remove(PREFIX + command.id);
        return { ok: true };
      case "save": {
        const settings = await loadSettings();
        const target = command.target
          ? cleanTarget(command.target)
          : settings.target;
        if (fromPage && sender.tab)
          return saveItems(command.items, target, {
            url: sender.tab.url,
            title: sender.tab.title,
            tabId: sender.tab.id,
            frameId: sender.frameId,
          });
        return saveItems(command.items, target, {
          url: command.pageUrl,
          title: command.pageTitle,
          tabId: command.tabId,
        });
      }
      case "start":
        await start(command.tabId, command.mode);
        return { ok: true };
      case "shoot": {
        if (!fromPage || !sender.tab)
          throw Error("ページから撮影してください。");
        const settings = await loadSettings();
        await shoot(
          sender.tab,
          command.region,
          command.target ? cleanTarget(command.target) : settings.target,
        );
        return { ok: true };
      }
      case "page-access":
        await pageAccess();
        return { ok: true };
    }
    throw Error("対応していない要求です。");
  })().then(
    (value) => respond({ value }),
    async (error) => {
      if (fromPage) await failed(error, sender.tab?.id);
      respond({ error: String(error) });
    },
  );
  return true;
});
void reconcile();
