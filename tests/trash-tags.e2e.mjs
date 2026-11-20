import { runFolder } from "./support/run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";

// In-app trash, tag management and the random view in an isolated real
// WebView2 app, using generated files only.
const root = resolve(import.meta.dirname, "..");
const run = await runFolder("trash-tags-");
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
    // Items without an icon start with an empty spacer span; read the label.
    if ((await item.$(".context-label").getText()) === label) return item;
  throw Error(`no menu item ${label}`);
}
async function confirm(action) {
  const dialog = await browser.$(".confirm-dialog");
  await dialog.waitForDisplayed();
  await dialog.$(`button=${action}`).click();
  await dialog.waitForExist({ reverse: true });
}
// Tag rows as "name count", read in one step because rows re-render often.
const tagRows = async () =>
  (
    await browser.execute(() =>
      [...document.querySelectorAll(".tag-manager .tag-row")].map(
        (row) =>
          row.querySelector(".tag-row-name").textContent.trim() +
          " " +
          row.querySelector("small").textContent.replace(/[()]/g, "").trim(),
      ),
    )
  ).sort();
async function waitRows(expected, message) {
  await browser.waitUntil(
    async () => (await tagRows()).join("|") === expected.join("|"),
    {
      timeout: 10000,
      timeoutMsg: message + ": got " + (await tagRows()).join("|"),
    },
  );
}
async function tagRow(name) {
  for (const row of await browser.$$(".tag-manager .tag-row"))
    if ((await row.$(".tag-row-name").getText()) === name) return row;
  throw Error("no tag row " + name);
}
async function groupRow(label) {
  for (const button of await browser.$$(".tag-groups > button"))
    if ((await button.getText()).split("\n")[0].trim() === label) return button;
  throw Error("no group row " + label);
}
async function dragTo(source, target) {
  await source.scrollIntoView({ block: "nearest" });
  await target.scrollIntoView({ block: "nearest" });
  await browser.performActions([
    {
      type: "pointer",
      id: "tag-drag",
      parameters: { pointerType: "mouse" },
      actions: [
        { type: "pointerMove", origin: source, x: 0, y: 0 },
        { type: "pointerDown", button: 0 },
        { type: "pause", duration: 150 },
        { type: "pointerMove", origin: "pointer", x: 12, y: 0, duration: 150 },
        { type: "pointerMove", origin: target, x: 0, y: 0, duration: 600 },
        // Settle on the target the way a hand does: a small final move, then a
        // pause long enough for the drop target to be recomputed.
        { type: "pointerMove", origin: target, x: 4, y: 2, duration: 120 },
        { type: "pause", duration: 500 },
        { type: "pointerUp", button: 0 },
      ],
    },
  ]);
  await browser.releaseActions();
}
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

  // Delete moves the selection into the trash without asking; the notice
  // offers 「元に戻す」, which brings back exactly that file.
  await (await tile("Poster wide.svg")).click();
  await browser.keys("Delete");
  await waitTiles(
    everything.filter((n) => n !== "Poster wide.svg"),
    "after Delete",
  );
  const toast = await browser.$(".toast");
  await toast.waitForDisplayed();
  assert.match(await toast.getText(), /1 件をライブラリのゴミ箱に移しました/);
  await toast.$("button=元に戻す").click();
  await waitTiles(everything, "after undo");
  await browser.waitUntil(async () => (await navCount("ゴミ箱")) === "");

  const rated = await tile("Poster wide.svg");
  await rated.click();
  const ratedId = await rated.getAttribute("data-asset-id");
  await browser.keys("4");
  await browser.waitUntil(
    async () => (await ipc("get_asset", { id: ratedId })).rating === 4,
  );
  await browser.keys(["Control", "z", "Null"]);
  await browser.waitUntil(
    async () => (await ipc("get_asset", { id: ratedId })).rating === 0,
  );
  report.checks.push("numeric rating and Ctrl+Z restore the original metadata");

  // Delete again; this time restore from the trash view instead.
  await (await tile("Poster wide.svg")).click();
  await browser.keys("Delete");
  await waitTiles(
    everything.filter((n) => n !== "Poster wide.svg"),
    "after Delete",
  );
  await browser.waitUntil(async () => (await navCount("ゴミ箱")) === "1");
  await (await navRow("ゴミ箱")).click();
  await waitTiles(["Poster wide.svg"], "trash view");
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
    await browser.waitUntil(async () => (await tileNames()).includes(name));
    await (await tile(name)).click({ button: "right" });
    await (await menuItem("ライブラリから外す（ゴミ箱へ）")).click();
    // The list reloads after each move; wait before reaching for the next file.
    await browser.waitUntil(async () => !(await tileNames()).includes(name));
  }
  await waitTiles(
    [
      "Poster square.svg",
      "Poster wide.svg",
      "Sketch square.svg",
      "Sketch wide.svg",
    ],
    "two trashed",
  );
  await (await navRow("ゴミ箱")).click();
  await waitTiles(["Poster tall.svg", "Sketch tall.svg"], "trash holds two");
  await (await tile("Sketch tall.svg")).click({ button: "right" });
  await (await menuItem("ライブラリから完全に削除…")).click();
  await confirm("完全に削除");
  await waitTiles(["Poster tall.svg"], "after purge");
  // Emptying lives in the sidebar ゴミ箱 row's right-click menu, as in Eagle.
  await (await navRow("ゴミ箱")).click({ button: "right" });
  await (await menuItem("ゴミ箱を空にする")).click();
  assert.match(
    await browser.$(".confirm-dialog").getText(),
    /これらのアイテムを復元することはできなくなります/,
  );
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

  // Tag page: rows, right-click rename, multi-select merge, favourites, delete.
  assert.equal(await browser.$$(".sidebar .tag-navigation").length, 0);
  await (await navRow("すべてのタグ")).click();
  await browser.$(".tag-manager").waitForDisplayed();
  await waitRows(["poster 2", "print 2", "sketch 2"], "initial tag rows");
  assert.equal(await navCount("すべてのタグ"), "3");
  await (await tagRow("print")).click({ button: "right" });
  await (await menuItem("タグ名の変更")).click();
  const renameDialog = await browser.$(".tag-rename-dialog");
  await renameDialog.waitForDisplayed();
  await renameDialog.$('[aria-label="新しいタグ名"]').setValue("印刷");
  await renameDialog.$("button=保存").click();
  await renameDialog.waitForExist({ reverse: true });
  await waitRows(["poster 2", "sketch 2", "印刷 2"], "renamed tag");
  // Ctrl+click adds to the selection; the menu then offers a merge.
  await (await tagRow("印刷")).click();
  await browser.performActions([
    { type: "key", id: "ctrl", actions: [{ type: "keyDown", value: "" }] },
  ]);
  await (await tagRow("poster")).click();
  await browser.releaseActions();
  assert.equal((await browser.$$(".tag-row.selected")).length, 2);
  await (await tagRow("poster")).click({ button: "right" });
  await (await menuItem("統合する 2 タグ")).click();
  const mergeDialog = await browser.$(".tag-merge-dialog");
  await mergeDialog.waitForDisplayed();
  await mergeDialog.$("label*=poster").click();
  await mergeDialog.$("button=統合する").click();
  await mergeDialog.waitForExist({ reverse: true });
  await waitRows(["poster 2", "sketch 2"], "merged tags");
  await (await tagRow("sketch")).click({ button: "right" });
  await (await menuItem("お気に入り")).click();
  await (await groupRow("よく使うタグ")).click();
  await waitRows(["sketch 2"], "favourites");
  await (await tagRow("sketch")).click({ button: "right" });
  await (await menuItem("タグを削除")).click();
  await confirm("削除する");
  await waitRows([], "favourite removed with the tag");
  await (await groupRow("すべて")).click();
  await waitRows(["poster 2"], "deleted tag");
  report.checks.push(
    "tag rows: right-click rename, Ctrl-click and merge, favourites, delete; sidebar tag list removed",
  );

  // Tag groups: create in place, describe, add from the picker, colour,
  // drag a tag onto a group, drag groups to reorder, group the list, delete.
  await browser.$('[aria-label="タググループを作成"]').click();
  const groupName = await browser.$('[aria-label="グループ名"]');
  await groupName.waitForDisplayed();
  assert.equal(await groupName.getValue(), "無題");
  await groupName.setValue("印刷物");
  await browser.keys("Enter");
  await (await groupRow("印刷物")).waitForDisplayed();
  await waitRows([], "a new group is selected and empty");
  await browser.$(".tag-group-description").click();
  await browser.$('[aria-label="グループの説明"]').setValue("紙の資料");
  await browser.keys("Enter");
  await browser.waitUntil(
    async () =>
      (await browser.$(".tag-group-description").getText()) === "紙の資料",
  );
  await browser.$('[aria-label="グループにタグを追加"]').click();
  const picker = await browser.$(".tag-picker");
  await picker.waitForDisplayed();
  await picker.$("button*=poster").click();
  await waitRows(["poster 2"], "added from the picker");
  await browser.keys("Escape");
  await picker.waitForExist({ reverse: true });
  await (await groupRow("印刷物")).click({ button: "right" });
  await (await menuItem("カラー")).click();
  await (await menuItem("ブルー")).click();
  await browser.waitUntil(async () =>
    (await ipc("tag_groups")).some((g) => g.color === "#0090ff"),
  );
  await browser.$('[aria-label="タググループを作成"]').click();
  await browser.$('[aria-label="グループ名"]').setValue("その他");
  await browser.keys("Enter");
  await (await groupRow("その他")).waitForDisplayed();
  await (await groupRow("すべて")).click();
  await waitRows(["poster 2"], "back to every tag");
  await dragTo(await tagRow("poster"), await groupRow("その他"));
  await browser.waitUntil(
    async () =>
      (await ipc("tag_groups"))
        .find((g) => g.name === "その他")
        ?.tags.join() === "poster",
    { timeoutMsg: "dragging a tag onto a group did not add it" },
  );
  // Let the first drop finish (list refresh, drop animation) before the next
  // drag; starting one within a fraction of a second is not a human pace.
  await browser.waitUntil(async () =>
    (await (await groupRow("その他")).getText()).includes("1"),
  );
  await browser.pause(800);
  await dragTo(await groupRow("その他"), await groupRow("印刷物"));
  await browser.waitUntil(
    async () =>
      (await ipc("tag_groups")).map((g) => g.name).join() === "その他,印刷物",
    { timeoutMsg: "dragging a group did not reorder the groups" },
  );
  await (await groupRow("未分類")).click();
  await waitRows([], "every tag is in a group");
  await (await groupRow("すべて")).click();
  await browser.$('[aria-label="並べ替えとグループ化"]').click();
  await (await menuItem("グループ化")).click();
  await (await menuItem("タググループ")).click();
  await browser.waitUntil(async () => {
    const headings = await browser.execute(() =>
      [...document.querySelectorAll(".tag-section h3")].map((h) =>
        h.textContent.replace(/\s+/g, " ").trim(),
      ),
    );
    return headings.join("|") === "その他 (1)|印刷物 (1)";
  });
  await browser.saveScreenshot(join(run, "tag-groups.png"));
  const saved = await ipc("tag_groups");
  assert.deepEqual(
    saved.map((g) => [g.name, g.color, g.description, g.tags]),
    [
      ["その他", null, "", ["poster"]],
      ["印刷物", "#0090ff", "紙の資料", ["poster"]],
    ],
  );
  await (await groupRow("印刷物")).click({ button: "right" });
  await (await menuItem("グループを削除")).click();
  await confirm("削除する");
  await browser.waitUntil(
    async () =>
      (await ipc("tag_groups")).map((g) => g.name).join() === "その他",
  );
  assert.equal(
    (await ipc("list_tags")).find((t) => t.name === "poster")?.count,
    2,
  );
  report.checks.push(
    "tag groups: create and name in place, description, picker, colour, drag to add, drag to reorder, group the list, delete keeps tags",
  );

  // Double-clicking a tag opens its files.
  await (await tagRow("poster")).doubleClick();
  await waitTiles(["Poster square.svg", "Poster wide.svg"], "opened tag");
  assert.equal(await browser.$(".location-title strong").getText(), "# poster");
  report.checks.push("double-clicking a tag opens its files");

  // Recently used: opening a file in the preview puts it in 最近使用.
  await (await navRow("すべて")).click();
  await waitTiles(
    [
      "Poster square.svg",
      "Poster wide.svg",
      "Sketch square.svg",
      "Sketch wide.svg",
    ],
    "back to all",
  );
  await (await tile("Sketch wide.svg")).doubleClick();
  await browser.$(".image-popup").waitForDisplayed();
  await browser.keys("Escape");
  await browser.$(".image-popup").waitForExist({ reverse: true });
  await (await navRow("最近使用")).click();
  await waitTiles(["Sketch wide.svg"], "recently used");
  report.checks.push("opening a file in the preview lists it under 最近使用");

  // Random view shows everything in a shuffled order.
  await (await navRow("ランダム")).click();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "ランダム",
  );
  await waitTiles(
    [
      "Poster square.svg",
      "Poster wide.svg",
      "Sketch square.svg",
      "Sketch wide.svg",
    ],
    "random view",
  );
  // The order survives leaving and coming back; only 更新 (or R) reshuffles.
  const order = () =>
    browser.execute(() =>
      [...document.querySelectorAll(".tile .filename")].map((e) =>
        e.textContent.trim(),
      ),
    );
  const before = (await order()).join("|");
  await (await navRow("すべて")).click();
  await waitTiles(
    [
      "Poster square.svg",
      "Poster wide.svg",
      "Sketch square.svg",
      "Sketch wide.svg",
    ],
    "left random",
  );
  await (await navRow("ランダム")).click();
  await browser.waitUntil(async () => (await order()).length === 4);
  assert.equal((await order()).join("|"), before);
  let reshuffled = false;
  // Four files have 24 orders, so a few presses are enough to see a change.
  for (let i = 0; i < 8 && !reshuffled; i++) {
    await browser.$('[aria-label="更新"]').click();
    await browser.pause(400);
    reshuffled = (await order()).join("|") !== before;
  }
  assert.ok(reshuffled, "更新 never changed the random order");
  report.checks.push(
    "random keeps its order when revisited and reshuffles with 更新",
  );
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
