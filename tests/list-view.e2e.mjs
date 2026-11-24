import { runFolder } from "./support/run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";
const root = resolve(import.meta.dirname, ".."),
  run = await runFolder("list-view-"),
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
  await browser.$('[aria-label="表示と並べ替え"]').click();
  await browser.$('[aria-label="リスト"]').click();
  await browser.$('[aria-label="表示と並べ替え"]').click();
  await browser.$('.asset-list-header').waitForDisplayed();
  assert.equal((await browser.$$('.asset-list')).length,4);
  const dimensions=await browser.execute(()=>[...document.querySelectorAll('.asset-list')].map(row=>row.getBoundingClientRect().height));
  assert.ok(dimensions.every(height=>height===40));
  assert.equal(await browser.$('.list-extension').getText(),'svg');
  assert.deepEqual(
    await browser.$$(".list-size").map((size) => size.getText()),
    [...originals.values()].map((bytes) => `${bytes.length} バイト`),
  );
  assert.ok((await browser.$('.list-added').getText()).includes('/'));
  await browser.$('.asset-list').click();
  await browser.saveScreenshot(join(run,'list-view.png'));
  await browser.$('.asset-list-header').$('button*=ファイルサイズ').click();
  await browser.waitUntil(async()=> (await browser.$('.asset-list-header').getText()).includes('↑'));
  report.checks.push('40px list rows, aligned metadata columns, real registration dates and sortable headers');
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
