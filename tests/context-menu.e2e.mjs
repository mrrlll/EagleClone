import { runFolder } from "./support/run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";
const root = resolve(import.meta.dirname, ".."),
  run = await runFolder("context-menu-"),
  sources = join(run, "References");
await mkdir(sources);
await mkdir(join(sources, "Child"));
const originals = new Map();
for (let i = 0; i < 4; i++) {
  const path =
    i === 3
      ? join(sources, "Child", "Nested.svg")
      : join(sources, `Study-${i}.svg`);
  const bytes = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300"><rect width="240" height="300" fill="${["#a7bbba", "#bc9d8b", "#8d9baf", "#b9ae93"][i]}"/><circle cx="120" cy="140" r="70" fill="#354952"/></svg>`,
  );
  await writeFile(path, bytes);
  originals.set(path, bytes);
}
const driver = spawn(
  join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
  [
    "--port",
    "4457",
    "--native-port",
    "4458",
    "--native-driver",
    join(root, "target/webdriver/msedgedriver.exe"),
  ],
  {
    windowsHide: true,
    env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: join(run, "library") },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let browser,
  log = "";
driver.stdout.on("data", (v) => (log += v));
driver.stderr.on("data", (v) => (log += v));
const report = { run, checks: [] };
async function ipc(command, args = {}) {
  const result = await browser.executeAsync(
    (command, args, done) =>
      window.__TAURI_INTERNALS__.invoke(command, args).then(
        (value) => done({ value }),
        (error) => done({ error: error.message || String(error) }),
      ),
    command,
    args,
  );
  if (result.error) throw Error(result.error);
  return result.value;
}
const menu = () => browser.$(".catalog-context-menu");
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch("http://127.0.0.1:4457/status")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4457,
    logLevel: "error",
    connectionRetryCount: 0,
    connectionRetryTimeout: 30000,
    capabilities: {
      "tauri:options": {
        application: join(root, "target/debug/eagleclone.exe"),
      },
    },
  });
  await browser.$("h1").waitForDisplayed({ timeout: 20000 });
  const job = await ipc("register_sources", { paths: [sources] });
  await browser.waitUntil(
    async () =>
      ["completed", "failed"].includes(
        (await ipc("list_jobs")).find((j) => j.id === job)?.state,
      ),
    { timeout: 30000 },
  );
  assert.equal(
    (await ipc("list_jobs")).find((j) => j.id === job).failure_count,
    0,
  );
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 4);
  const create = await browser.$(".collection-create");
  await create.$("summary").click();
  await create.$('[aria-label="フォルダ名"]').setValue("References board");
  await create.$("button=作成").click();
  await browser.$(".sidebar-views .nav-row").click();
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 4);
  const assets = (
      await ipc("query_assets", { text: "", offset: 0, source: null })
    ).items,
    board = (await ipc("collections")).find(
      (c) => c.name === "References board",
    );
  const tile = (id) => browser.$(`[data-asset-id="${id}"]`);
  await tile(assets[0].id).click();
  await browser.performActions([
    {
      type: "key",
      id: "multi",
      actions: [{ type: "keyDown", value: "\uE009" }],
    },
  ]);
  await tile(assets[1].id).click();
  await browser.releaseActions();
  await tile(assets[0].id).click({ button: "right" });
  await menu().waitForDisplayed();
  assert.ok((await menu().$(".context-target").getText()).includes("2 件"));
  await browser.saveScreenshot(join(run, "file-menu.png"));
  await menu().$('[aria-label="メニューの操作を検索"]').setValue("評価");
  await menu().$("button=評価").click();
  await menu().$("button=★★★").click();
  await browser.waitUntil(
    async () => (await ipc("get_asset", { id: assets[0].id })).rating === 3,
  );
  assert.equal((await ipc("get_asset", { id: assets[1].id })).rating, 3);
  assert.equal((await ipc("get_asset", { id: assets[2].id })).rating, 0);
  await tile(assets[0].id).click({ button: "right" });
  await menu().$("button*=フォルダに追加").click();
  await menu().$("button*=References board").click();
  await browser.waitUntil(async () =>
    (await ipc("asset_collections", { assetId: assets[1].id })).some(
      (c) => c.id === board.id,
    ),
  );
  assert.equal(
    (await ipc("asset_collections", { assetId: assets[2].id })).length,
    0,
  );
  assert.equal(
    (
      await ipc("selection_paths", {
        selection: { kind: "ids", ids: [assets[0].id, assets[1].id] },
      })
    ).split("\r\n").length,
    2,
  );
  report.checks.push(
    "right-click keeps multi-selection; rating and collection apply only to captured selection; bounded path copy payload",
  );
  await tile(assets[2].id).click({ button: "right" });
  await menu().$("button*=表示名を変更").click();
  await browser.$(".context-name-dialog").waitForDisplayed();
  await browser.$(".context-name-dialog input").setValue("表示名の確認");
  await browser.$(".context-name-dialog").$("button=保存").click();
  await browser.waitUntil(
    async () =>
      (await ipc("get_asset", { id: assets[2].id })).name === "表示名の確認",
  );
  await tile(assets[2].id).click({ button: "right" });
  await menu().$("button*=元ファイルを Windows のごみ箱へ").click();
  await browser.$(".operation-dialog").waitForDisplayed();
  await browser
    .$(".operation-dialog")
    .$("button=Windows のごみ箱へ移動する")
    .waitForEnabled();
  assert.ok((await stat(assets[2].path)).isFile());
  await browser.$(".operation-dialog .dialog-close").click();
  await browser.$(".operation-dialog").waitForExist({ reverse: true });
  assert.equal((await ipc("get_asset", { id: assets[2].id })).missing, false);
  report.checks.push(
    "right-click on unselected file selects it; display-name edit; trash opens review and cancel leaves source intact",
  );
  await browser
    .$('[aria-label="参照フォルダ"]')
    .$("button*=References")
    .click({ button: "right" });
  await menu().waitForDisplayed();
  await browser.saveScreenshot(join(run, "folder-menu.png"));
  await menu().$("button*=新しいサブフォルダ").click();
  await browser.$(".context-name-dialog input").setValue("New child");
  await browser.$(".context-name-dialog").$("button=保存").click();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "New child",
  );
  assert.ok((await stat(join(sources, "New child"))).isDirectory());
  await browser
    .$('[aria-label="参照フォルダ"]')
    .$("button*=References")
    .click({ button: "right" });
  await menu().$("button*=サブフォルダの内容も表示").click();
  const heading = () => browser.$(".folder-content-heading").getText();
  await browser.waitUntil(async () => (await heading()).includes("(4)"));
  // The checkbox at the top right is the same setting as the menu item.
  const recursiveBox = () => browser.$(".subfolder-recursive input");
  assert.equal(
    await recursiveBox().isSelected(),
    true,
    "checkbox follows the menu",
  );
  await browser.$(".subfolder-recursive").click();
  await browser.waitUntil(async () => !(await heading()).includes("(4)"), {
    timeoutMsg: "only direct files after unchecking",
  });
  assert.equal(await recursiveBox().isSelected(), false);
  await browser.$(".subfolder-recursive").click();
  await browser.waitUntil(async () => (await heading()).includes("(4)"));
  await browser.saveScreenshot(join(run, "subfolder-checkbox.png"));
  // Saved per folder: a child folder opens on its own setting, and the
  // parent opens with its subfolders again.
  await browser.$('[aria-label="Childを開く"]').doubleClick();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "Child",
  );
  assert.equal(
    await browser.$(".subfolder-recursive").isExisting(),
    false,
    "no checkbox without subfolders",
  );
  await browser
    .$('[aria-label="参照フォルダ"]')
    .$("button*=References")
    .click();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "References" &&
      (await heading()).includes("(4)"),
    { timeoutMsg: "reopened with subfolder contents" },
  );
  assert.equal(await recursiveBox().isSelected(), true);
  // Turning the setting on and off is not a step back: back goes Child →
  // References once, then on to wherever came before References.
  const title = () => browser.$(".location-title strong").getText();
  const back = () => browser.$('[aria-label="前の場所に戻る"]');
  await back().click();
  await browser.waitUntil(async () => (await title()) === "Child");
  await back().click();
  await browser.waitUntil(
    async () =>
      (await title()) === "References" && (await heading()).includes("(4)"),
    { timeoutMsg: "back to References with its subfolders' files" },
  );
  if (await back().isEnabled()) {
    await back().click();
    await browser.waitUntil(async () => (await title()) !== "References", {
      timeoutMsg: "the checkbox toggles left no history entries",
    });
    await browser.$('[aria-label="次の場所に進む"]').click();
    await browser.waitUntil(async () => (await title()) === "References");
  }
  assert.equal(await recursiveBox().isSelected(), true);
  report.checks.push(
    "subfolder checkbox: same setting as the menu, saved per folder and restored on reopening, not kept in back/forward history",
  );
  // Subfolder cards show the files inside; an empty folder keeps its icon.
  await browser.waitUntil(
    async () =>
      browser.execute(() => {
        const images = [
          ...document.querySelectorAll(
            '[aria-label="Childを開く"] .folder-preview',
          ),
        ];
        return (
          images.length === 1 &&
          images[0].complete &&
          images[0].naturalWidth > 0
        );
      }),
    { timeoutMsg: "Child shows the thumbnail of Nested.svg" },
  );
  assert.equal(
    await browser
      .$('[aria-label="New childを開く"] .folder-preview')
      .isExisting(),
    false,
  );
  // Under the name: the files it holds directly, as in Eagle.
  assert.equal(
    await browser.$('[aria-label="Childを開く"] small').getText(),
    "1 項目",
  );
  assert.equal(
    await browser.$('[aria-label="New childを開く"] small').getText(),
    "0 項目",
  );
  // The tree only offers a toggle where there are subfolders.
  const tree = () => browser.$('[aria-label="参照フォルダ"]');
  assert.ok(
    await tree().$('[aria-label="Referencesを折りたたむ"]').isExisting(),
  );
  await tree().$("button*=Child").waitForExist();
  assert.equal(
    await tree().$('[aria-label="Childを展開"]').isExisting(),
    false,
  );
  assert.equal(
    await tree().$('[aria-label="New childを展開"]').isExisting(),
    false,
  );
  await browser.saveScreenshot(join(run, "subfolder-previews.png"));
  report.checks.push(
    "subfolder cards show thumbnails from inside; tree has no toggle on folders without subfolders",
  );
  await browser
    .$(".collection-name*=References board")
    .click({ button: "right" });
  await menu().$("button*=名前・階層・条件を編集").click();
  await browser.$(".collection-editor").waitForDisplayed();
  await browser.$(".collection-editor").$("button=キャンセル").click();
  report.checks.push(
    "real-folder create and recursive view; sidebar collection menu reaches existing editor",
  );
  // Tile drags: inside the window they still sort into folders; reaching the
  // window edge hands the files to the OS instead. The OS drag itself is
  // replaced by a recorder here — a real one would drop wherever the actual
  // mouse cursor happens to be.
  await browser.$(".sidebar-views .nav-row").click();
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 4);
  async function dragTile(id, end) {
    await browser.performActions([
      {
        type: "pointer",
        id: "tile-drag",
        parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", origin: await tile(id), x: 0, y: 0 },
          { type: "pointerDown", button: 0 },
          { type: "pause", duration: 150 },
          {
            type: "pointerMove",
            origin: "pointer",
            x: 12,
            y: 0,
            duration: 150,
          },
          ...end,
          { type: "pause", duration: 400 },
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    await browser.releaseActions();
  }
  const boardRow = await browser.$(".collection-name*=References board");
  await dragTile(assets[2].id, [
    { type: "pointerMove", origin: boardRow, x: 0, y: 0, duration: 500 },
    { type: "pointerMove", origin: boardRow, x: 4, y: 2, duration: 120 },
  ]);
  await browser.waitUntil(
    async () =>
      (await ipc("asset_collections", { assetId: assets[2].id })).some(
        (c) => c.id === board.id,
      ),
    { timeoutMsg: "drag inside the window adds to the folder" },
  );
  const sizeBefore = (await ipc("collection_counts")).find(
    (c) => c.id === board.id,
  ).count;
  await dragTile(assets[3].id, [
    { type: "pointerMove", origin: boardRow, x: 0, y: 0, duration: 300 },
    { type: "pointerMove", origin: "viewport", x: 0, y: 300, duration: 300 },
  ]);
  // In test mode the app writes the paths it would drag instead of starting
  // an OS drag (which would drop wherever the real cursor is).
  const dragLog = join(run, "library", "file-drags.log");
  await browser.waitUntil(
    async () => (await readFile(dragLog, "utf8").catch(() => "")).length > 0,
    {
      timeoutMsg: "edge of the window starts an OS drag",
    },
  );
  const drags = (await readFile(dragLog, "utf8")).trim().split("\n");
  assert.equal(drags.length, 1, "one OS drag");
  // The dragged file, as Explorer expects it (no \\?\ prefix).
  assert.deepEqual(drags[0].split("\t"), [
    assets[3].path.replace(/^\\\\\?\\/, ""),
  ]);
  assert.equal(
    (await ipc("collection_counts")).find((c) => c.id === board.id).count,
    sizeBefore,
    "leaving the window cancels the in-app drop",
  );
  report.checks.push(
    "tile drag: inside the window adds to a folder; at the window edge it starts an OS file drag with the dragged selection",
  );
  // Unregistering the source: asks with the file count, empties the library,
  // leaves every file on disk (checked below).
  await browser.waitUntil(
    async () =>
      (await ipc("list_jobs")).every((job) =>
        ["completed", "cancelled", "failed"].includes(job.state),
      ),
    { timeout: 30000, timeoutMsg: "background jobs finished" },
  );
  await browser
    .$('[aria-label="参照フォルダ"]')
    .$("button*=References")
    .click({ button: "right" });
  await menu().$("button*=参照元から外す").click();
  const confirm = await browser.$(".confirm-dialog");
  await confirm.waitForDisplayed();
  assert.match(await confirm.getText(), /4 件のファイルがライブラリから外れ/);
  assert.match(await confirm.getText(), /ディスク上のファイルは削除されません/);
  await browser.saveScreenshot(join(run, "remove-source.png"));
  await confirm.$("button=参照元から外す").click();
  await confirm.waitForExist({ reverse: true });
  await browser.waitUntil(async () => (await ipc("sources")).length === 0, {
    timeoutMsg: "source unregistered",
  });
  assert.equal((await ipc("search_assets", { request: {} })).total, 0);
  await browser.waitUntil(
    async () =>
      !(await browser
        .$('[aria-label="参照フォルダ"]')
        .$("button*=References")
        .isExisting()),
    { timeoutMsg: "source gone from the sidebar" },
  );
  report.checks.push(
    "source unregister: confirmation with file count, library emptied, sidebar updated",
  );
  for (const [path, bytes] of originals)
    assert.deepEqual(await readFile(path), bytes);
  assert.deepEqual(
    await browser.$$("[role=alert]").map((e) => e.getText()),
    [],
  );
  report.status = "passed";
  console.log(JSON.stringify(report));
} catch (error) {
  report.status = "failed";
  report.error = String(error);
  if (browser)
    await browser.saveScreenshot(join(run, "failure.png")).catch(() => {});
  throw error;
} finally {
  await writeFile(join(run, "report.json"), JSON.stringify(report, null, 2));
  await writeFile(join(run, "driver.log"), log);
  if (browser) await browser.deleteSession().catch(() => {});
  driver.kill();
}
