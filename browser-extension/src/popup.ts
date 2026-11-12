import { webUrl } from "./utils";
const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
type ImageEntry = { url: string; title: string; width: number; height: number };
type History = {
  created: number;
  meta: { id: string; display_name: string; page_title: string };
  status: string;
  error?: string;
  filePath?: string;
};
let images: ImageEntry[] = [];
let active: chrome.tabs.Tab | undefined;
const message = $<HTMLParagraphElement>("message");
async function request(body: Record<string, unknown>): Promise<void> {
  const result: unknown = await chrome.runtime.sendMessage(body);
  if (!result || typeof result !== "object")
    throw Error("拡張機能から応答がありません。");
  if ("error" in result) throw Error(String(result.error));
}
async function withBusy(button: HTMLButtonElement, work: () => Promise<void>) {
  button.disabled = true;
  message.textContent = "";
  try {
    await work();
  } catch (error) {
    message.textContent = String(error);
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
    sent: "送信済み・起動後に参照登録",
    failed: "未送信",
  };
  for (const entry of entries) {
    const item = document.createElement("div");
    item.className = "history-item";
    const title = document.createElement("strong");
    title.textContent = entry.meta.display_name;
    item.append(title);
    const state = document.createElement("small");
    state.className = entry.status === "failed" ? "failed" : "";
    state.textContent = entry.error || names[entry.status] || entry.status;
    item.append(state);
    if (entry.status === "failed" && entry.filePath) {
      const button = document.createElement("button");
      button.textContent = "保存済みファイルをもう一度送る";
      button.onclick = () =>
        void withBusy(button, () =>
          request({ type: "retry", id: entry.meta.id }),
        );
      item.append(button);
    }
    if (entry.status === "failed") {
      const discard = document.createElement("button");
      discard.textContent = "記録を消す（保存ファイルは保持）";
      discard.onclick = () =>
        void withBusy(discard, () =>
          request({ type: "discard", id: entry.meta.id }),
        );
      item.append(discard);
    }
    root.append(item);
  }
  if (!entries.length) root.textContent = "収集履歴はまだありません。";
  if (typeof data.lastError === "string" && !message.textContent)
    message.textContent = data.lastError;
}
$<HTMLFormElement>("url-form").onsubmit = (event) => {
  event.preventDefault();
  const button = $<HTMLButtonElement>("url-form").querySelector("button")!;
  void withBusy(button, async () => {
    await request({
      type: "capture-url",
      url: $<HTMLInputElement>("image-url").value,
      pageUrl: active?.url,
      title: active?.title,
      tabId: active?.id,
    });
    message.textContent = "保存を開始しました。";
  });
};
$<HTMLButtonElement>("screenshot").onclick = () =>
  void withBusy($<HTMLButtonElement>("screenshot"), async () => {
    if (active?.windowId === undefined)
      throw Error("表示中のページがありません。");
    await request({
      type: "screenshot",
      windowId: active.windowId,
      pageUrl: active.url,
      title: active.title,
    });
    message.textContent = "ページの保存を開始しました。";
  });
$<HTMLButtonElement>("page-images").onclick = () =>
  void withBusy($<HTMLButtonElement>("page-images"), async () => {
    if (active?.id === undefined) throw Error("表示中のページがありません。");
    const result = await chrome.scripting.executeScript({
      target: { tabId: active.id },
      func: () => {
        const seen = new Set<string>();
        const found = [];
        for (const image of document.images) {
          const url =
            image.currentSrc ||
            (image.getAttribute("src")?.trim() ? image.src : "");
          if (
            !url ||
            seen.has(url) ||
            !/^(https?:|data:image\/|blob:)/i.test(url)
          )
            continue;
          seen.add(url);
          found.push({
            url,
            title: image.alt || url.slice(0, 180),
            width: image.naturalWidth,
            height: image.naturalHeight,
          });
          if (found.length >= 500) break;
        }
        return found;
      },
    });
    images = result[0]?.result || [];
    $("picker").hidden = false;
    $("images").replaceChildren();
    for (const [index, image] of images.entries()) {
      const label = document.createElement("label");
      label.className = "image-choice";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = String(index);
      label.append(
        check,
        document.createTextNode(
          `${image.width}×${image.height} ${image.title.slice(0, 120)}`,
        ),
      );
      $("images").append(label);
    }
    if (!images.length)
      message.textContent = "このページに取得できる画像がありません。";
  });
$<HTMLButtonElement>("select-all").onclick = () => {
  for (const check of document.querySelectorAll<HTMLInputElement>(
    "#images input",
  ))
    check.checked = true;
};
$<HTMLButtonElement>("collect-selected").onclick = () =>
  void withBusy($<HTMLButtonElement>("collect-selected"), async () => {
    const checked = [
      ...document.querySelectorAll<HTMLInputElement>("#images input:checked"),
    ];
    const chosen = checked
      .map((input) => images[Number(input.value)])
      .filter(Boolean);
    if (!chosen.length) throw Error("画像を選択してください。");
    let done = 0;
    for (const image of chosen) {
      await request({
        type: "capture-url",
        url: image.url,
        pageUrl: active?.url,
        title: active?.title,
        tabId: active?.id,
      });
      checked[done].checked = false;
      message.textContent = `${++done} / ${chosen.length} 件の保存を開始しました。`;
    }
  });
$<HTMLButtonElement>("retry-all").onclick = () =>
  void withBusy($<HTMLButtonElement>("retry-all"), () =>
    request({ type: "retry-all" }),
  );
$<HTMLInputElement>("save-as").onchange = (event) =>
  void chrome.storage.local.set({
    saveAs: (event.target as HTMLInputElement).checked,
  });
void (async () => {
  active = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  $<HTMLInputElement>("save-as").checked =
    (await chrome.storage.local.get("saveAs")).saveAs === true;
  await history();
  try {
    await request({ type: "status" });
    $("connection").textContent = "EagleCloneへの送信を利用できます。";
  } catch {
    $("connection").textContent =
      "連携が未設定です。EagleCloneの「ブラウザー収集」から連携を設定してください。";
  }
})();
chrome.storage.onChanged.addListener(() => void history());
