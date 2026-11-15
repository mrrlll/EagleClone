import { h, targetPicker } from "./shared/picker";
import { describe, loadSettings, saveSettings } from "./shared/store";
import type { CollectorCatalog, Command, ScreenshotMode } from "./shared/types";
const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
type History = {
  created: number;
  meta: {
    id: string;
    display_name: string;
    page_title: string;
    folders?: string[];
    tags?: string[];
  };
  status: string;
  error?: string;
  filePath?: string;
};
let active: chrome.tabs.Tab | undefined;
let catalog: CollectorCatalog = { folders: [], tags: [] };
const message = $<HTMLParagraphElement>("message");
async function request<T = unknown>(body: Command): Promise<T> {
  const result = (await chrome.runtime.sendMessage(body)) as
    { value: T } | { error: string } | undefined;
  if (!result || typeof result !== "object")
    throw Error("拡張機能から応答がありません。");
  if ("error" in result) throw Error(result.error.replace(/^Error: /, ""));
  return result.value;
}
async function withBusy(button: HTMLButtonElement, work: () => Promise<void>) {
  button.disabled = true;
  message.textContent = "";
  try {
    await work();
  } catch (error) {
    message.textContent = String(error).replace(/^Error: /, "");
  } finally {
    button.disabled = false;
    await history();
  }
}
async function history() {
  const data = await chrome.storage.local.get(null);
  const entries = Object.entries(data)
    .filter(([k]) => k.startsWith("capture:"))
    .map(([, v]) => v as History)
    .sort((a, b) => b.created - a.created)
    .slice(0, 12);
  const root = $("history");
  root.replaceChildren();
  const names: Record<string, string> = {
    downloading: "ダウンロード中",
    sending: "アプリへ送信中",
    sent: "送信済み",
    failed: "未送信",
  };
  for (const entry of entries) {
    const place = describe(
      { folders: entry.meta.folders ?? [], tags: entry.meta.tags ?? [] },
      catalog.folders,
    );
    const state = h("small", {
      className: entry.status === "failed" ? "failed" : "",
      textContent:
        entry.error || `${names[entry.status] || entry.status} · ${place}`,
    });
    const item = h(
      "div",
      { className: "history-item" },
      h("strong", {
        textContent: entry.meta.display_name,
        title: entry.meta.page_title,
      }),
      state,
    );
    const actions = h("div");
    if (entry.status === "failed" && entry.filePath) {
      const button = h("button", {
        type: "button",
        className: "small",
        textContent: "もう一度送る",
      });
      button.onclick = () =>
        void withBusy(button, () =>
          request({ type: "retry", id: entry.meta.id }).then(() => {}),
        );
      actions.append(button);
    }
    if (entry.status === "failed") {
      const discard = h("button", {
        type: "button",
        className: "small",
        textContent: "記録を消す（ファイルは残す）",
      });
      discard.onclick = () =>
        void withBusy(discard, () =>
          request({ type: "discard", id: entry.meta.id }).then(() => {}),
        );
      actions.append(discard);
    }
    if (actions.childElementCount) item.append(actions);
    root.append(item);
  }
  if (!entries.length) root.textContent = "収集履歴はまだありません。";
  if (typeof data.lastError === "string" && !message.textContent)
    message.textContent = data.lastError.replace(/^Error: /, "");
}
async function begin(mode: ScreenshotMode | "batch") {
  if (active?.id === undefined) throw Error("表示中のページがありません。");
  await request({ type: "start", mode, tabId: active.id });
  // The page takes over (selection, panels); the popup would cover it.
  if (mode !== "visible") window.close();
  else message.textContent = "表示範囲を保存しています…";
}
$<HTMLButtonElement>("batch").onclick = () =>
  void withBusy($<HTMLButtonElement>("batch"), () => begin("batch"));
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "[data-shot]",
))
  button.onclick = () =>
    void withBusy(button, () => begin(button.dataset.shot as ScreenshotMode));
$<HTMLFormElement>("url-form").onsubmit = (event) => {
  event.preventDefault();
  const button = $<HTMLFormElement>("url-form").querySelector("button")!;
  void withBusy(button, async () => {
    await request({
      type: "save",
      items: [{ url: $<HTMLInputElement>("image-url").value }],
      pageUrl: active?.url,
      pageTitle: active?.title,
      tabId: active?.id,
    });
    $<HTMLInputElement>("image-url").value = "";
    message.textContent = "保存を開始しました。";
  });
};
$<HTMLButtonElement>("retry-all").onclick = () =>
  void withBusy($<HTMLButtonElement>("retry-all"), () =>
    request({ type: "retry-all" }).then(() => {}),
  );
$<HTMLButtonElement>("options").onclick = () =>
  void chrome.runtime.openOptionsPage();
$<HTMLInputElement>("ask").onchange = (event) =>
  void saveSettings({ ask: (event.target as HTMLInputElement).checked });

async function showTarget() {
  const settings = await loadSettings();
  $<HTMLInputElement>("ask").checked = settings.ask;
  const picker = targetPicker({
    catalog,
    value: settings.target,
    recent: settings.recent,
    onChange: (target) => void saveSettings({ target }),
  });
  $("target").replaceChildren(picker.root);
}
void (async () => {
  active = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  try {
    await request({ type: "status" });
    $("connection").textContent = "EagleClone へ保存できます";
    $("connection").className = "ok";
  } catch (error) {
    const reason = String(error).replace(/^Error: /, "");
    $("connection").textContent = /not found|見つかり/i.test(reason)
      ? "連携が未設定です。EagleClone の「ブラウザー収集」で設定してください"
      : `EagleClone と連携できません：${reason}`;
    $("connection").className = "bad";
  }
  try {
    catalog = await request<CollectorCatalog>({
      type: "catalog",
      refresh: true,
    });
  } catch {
    catalog = await request<CollectorCatalog>({ type: "catalog" }).catch(
      () => catalog,
    );
  }
  await showTarget();
  await history();
})();
chrome.storage.onChanged.addListener((change) => {
  if (
    Object.keys(change).some(
      (k) => k.startsWith("capture:") || k === "lastError",
    )
  )
    void history();
});
