import { runFolder } from "./support/run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";

// Filter bar and continuous scrolling in an isolated real WebView2 app, using
// generated files only.
const root = resolve(import.meta.dirname, "..");
const run = await runFolder("filter-bar-");
const data = join(run, "library");
const posters = join(run, "Posters");
const many = join(run, "Many");
await mkdir(posters);
await mkdir(many);
await mkdir(data);
const svg = (width, height) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#7d8f8a"/></svg>`;
for (const [name, width, height] of [
  ["Poster wide", 400, 200],
  ["Poster tall", 200, 400],
  ["Poster square", 300, 300],
  ["Sketch wide", 400, 200],
  ["Sketch tall", 200, 400],
  ["Sketch square", 300, 300],
])
  await writeFile(join(posters, `${name}.svg`), svg(width, height));
// More than two 256-file pages, named to sort after the posters.
const manyCount = 600;
for (let i = 0; i < manyCount; i++)
  await writeFile(
    join(many, `zz ${String(i).padStart(4, "0")}.svg`),
    svg(40, 40),
  );
const lastName = `zz ${String(manyCount - 1).padStart(4, "0")}.svg`;

const driver = spawn(
  join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
  [
    "--port",
    "4497",
    "--native-port",
    "4498",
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
async function waitTiles(names, message) {
  await browser.waitUntil(
    async () => (await tileNames()).join("|") === names.join("|"),
    {
      timeout: 10000,
      timeoutMsg: `${message}: got ${(await tileNames()).join("|")}`,
    },
  );
}
async function pill(label) {
  for (const button of await browser.$$(".filter-pill > button[aria-haspopup]"))
    if ((await button.$("span").getText()) === label) return button;
  throw Error(`no filter pill ${label}`);
}
try {
  await new Promise((done) => setTimeout(done, 1500));
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4497,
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
  await ipc("register_sources", { paths: [posters] });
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
  await waitTiles(
    [
      "Poster square.svg",
      "Poster tall.svg",
      "Poster wide.svg",
      "Sketch square.svg",
      "Sketch tall.svg",
      "Sketch wide.svg",
    ],
    "initial list",
  );

  // Shape pill: opening it applies its default, changing the value refilters.
  await browser.$('[aria-label="絞り込み"]').click();
  await browser.$(".filter-bar").waitForDisplayed();
  await (await pill("形")).click();
  await browser.$(".filter-popover").waitForDisplayed();
  await waitTiles(["Poster wide.svg", "Sketch wide.svg"], "landscape");
  await browser
    .$('.filter-popover [aria-label="条件の形状"]')
    .selectByAttribute("value", "portrait");
  await waitTiles(["Poster tall.svg", "Sketch tall.svg"], "portrait");
  assert.match(await (await pill("形")).getText(), /縦長/);
  await browser.keys("Escape");
  await browser.$(".filter-popover").waitForExist({ reverse: true });

  // Tag pill combines with the shape pill (AND).
  await (await pill("タグ")).click();
  await browser.$('.filter-popover [aria-label="条件のタグ"]').setValue("poster");
  await browser.keys("Enter");
  await waitTiles(["Poster tall.svg"], "portrait and poster");
  await browser.keys("Escape");
  assert.match(await (await pill("タグ")).getText(), /poster/);
  await browser.$('[aria-label="タグの条件を外す"]').click();
  await waitTiles(["Poster tall.svg", "Sketch tall.svg"], "tag removed");

  // Closing an incomplete condition removes it instead of leaving a dead pill.
  await (await pill("タグ")).click();
  await browser.$(".filter-popover").waitForDisplayed();
  await browser.keys("Escape");
  await browser.$(".filter-popover").waitForExist({ reverse: true });
  const activeLabels = await browser
    .$$(".filter-pill.active > button[aria-haspopup] > span")
    .map((e) => e.getText());
  assert.deepEqual(activeLabels, ["形"]);
  report.checks.push(
    "shape and tag pills filter together, show their value, clear individually; incomplete pills are dropped",
  );

  // Save the bar's conditions as a smart folder.
  await browser.$("button=スマートフォルダとして保存").click();
  const dialog = await browser.$(".smart-dialog");
  await dialog.waitForDisplayed();
  assert.equal((await dialog.$$(".rule-row")).length, 1);
  assert.equal(
    await dialog.$('[aria-label="条件の項目"]').getValue(),
    "shape",
  );
  await dialog.$('[placeholder="スマートフォルダ名"]').setValue("縦長");
  await browser.waitUntil(
    async () => (await dialog.$(".smart-count").getText()) === "一致するファイル 2 件",
  );
  await dialog.$("button=フォルダの作成").click();
  await dialog.waitForExist({ reverse: true });
  await browser.waitUntil(async () =>
    (
      await browser
        .$$(".smart-folders .collection-title")
        .map((e) => e.getText())
    ).includes("縦長"),
  );
  await browser.$("button=すべて解除").click();
  assert.equal((await browser.$$(".filter-pill.active")).length, 0);
  report.checks.push("save the bar as a smart folder, clear all");

  // Continuous scrolling past the first 256 results.
  await ipc("register_sources", { paths: [many] });
  await browser.waitUntil(
    async () =>
      (await ipc("search_assets", { request: {} })).total === manyCount + 6,
    { timeout: 60000 },
  );
  await browser.$(".sidebar-views .nav-row").click();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title small").getText()) ===
      String(manyCount + 6),
    { timeout: 15000 },
  );
  // Paging buttons are gone; more results load as the list scrolls.
  assert.equal(await browser.$$("button=次へ").length, 0);
  await browser.waitUntil(
    async () => {
      await browser.execute(() => {
        const canvas = document.querySelector(".canvas");
        canvas.scrollTop = canvas.scrollHeight;
      });
      return (await tileNames()).includes(lastName);
    },
    {
      timeout: 30000,
      interval: 300,
      timeoutMsg: "scrolling to the bottom never reached the last file",
    },
  );
  report.checks.push("scrolling loads further pages until the last file");

  // Keyboard: Ctrl+Home then Ctrl+End crosses every page.
  await browser.execute(() => {
    document.querySelector(".canvas").scrollTop = 0;
  });
  await (await browser.$$(".tile"))[0].click();
  await browser.keys(["Control", "End"]);
  await browser.waitUntil(
    () =>
      browser.execute(
        () =>
          document.activeElement?.querySelector(".filename")?.textContent,
      ).then((name) => name === lastName),
    { timeout: 15000, timeoutMsg: "Ctrl+End did not focus the last file" },
  );
  await browser.keys(["Control", "Home"]);
  await browser.waitUntil(() =>
    browser
      .execute(
        () =>
          document.activeElement?.querySelector(".filename")?.textContent,
      )
      .then((name) => name === "Poster square.svg"),
  );
  report.checks.push("Ctrl+End and Ctrl+Home move across loaded pages");
  await browser.saveScreenshot(join(run, "filter-bar.png"));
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
