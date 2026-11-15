import { h, targetPicker } from "./shared/picker";
import { loadSettings, saveSettings } from "./shared/store";
import type { CollectorCatalog, Command } from "./shared/types";
const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const ALL = { origins: ["<all_urls>"] };

async function request<T = unknown>(body: Command): Promise<T> {
  const result = (await chrome.runtime.sendMessage(body)) as
    { value: T } | { error: string } | undefined;
  if (!result) throw Error("拡張機能から応答がありません。");
  if ("error" in result) throw Error(result.error.replace(/^Error: /, ""));
  return result.value;
}

async function access() {
  const settings = await loadSettings();
  const allowed = await chrome.permissions.contains(ALL);
  $("access").textContent =
    settings.dock || settings.altClick
      ? allowed
        ? "有効です。開いているタブは再読み込みすると使えます。"
        : "サイトへのアクセスが許可されていないため使えません。"
      : "";
}

/** Turning a page feature on asks for site access first (needs a click). */
function pageOption(id: string, key: "dock" | "altClick") {
  const box = $<HTMLInputElement>(id);
  box.onchange = async () => {
    // Asked straight away: the browser only shows the prompt during the click.
    if (box.checked) {
      const granted = await chrome.permissions.request(ALL).catch(() => false);
      if (!granted) {
        box.checked = false;
        $("access").textContent =
          "サイトへのアクセスが許可されなかったため、有効にしませんでした。";
        return;
      }
    }
    const settings = await saveSettings({ [key]: box.checked });
    if (!settings.dock && !settings.altClick)
      await chrome.permissions.remove(ALL).catch(() => false);
    await request({ type: "page-access", enable: box.checked }).catch(() => {});
    await access();
  };
}

void (async () => {
  const settings = await loadSettings();
  let catalog: CollectorCatalog = { folders: [], tags: [] };
  try {
    catalog = await request<CollectorCatalog>({
      type: "catalog",
      refresh: true,
    });
  } catch (error) {
    $("connection").textContent =
      "EagleClone からフォルダの一覧を読めません。アプリの「ブラウザー収集」で連携を設定してください。";
    catalog = await request<CollectorCatalog>({ type: "catalog" }).catch(
      () => catalog,
    );
    void error;
  }
  $("target").append(
    targetPicker({
      catalog,
      value: settings.target,
      recent: settings.recent,
      onChange: (target) => void saveSettings({ target }),
    }).root,
  );
  const ask = $<HTMLInputElement>("ask");
  ask.checked = settings.ask;
  ask.onchange = () => void saveSettings({ ask: ask.checked });
  $<HTMLInputElement>("dock").checked = settings.dock;
  $<HTMLInputElement>("alt-click").checked = settings.altClick;
  pageOption("dock", "dock");
  pageOption("alt-click", "altClick");
  for (const [id, key] of [
    ["min-width", "minWidth"],
    ["min-height", "minHeight"],
  ] as const) {
    const input = $<HTMLInputElement>(id);
    input.value = String(settings[key]);
    input.onchange = () =>
      void saveSettings({ [key]: Math.max(0, Number(input.value) || 0) });
  }
  const names: Record<string, string> = {
    "screenshot-area": "範囲を選んでスクリーンショット",
    "batch-save": "このページの画像を一括保存",
    "screenshot-visible": "表示範囲のスクリーンショット",
  };
  for (const command of await chrome.commands.getAll()) {
    if (!names[command.name ?? ""]) continue;
    $("keys").append(
      h(
        "li",
        {},
        names[command.name!],
        "：",
        command.shortcut
          ? h("kbd", { textContent: command.shortcut })
          : "未設定",
      ),
    );
  }
  $("shortcuts").onclick = () =>
    void chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
  await access();
})();
