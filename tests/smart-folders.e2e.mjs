import { runFolder } from "./support/run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";

// Smart folders in an isolated real WebView2 app, using generated files only:
// create from the sidebar, live count, saved rules, edit, legacy rules, delete.
const root = resolve(import.meta.dirname, "..");
const run = await runFolder("smart-folders-");
const data = join(run, "library");
const originals = join(run, "Posters");
await mkdir(originals);
await mkdir(data);
const shapes = [
  ["Poster wide", 400, 200],
  ["Poster tall", 200, 400],
  ["Poster square", 300, 300],
  ["Sketch wide", 400, 200],
  ["Sketch tall", 200, 400],
  ["Sketch square", 300, 300],
];
for (const [name, width, height] of shapes)
  await writeFile(
    join(originals, `${name}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#7d8f8a"/></svg>`,
  );

const driver = spawn(
  join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
  [
    "--port",
    "4467",
    "--native-port",
    "4468",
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
const tileNames = async () =>
  (await browser.$$(".tile .filename").map((e) => e.getText())).sort();
const countText = () => browser.$(".smart-count").getText();
const tokenText = async () =>
  (await browser.$(".smart-dialog .token").getText()).replace(/\s/g, "");
async function waitCount(text) {
  await browser.waitUntil(async () => (await countText()) === text, {
    timeout: 10000,
    timeoutMsg: `count stayed "${await countText()}", expected "${text}"`,
  });
}
try {
  await new Promise((done) => setTimeout(done, 1500));
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4467,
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
  await ipc("register_sources", { paths: [originals] });
  await browser.waitUntil(
    async () => (await ipc("search_assets", { request: {} })).total === 6,
    { timeout: 30000 },
  );
  const all = (await ipc("search_assets", { request: {} })).items;
  for (const asset of all)
    await ipc("update_metadata", {
      ...asset,
      tags: asset.name.startsWith("Poster") ? "poster,print" : "sketch",
      rating: asset.name.includes("wide") ? 5 : 2,
    });
  await browser.refresh();
  await browser.$(".smart-folders").waitForDisplayed();

  // Create: name contains "poster" AND shape is not portrait.
  await browser.$('[aria-label="スマートフォルダを作成"]').click();
  const dialog = await browser.$(".smart-dialog");
  await dialog.waitForDisplayed();
  assert.equal(await countText(), "文字を入力してください");
  assert.equal(await dialog.$("button=フォルダの作成").isEnabled(), false);
  await dialog.$('[placeholder="スマートフォルダ名"]').setValue("横長ポスター");
  await dialog.$('[aria-label="条件の文字"]').setValue("POSTER");
  await waitCount("一致するファイル 3 件");
  await dialog.$(".rule-match [aria-label=\"条件を追加\"]").click();
  const second = (await dialog.$$(".rule-row"))[1];
  await second
    .$('[aria-label="条件の項目"]')
    .selectByAttribute("value", "shape");
  await second
    .$('[aria-label="条件の演算子"]')
    .selectByAttribute("value", "is_not");
  await second
    .$('[aria-label="条件の形状"]')
    .selectByAttribute("value", "portrait");
  await waitCount("一致するファイル 2 件");
  await browser.saveScreenshot(join(run, "dialog.png"));
  await dialog.$("button=フォルダの作成").click();
  await dialog.waitForExist({ reverse: true });
  await browser.waitUntil(
    async () =>
      (await tileNames()).join() === "Poster square.svg,Poster wide.svg",
    { timeout: 10000, timeoutMsg: "the new smart folder was not opened" },
  );
  const row = await browser.$(".smart-folders .collection-row");
  assert.equal(await row.$(".collection-title").getText(), "横長ポスター");
  await browser.waitUntil(
    async () => (await row.$(".folder-count").getText()) === "2",
  );
  const saved = (await ipc("collections")).find(
    (c) => c.name === "横長ポスター",
  );
  assert.deepEqual(saved.filter, {
    kind: "all",
    rules: [
      { kind: "name", op: "contains", value: "POSTER" },
      { kind: "not", rule: { kind: "shape", value: "portrait" } },
    ],
  });
  report.checks.push(
    "create from sidebar: incomplete rows block saving, live count, opens on save, sidebar count",
  );

  // Edit: switch to "any" with a tag rule; the saved rows reload as they were.
  await row.$('[aria-label="横長ポスターの条件を編集"]').click();
  await dialog.waitForDisplayed();
  assert.equal(
    await dialog.$('[aria-label="条件の文字"]').getValue(),
    "POSTER",
  );
  assert.equal((await dialog.$$(".rule-row")).length, 2);
  await (await dialog.$$('[aria-label="この条件を削除"]'))[1].click();
  await dialog
    .$('[aria-label="条件の項目"]')
    .selectByAttribute("value", "tags");
  await dialog
    .$('[aria-label="条件の演算子"]')
    .selectByAttribute("value", "none");
  await dialog.$('[aria-label="条件のタグ"]').setValue("poster");
  await browser.keys("Enter");
  assert.equal(await tokenText(), "poster×");
  await waitCount("一致するファイル 3 件");
  await dialog.$(".rule-match [aria-label=\"条件を追加\"]").click();
  const rating = (await dialog.$$(".rule-row"))[1];
  await rating
    .$('[aria-label="条件の項目"]')
    .selectByAttribute("value", "rating");
  await rating.$('[aria-label="評価"]').selectByAttribute("value", "5");
  await waitCount("一致するファイル 1 件");
  await dialog.$('[aria-label="条件の結合"]').selectByAttribute("value", "any");
  await waitCount("一致するファイル 4 件");
  await dialog.$("button=保存").click();
  await dialog.waitForExist({ reverse: true });
  await browser.waitUntil(async () => (await tileNames()).length === 4, {
    timeout: 10000,
  });
  assert.deepEqual(await tileNames(), [
    "Poster wide.svg",
    "Sketch square.svg",
    "Sketch tall.svg",
    "Sketch wide.svg",
  ]);
  await browser.waitUntil(
    async () => (await row.$(".folder-count").getText()) === "4",
  );
  report.checks.push(
    "edit: saved rows reload, tag chips, rating, any/all switch, list and count follow the new rules",
  );

  // Rules saved by the previous editor still open, and ordinary folders stay out of this section.
  await ipc("save_collection", {
    collection: {
      id: "",
      name: "旧形式",
      parent_id: null,
      filter: {
        kind: "all",
        rules: [
          { kind: "text", value: "" },
          { kind: "all", rules: [{ kind: "tag", value: "sketch" }] },
          { kind: "aspect_ratio", min: 1.5, max: 3 },
        ],
      },
    },
  });
  await ipc("save_collection", {
    collection: {
      id: "",
      name: "ふつうのフォルダ",
      parent_id: null,
      filter: null,
    },
  });
  await browser.refresh();
  await browser.$(".smart-folders").waitForDisplayed();
  await browser.waitUntil(
    async () =>
      (await browser.$$(".smart-folders .collection-row")).length === 2,
  );
  const titles = await browser
    .$$(".smart-folders .collection-title")
    .map((e) => e.getText());
  assert.deepEqual(titles.sort(), ["旧形式", "横長ポスター"].sort());
  await browser.$('[aria-label="旧形式の条件を編集"]').click();
  await dialog.waitForDisplayed();
  assert.equal((await dialog.$$(".rule-row")).length, 2);
  assert.equal(await tokenText(), "sketch×");
  assert.match(await dialog.$(".rule-note").getText(), /縦横比 1.5〜3/);
  await waitCount("一致するファイル 1 件");
  await dialog.$("button=保存").click();
  await dialog.waitForExist({ reverse: true });
  await browser.waitUntil(
    async () => (await tileNames()).join() === "Sketch wide.svg",
    { timeout: 10000 },
  );
  report.checks.push(
    "legacy rules open as rows, uneditable rule is kept, ordinary folders are listed separately",
  );
  await browser.saveScreenshot(join(run, "sidebar.png"));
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
