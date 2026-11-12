import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";

// In-app trash, tag management and the random view in an isolated real
// WebView2 app, using generated files only.
const root = resolve(import.meta.dirname, "..");
const run = await mkdtemp(join(root, "target", "trash-tags-"));
const data = join(run, "library");
const originals = join(run, "Posters");
await mkdir(originals);
await mkdir(data);
const files = new Map();
for (const [name, width, height] of [
  ["Poster wide", 400, 200],
  ["Poster tall", 200, 400],
  ["Poster square", 300, 300],
  ["Sketch wide", 400, 200],
  ["Sketch tall", 200, 400],
  ["Sketch square", 300, 300],
]) {
  const path = join(originals, `${name}.svg`);
  const bytes = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#7d8f8a"/></svg>`,
  );
  files.set(path, bytes);
  await writeFile(path, bytes);
}

const driver = spawn(
  join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
  [
    "--port",
    "4507",
    "--native-port",
    "4508",
    "--native-driver",
    join(root, "target/webdriver/msedgedriver.exe"),
  ],
  {
    windowsHide: true,
    env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: data },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let log = "",
  browser;
driver.stdout.on("data", (v) => (log += v));
driver.stderr.on("data", (v) => (log += v));
const report = { run, checks: [] };
async function ipc(command, args = {}) {
  const result = await browser.executeAsync(
    (command, args, done) =>
      window.__TAURI_INTERNALS__.invoke(command, args).then(
        (value) => done({ value }),
        (error) => done({ error: error?.message ?? String(error) }),
      ),
    command,
    args,
  );
  if (result.error) throw Error(result.error);
  return result.value;
}
// Read in one step: tiles disappear while the list updates after a trash action.
const tileNames = async () =>
  (
    await browser.execute(() =>
      [...document.querySelectorAll(".tile .filename")].map((e) =>
        e.textContent.trim(),
      ),
    )
  ).sort();
async function waitTiles(names, message) {
  await browser.waitUntil(
    async () => (await tileNames()).join("|") === names.join("|"),
    {
      timeout: 10000,
      timeoutMsg: `${message}: got ${(await tileNames()).join("|")}`,
    },
  );
}
async function navRow(label) {
  for (const row of await browser.$$(".sidebar-views .nav-row"))
    if ((await row.$("span").getText()) === label) return row;
  throw Error(`no sidebar row ${label}`);
}
const navCount = async (label) =>
  (await (await navRow(label)).$(".nav-count").getText()).trim();
async function tile(name) {
  for (const element of await browser.$$(".tile"))
    if ((await element.$(".filename").getText()) === name) return element;
  throw Error(`no tile ${name}`);
}
async function menuItem(label) {
  const menu = await browser.$(".catalog-context-menu");
  await menu.waitForDisplayed();
  for (const item of await menu.$$("button[role=menuitem]"))
    if ((await item.$("span").getText()) === label) return item;
  throw Error(`no menu item ${label}`);
}
async function confirm(action) {
  const dialog = await browser.$(".confirm-dialog");
  await dialog.waitForDisplayed();
  await dialog.$(`button=${action}`).click();
  await dialog.waitForExist({ reverse: true });
}
// Chip actions show on hover or keyboard focus; focus is the dependable path here.
const revealChip = (name) =>
  browser.execute((name) => {
    for (const button of document.querySelectorAll(".tag-chip-name"))
      if (button.firstChild.textContent.trim() === name) button.focus();
  }, name);
const chips = async () =>
  (
    await browser
      .$$(".tag-manager .tag-chip-name")
      .map((e) => e.getText())
  )
    .map((text) => text.replace(/\s+/g, " ").trim())
    .sort();
try {
  await new Promise((done) => setTimeout(done, 1500));
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4507,
    logLevel: "error",
    connectionRetryCount: 0,
    connectionRetryTimeout: 30000,
    capabilities: {
      "tauri:options": {
        application: join(root, "target/debug/eagleclone.exe"),
      },
    },
  });
  await browser.setWindowSize(1440, 900);
  await browser.waitUntil(
    () => browser.execute(() => !!window.__TAURI_INTERNALS__?.invoke),
    { timeout: 15000 },
  );
  await ipc("register_sources", { paths: [originals] });
  await browser.waitUntil(
    async () => (await ipc("search_assets", { request: {} })).total === 6,
    { timeout: 30000 },
  );
  for (const asset of (await ipc("search_assets", { request: {} })).items)
    await ipc("update_metadata", {
      ...asset,
      tags: asset.name.startsWith("Poster") ? "poster,print" : "sketch",
    });
  await browser.refresh();
  await browser.$(".sidebar-views").waitForDisplayed();
  const everything = [
    "Poster square.svg",
    "Poster tall.svg",
    "Poster wide.svg",
    "Sketch square.svg",
    "Sketch tall.svg",
    "Sketch wide.svg",
  ];
  await waitTiles(everything, "initial list");

  // Delete moves the selection into the trash; restoring brings it back.
  await (await tile("Poster wide.svg")).click();
  await browser.keys("Delete");
  await waitTiles(
    everything.filter((n) => n !== "Poster wide.svg"),
    "after Delete",
  );
  await browser.waitUntil(async () => (await navCount("ゴミ箱")) === "1");
  await (await navRow("ゴミ箱")).click();
  await waitTiles(["Poster wide.svg"], "trash view");
  await browser.$(".trash-banner").waitForDisplayed();
  await (await tile("Poster wide.svg")).click({ button: "right" });
  await (await menuItem("元に戻す")).click();
  await waitTiles([], "trash after restore");
  await (await navRow("すべて")).click();
  await waitTiles(everything, "restored");
  report.checks.push(
    "Delete key trashes, trash view and count, restore from the context menu",
  );

  // Purge one item, then empty the rest; a rescan must not bring them back.
  for (const name of ["Poster tall.svg", "Sketch tall.svg"]) {
    await (await tile(name)).click({ button: "right" });
    await (await menuItem("ゴミ箱に移動")).click();
  }
  await waitTiles(
    ["Poster square.svg", "Poster wide.svg", "Sketch square.svg", "Sketch wide.svg"],
    "two trashed",
  );
  await (await navRow("ゴミ箱")).click();
  await waitTiles(["Poster tall.svg", "Sketch tall.svg"], "trash holds two");
  await (await tile("Sketch tall.svg")).click({ button: "right" });
  await (await menuItem("ライブラリから完全に削除…")).click();
  await confirm("完全に削除");
  await waitTiles(["Poster tall.svg"], "after purge");
  await browser.$("button=ゴミ箱を空にする").click();
  await confirm("ゴミ箱を空にする");
  await waitTiles([], "after emptying");
  await ipc("rescan");
  await browser.pause(1500);
  assert.equal((await ipc("search_assets", { request: {} })).total, 4);
  assert.equal(
    (
      await ipc("search_assets", {
        request: { filter: { kind: "trash" } },
      })
    ).total,
    0,
  );
  for (const [path, bytes] of files)
    assert.deepEqual(await readFile(path), bytes);
  report.checks.push(
    "purge one, empty the trash with confirmation, rescan keeps them out, originals untouched",
  );

  // Tag page: rename, merge onto an existing tag, delete, open a tag.
  await (await navRow("すべてのタグ")).click();
  await browser.$(".tag-manager").waitForDisplayed();
  await browser.waitUntil(
    async () => (await chips()).join("|") === "poster 2|print 2|sketch 2",
    { timeoutMsg: "initial tag chips" },
  );
  assert.equal(await navCount("すべてのタグ"), "3");
  await revealChip("print");
  await browser.$('[aria-label="printの名前を変更"]').click();
  const renameDialog = await browser.$(".tag-rename-dialog");
  await renameDialog.waitForDisplayed();
  await renameDialog.$('[aria-label="新しいタグ名"]').setValue("印刷");
  await renameDialog.$("button=保存").click();
  await renameDialog.waitForExist({ reverse: true });
  await browser.waitUntil(
    async () => (await chips()).join("|") === "poster 2|sketch 2|印刷 2",
    { timeoutMsg: "renamed tag" },
  );
  await revealChip("印刷");
  await browser.$('[aria-label="印刷の名前を変更"]').click();
  await renameDialog.waitForDisplayed();
  await renameDialog.$('[aria-label="新しいタグ名"]').setValue("poster");
  // Naming it after an existing tag warns before merging.
  await renameDialog.$(".tag-merge-note").waitForDisplayed();
  await renameDialog.$("button=統合する").click();
  await renameDialog.waitForExist({ reverse: true });
  await browser.waitUntil(
    async () => (await chips()).join("|") === "poster 2|sketch 2",
    { timeoutMsg: "merged tag" },
  );
  await revealChip("sketch");
  await browser.$('[aria-label="sketchを削除"]').click();
  await confirm("削除する");
  await browser.waitUntil(
    async () => (await chips()).join("|") === "poster 2",
    { timeoutMsg: "deleted tag" },
  );
  await browser.execute(() => {
    for (const button of document.querySelectorAll(".tag-chip-name"))
      if (button.firstChild.textContent.trim() === "poster") button.click();
  });
  await waitTiles(["Poster square.svg", "Poster wide.svg"], "opened tag");
  assert.equal(
    await browser.$(".location-title strong").getText(),
    "# poster",
  );
  report.checks.push(
    "tag page lists counts; rename, merge with confirmation, delete, open a tag",
  );

  // Random view shows everything in a shuffled order.
  await (await navRow("ランダム")).click();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "ランダム",
  );
  await waitTiles(
    ["Poster square.svg", "Poster wide.svg", "Sketch square.svg", "Sketch wide.svg"],
    "random view",
  );
  report.checks.push("random view lists every file");
  await browser.saveScreenshot(join(run, "random.png"));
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
