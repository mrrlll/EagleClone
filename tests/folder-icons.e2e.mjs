import { runFolder } from "./support/run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";
const root = resolve(import.meta.dirname, ".."),
  run = await runFolder("folder-icons-"),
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
  await browser.$('[aria-label="参照フォルダ"]').$('button*=References').click({button:'right'});await menu().waitForDisplayed();
  await menu().$('button*=フォルダアイコン・カラー').click();
  await browser.$('.appearance-picker').waitForDisplayed();
  await browser.$('[aria-label="アイコン star"]').click();
  await browser.$('[aria-label="色 #f06d6d"]').click();
  await browser.$('.appearance-picker').$('button=適用').click();
  await browser.waitUntil(async()=> (await browser.$('[aria-label="参照フォルダ"]').$('button*=References').$('svg').getAttribute('style')).includes('rgb(240, 109, 109)'));
  // Subfolders: the checkbox (on by default) makes them look the same, and
  // their own appearances give way; off, the folder alone changes.
  const tree = () => browser.$('[aria-label="参照フォルダ"]');
  const color = async (name) =>
    (await tree().$(`button*=${name}`).$('svg').getAttribute('style')) ?? '';
  const picker = async (name) => {
    await tree().$(`button*=${name}`).click({ button: 'right' });
    await menu().waitForDisplayed();
    await menu().$('button*=フォルダアイコン・カラー').click();
    await browser.$('.appearance-picker').waitForDisplayed();
  };
  const subfolders = () =>
    browser.$('.appearance-picker').$('.appearance-subfolders input');
  const applyPicker = async () => {
    await browser.$('.appearance-picker').$('button=適用').click();
    await browser.$('.appearance-picker').waitForExist({ reverse: true });
  };
  await tree().$('button*=References').click();
  await tree().$('button*=Child').waitForDisplayed();
  assert.match(await color('Child'), /rgb\(240, 109, 109\)/, 'the subfolder follows');
  // A subfolder set on its own only.
  await picker('Child');
  assert.equal(await subfolders().isSelected(), true, 'on by default');
  await browser.$('[aria-label="色 #6baee8"]').click();
  await subfolders().click();
  await applyPicker();
  await browser.waitUntil(async () => /rgb\(107, 174, 232\)/.test(await color('Child')));
  // The parent again with subfolders on: the subfolder's own goes.
  await picker('References');
  await applyPicker();
  await browser.waitUntil(async () => /rgb\(240, 109, 109\)/.test(await color('Child')));
  // The parent for itself only: the subfolder is plain again.
  await picker('References');
  await subfolders().click();
  await applyPicker();
  await browser.waitUntil(async () => !(await color('Child')).includes('rgb'));
  assert.match(await color('References'), /rgb\(240, 109, 109\)/);
  report.checks.push('parent folder icon/color: subfolders follow with the checkbox (on by default), their own settings give way; off, the parent alone');
  await browser.$('[aria-label="参照フォルダ"]').$('button*=References').click({button:'right'});await menu().waitForDisplayed();
  await menu().$('button*=フォルダアイコン・カラー').click();
  await browser.$('.appearance-picker').$('button=絵文字').click();
  await browser.$('.EmojiPickerReact').waitForDisplayed();
  await browser.saveScreenshot(join(run,'icon-picker.png'));
  report.checks.push('folder SVG icon/color apply and emoji-library picker opens');
  await browser.$('.appearance-picker').$('button=キャンセル').click();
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
