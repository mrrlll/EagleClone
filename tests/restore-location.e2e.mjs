import { runFolder } from "./support/run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";
// The app reopens where it was last time: a folder, a collection, a sidebar
// view; and falls back sensibly when that place is gone.
const root = resolve(import.meta.dirname, ".."),
  run = await runFolder("restore-location-"),
  sources = join(run, "References");
await mkdir(join(sources, "Child", "Deeper"), { recursive: true });
const svg = (fill) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="240"><rect width="200" height="240" fill="${fill}"/></svg>`;
await writeFile(join(sources, "Top.svg"), svg("#a7bbba"));
await writeFile(join(sources, "Child", "Inner.svg"), svg("#bc9d8b"));
await writeFile(join(sources, "Child", "Deeper", "Deep.svg"), svg("#8d9baf"));
const report = { run, checks: [] };
let driver,
  browser,
  log = "";
async function start() {
  driver = spawn(
    join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
    ["--port", "4477", "--native-port", "4478", "--native-driver", join(root, "target/webdriver/msedgedriver.exe")],
    {
      windowsHide: true,
      env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: join(run, "library") },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  driver.stdout.on("data", (v) => (log += v));
  driver.stderr.on("data", (v) => (log += v));
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch("http://127.0.0.1:4477/status")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4477,
    logLevel: "error",
    connectionRetryCount: 0,
    connectionRetryTimeout: 30000,
    capabilities: { "tauri:options": { application: join(root, "target/debug/eagleclone.exe") } },
  });
  await browser.$("h1").waitForDisplayed({ timeout: 20000 });
}
async function stop() {
  await browser?.deleteSession().catch(() => {});
  browser = undefined;
  driver?.kill();
  await new Promise((r) => driver.once("exit", r));
}
async function restart() {
  // Let the last change reach storage before the window goes away.
  await browser.pause(300);
  await stop();
  await start();
}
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
const title = () => browser.$(".location-title strong").getText();
const heading = () => browser.$(".folder-content-heading").getText();
const tree = () => browser.$('[aria-label="参照フォルダ"]');
try {
  await start();
  const job = await ipc("register_sources", { paths: [sources] });
  await browser.waitUntil(
    async () => (await ipc("list_jobs")).find((j) => j.id === job)?.state === "completed",
    { timeout: 30000 },
  );
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 3);

  // A subfolder, shown with its own subfolders' contents.
  await tree().$("button*=References").click();
  await browser.$('[aria-label="Childを開く"]').doubleClick();
  await browser.waitUntil(async () => (await title()) === "Child");
  await browser.$(".subfolder-recursive").click();
  await browser.waitUntil(async () => (await heading()).includes("(2)"));
  await restart();
  await browser.waitUntil(async () => (await title()) === "Child", {
    timeoutMsg: "reopened in Child",
  });
  await browser.waitUntil(async () => (await heading()).includes("(2)"), {
    timeoutMsg: "with the subfolder contents, as before",
  });
  assert.ok(await tree().$("button*=Child").isExisting(), "tree expanded to Child");
  report.checks.push("reopens in the last folder, with its subfolder setting");

  // A collection.
  const create = await browser.$(".collection-create");
  await create.$("summary").click();
  await create.$('[aria-label="フォルダ名"]').setValue("Board");
  await create.$("button=作成").click();
  await browser.$(".collection-name*=Board").click();
  await browser.waitUntil(async () => (await title()) === "Board");
  await restart();
  await browser.waitUntil(async () => (await title()) === "Board", {
    timeoutMsg: "reopened in the collection",
  });
  report.checks.push("reopens in the last collection");

  // A deleted collection falls back to すべて.
  const board = (await ipc("collections")).find((c) => c.name === "Board");
  await ipc("delete_collection", { id: board.id });
  await restart();
  await browser.waitUntil(async () => (await title()) === "すべて", {
    timeoutMsg: "deleted collection falls back to すべて",
  });
  report.checks.push("a deleted collection falls back to すべて");

  // A sidebar view.
  await browser.$(".sidebar-views").$("button*=タグなし").click();
  await browser.waitUntil(async () => (await title()) === "タグなし");
  await restart();
  await browser.waitUntil(async () => (await title()) === "タグなし", {
    timeoutMsg: "reopened in タグなし",
  });
  report.checks.push("reopens in the last sidebar view");

  // A folder removed on disk falls back to its registered root.
  await tree().$("button*=References").click();
  await browser.$('[aria-label="Childを開く"]').doubleClick();
  await browser.waitUntil(async () => (await title()) === "Child");
  await stop();
  await rm(join(sources, "Child"), { recursive: true });
  await start();
  await browser.waitUntil(async () => (await title()) === "References", {
    timeoutMsg: "removed folder falls back to its registered root",
  });
  report.checks.push("a folder removed on disk falls back to its registered root");

  assert.deepEqual(await browser.$$("[role=alert]").map((e) => e.getText()), []);
  report.status = "passed";
  console.log(JSON.stringify(report));
} catch (error) {
  report.status = "failed";
  report.error = String(error);
  if (browser) await browser.saveScreenshot(join(run, "failure.png")).catch(() => {});
  throw error;
} finally {
  await writeFile(join(run, "report.json"), JSON.stringify(report, null, 2));
  await writeFile(join(run, "driver.log"), log);
  if (browser) await stop();
}
