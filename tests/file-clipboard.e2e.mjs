import { operationDialog } from "./support/ui.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { studies, withApp } from "./support/app.mjs";

const powershell = (script, fixture) =>
  promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-STA", "-Command", script],
    { windowsHide: true, env: { ...process.env, EAGLE_TEST_CLIPBOARD_PATH: fixture ?? "" } },
  );

await withApp("file-clipboard", {
  build: async (root) => {
    await mkdir(join(root, "B"));
    return new Map([
      ...studies(join(root, "A"), 2),
      [join(root, "A", "Nested", "Leaf", "Note.txt"), Buffer.from("Nested file")],
    ]);
  },
}, async ({ browser, ipc, originals, run, check }) => {
  await browser.setWindowSize(1440, 900);
  const [first, second] = (await ipc("search_assets", { request: {} })).items
    .filter((item) => item.path.endsWith(".svg"))
    .sort((a, b) => a.name.localeCompare(b.name));
  const collection = async (name, filter = null) =>
    ipc("save_collection", { collection: { id: "", name, parent_id: null, filter } });
  const targetCollection = await collection("貼り付け先");
  await collection("対象外スマートフォルダ", { kind: "text", value: "unmatched" });
  await browser.refresh();

  const tree = () => browser.$('[aria-label="参照フォルダ"]');
  const row = (name) => tree().$("button=" + name);
  const canvas = () => browser.$(".canvas");
  const tile = (item) => browser.$(`.tile[data-asset-id="${item.id}"]`);
  const dialog = () => operationDialog(browser);
  const key = (name) => browser.keys(["Control", name]);
  const menuItem = (label) => browser.$(".catalog-context-menu")
    .$(`.//button[.//span[@class="context-label" and text()="${label}"]]`);
  const save = (name) => browser.saveScreenshot(join(run, name));
  const focus = async () => browser.execute((element) => element.focus(), await canvas());
  const path = (...parts) => join(originals, ...parts);
  const gone = (file) => assert.rejects(access(file), { code: "ENOENT" });
  const wait = (fn) => browser.waitUntil(fn, { timeout: 15000 });
  async function open(name) {
    await row(name).waitForDisplayed();
    await row(name).click();
    await focus();
  }
  async function paste(kind, target, screenshot) {
    await key("v");
    await dialog().waitForDisplayed({ timeout: 12000 });
    assert.match(await dialog().getText(), kind === "copy" ? /ファイルのコピー/ : /元ファイルの移動/);
    await gone(target);
    if (screenshot) await save(screenshot);
    await dialog().$("button=確認して実行する").click();
    await dialog().$("button=閉じる").waitForDisplayed({ timeout: 20000 });
    await access(target);
    await dialog().$("button=閉じる").click();
    await dialog().waitForExist({ reverse: true });
    await focus();
  }
  async function clipWritten(file, cut = false) {
    await wait(async () => {
      const data = await ipc("read_file_clipboard");
      return data.cut === cut && data.paths.some((entry) => entry.endsWith(file));
    });
  }

  await tree().$("button*=Studio Studies").click();
  await open("A");
  await tile(first).click();
  await key("c");
  const original = path("A", first.name);
  await clipWritten(original);
  const shell = await powershell("(Get-Clipboard -Format FileDropList).FullName");
  assert.match(shell.stdout, /01 Studio 1\.svg/);
  assert.ok(shell.stdout.trim().includes(original));
  await open("B");
  await paste("copy", path("B", first.name), "copy-confirmation.png");
  await access(original);
  const duplicate = path("B", "01 Studio 1 (2).svg");
  await paste("copy", duplicate);
  await wait(async () => (await ipc("search_assets", { request: {} })).items
    .some((item) => item.path.endsWith(duplicate)));
  await key("z");
  await wait(async () => access(duplicate).then(() => false, () => true));
  await paste("copy", duplicate);
  await open("A");
  await paste("copy", path("A", "01 Studio 1 - コピー.svg"));
  await paste("copy", path("A", "01 Studio 1 - コピー (2).svg"));
  check("OS へ CF_HDROP を書き込み、別フォルダ・同じフォルダの連番コピーができる");

  await tile(second).click();
  await key("x");
  await clipWritten(path("A", second.name), true);
  await browser.$('.tile[data-cut="true"]').waitForDisplayed();
  await save("cut-selection.png");
  await open("B");
  await paste("move", path("B", second.name), "cut-confirmation.png");
  await gone(path("A", second.name));
  await key("z");
  await wait(async () => access(path("A", second.name)).then(() => true, () => false));
  await gone(path("B", second.name));
  check("切り取りを半透明にし、貼り付けで移動して Ctrl+Z で元に戻せる");

  await open("A");
  await browser.$('.subfolder-card[aria-label="Nestedを開く"]').click();
  await key("c");
  await clipWritten(path("A", "Nested"));
  await open("B");
  await paste("copy", path("B", "Nested", "Leaf", "Note.txt"), "folder-copy.png");
  await access(path("A", "Nested", "Leaf", "Note.txt"));
  await open("A");
  await browser.$('.subfolder-card[aria-label="Nestedを開く"]').click();
  await key("x");
  await clipWritten(path("A", "Nested"), true);
  await browser.$('.subfolder-card[data-cut="true"]').waitForDisplayed();
  await open("B");
  await paste("move", path("B", "Nested (2)", "Leaf", "Note.txt"));
  await gone(path("A", "Nested"));
  await key("z");
  await wait(async () => access(path("A", "Nested", "Leaf", "Note.txt")).then(() => true, () => false));
  await gone(path("B", "Nested (2)"));
  check("サブフォルダを中身ごとコピー・切り取りでき、フォルダの移動を元に戻せる");

  await open("A");
  await tile(first).click({ button: "right" });
  await menuItem("コピー").click();
  await clipWritten(original);
  await browser.$(".sidebar").$("button*=貼り付け先").click();
  await focus();
  await key("v");
  await wait(async () =>
    (await ipc("asset_collections", { assetId: first.id })).some(
      (entry) => entry.id === targetCollection.id,
    ),
  );
  await access(original);
  check("登録済みファイルを右クリックからコピーし、コレクションへ所属を追加する");

  const outside = join(run, "Explorer Source.txt");
  await writeFile(outside, "PowerShell file-drop clipboard fixture");
  await powershell("Set-Clipboard -Path $env:EAGLE_TEST_CLIPBOARD_PATH", outside);
  await clipWritten(outside);
  await browser.$(".smart-folders").$("button*=対象外スマートフォルダ").click();
  await canvas().click({ button: "right", x: 90, y: 90 });
  await menuItem("貼り付け").waitForDisplayed();
  assert.equal(await menuItem("貼り付け").isEnabled(), false);
  await browser.keys("Escape");
  await focus();
  await key("v");
  assert.equal(await dialog().isExisting(), false);
  assert.ok(
    !(await ipc("search_assets", { request: {} })).items.some((item) => item.path.endsWith(outside)),
  );
  await browser.$(".sidebar").$("button*=すべて").click();
  await focus();
  await key("v");
  await wait(async () =>
    (await ipc("search_assets", { request: {} })).items.some((item) => item.path.endsWith(outside)),
  );
  await access(outside);
  await save("external-clipboard-import.png");
  check("スマートフォルダでは貼り付けず、OS に置いたファイルは「すべて」で取り込む");

  const [root] = await ipc("sources");
  const children = await ipc("list_folders", { path: root.path });
  await ipc("save_ui_state", {
    key: "explorers",
    value: JSON.stringify({
      panes: ["A", "B"].map((name, index) => ({
        id: index === 0 ? "primary" : "secondary",
        location: { libraryView: "all", source: children.find((folder) => folder.name === name).path },
      })),
      split: { direction: "row", share: 50 },
      activePaneId: "primary",
    }),
  });
  await browser.refresh();
  const secondPane = () => browser.$('[data-explorer-pane="secondary"] .canvas');
  await secondPane().waitForDisplayed();
  await tile(second).click();
  await key("c");
  await clipWritten(path("A", second.name));
  await browser.execute((element) => element.focus(), await secondPane());
  await paste("copy", path("B", second.name), "split-paste.png");
  await access(path("A", second.name));
  check("分割時はフォーカスのある一覧のディレクトリに貼り付ける");

  await powershell(
    "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; " +
      "$bitmap = [System.Drawing.Bitmap]::new(4,4); " +
      "[System.Windows.Forms.Clipboard]::SetImage($bitmap); $bitmap.Dispose()",
  );
  await wait(async () => {
    const clipboard = await ipc("read_file_clipboard");
    return clipboard.image && clipboard.paths.length === 0;
  });
  await key("v");
  await browser.$(".clipboard-dialog").waitForDisplayed();
  await save("image-clipboard-fallback.png");
  await browser.keys("Escape");
  await browser.$(".clipboard-dialog").waitForExist({ reverse: true });
  check("画像データだけの Ctrl+V は既存の画像貼り付けを開く");
});
