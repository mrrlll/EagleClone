import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";
const root = resolve(import.meta.dirname, "..");
const run = await mkdtemp(join(root, "target", "window-chrome-"));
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
let log = "",
  browser;
driver.stdout.on("data", (v) => (log += v));
driver.stderr.on("data", (v) => (log += v));
const report = { run, checks: [] };
async function state(command) {
  return browser
    .executeAsync(
      (command, done) =>
        window.__TAURI_INTERNALS__.invoke(command, { label: "main" }).then(
          (value) => done({ value }),
          (error) => done({ error: String(error) }),
        ),
      command,
    )
    .then((result) => {
      if (result.error) throw Error(result.error);
      return result.value;
    });
}
try {
  for (let attempt = 0; attempt < 100; attempt++) {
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
  assert.equal(await state("plugin:window|is_decorated"), false);
  const positions = await browser.execute(() =>
    [".sidebar-topbar", ".library-header", ".inspector-heading"].map(
      (selector) => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return { top: rect.top, height: rect.height };
      },
    ),
  );
  for (const position of positions) {
    assert.equal(position.top, 0);
    assert.equal(position.height, 40);
  }
  assert.equal(await browser.$('[aria-label="最小化"]').isEnabled(), true);
  assert.equal(
    await browser.$('[aria-label="ウィンドウを閉じる"]').isEnabled(),
    true,
  );
  assert.equal(
    await browser.$(".library-header").getAttribute("data-tauri-drag-region"),
    "deep",
  );
  assert.equal(
    await browser.$(".library-search").getAttribute("data-tauri-drag-region"),
    "false",
  );
  await browser.$('[aria-label="最大化"]').click();
  await browser.waitUntil(() => state("plugin:window|is_maximized"));
  await browser.$('[aria-label="元に戻す"]').waitForDisplayed();
  await browser.$('[aria-label="元に戻す"]').click();
  await browser.waitUntil(
    async () => !(await state("plugin:window|is_maximized")),
  );
  await browser.$('[aria-label="最大化"]').waitForDisplayed();
  await browser.$('[aria-label="画像を検索"]').setValue("検索操作");
  assert.equal(
    await browser.$('[aria-label="画像を検索"]').getValue(),
    "検索操作",
  );
  assert.deepEqual(
    await browser.$$("[role=alert]").map((e) => e.getText()),
    [],
  );
  await browser.saveScreenshot(join(run, "window-chrome.png"));
  report.checks.push(
    "native decorations disabled; three aligned 40px title regions; native maximize/restore and accessible controls; search stays interactive",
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
