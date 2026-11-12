import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  stat,
  readdir,
  rename,
} from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { remote } from "webdriverio";
function png(width, height) {
  function chunk(type, bytes) {
    const data = Buffer.concat([Buffer.from(type), bytes]);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let i = 0; i < 8; i++)
        crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    const head = Buffer.alloc(4),
      tail = Buffer.alloc(4);
    head.writeUInt32BE(bytes.length);
    tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([head, data, tail]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = y * (width * 4 + 1) + 1 + x * 4;
      pixels.set(
        [
          Math.round((x / width) * 255),
          Math.round((y / height) * 255),
          170,
          x < width / 3 ? 100 : 255,
        ],
        offset,
      );
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
// Real Rust state/save/recovery/indexing and real WebView2 UI. Only clipboard
// input is a test-only file adapter; only native save-dialog selection is stubbed.
// This never reads or changes the interactive user's clipboard.
test(
  "Clipboard capture UI preserves its snapshot, handles cancel/collision and saves a new reference",
  { timeout: 120_000 },
  async () => {
    const root = resolve(import.meta.dirname, "..");
    const run = await mkdtemp(join(root, "target", "e2e-clipboard-"));
    const data = join(run, "library");
    await mkdir(data);
    const fixture = join(data, "clipboard-fixture.png");
    const original = png(160, 120);
    await writeFile(fixture, original);
    const target = join(run, "貼り付け画像😀.png");
    const collision = join(run, "existing.png");
    await writeFile(collision, "existing original");
    const driver = spawn(
      process.env.TAURI_DRIVER ?? "tauri-driver",
      [
        "--port",
        "4445",
        "--native-port",
        "4446",
        "--native-driver",
        process.env.EDGE_DRIVER ??
          join(root, "target/webdriver/msedgedriver.exe"),
      ],
      {
        windowsHide: true,
        env: {
          ...process.env,
          EAGLECLONE_TEST_DATA_DIR: data,
          EAGLECLONE_TEST_CLIPBOARD_PNG: fixture,
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let log = "",
      browser, db;
    driver.stdout.on("data", (v) => (log += v));
    driver.stderr.on("data", (v) => (log += v));
    try {
      for (let tries = 0; tries < 100; tries++) {
        try {
          if ((await fetch("http://127.0.0.1:4445/status")).ok) break;
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
      browser = await remote({
        hostname: "127.0.0.1",
        port: 4445,
        logLevel: "warn",
        connectionRetryCount: 0,
        connectionRetryTimeout: 30_000,
        capabilities: {
          "tauri:options": {
            application: resolve(
              process.env.EAGLECLONE_E2E_BINARY ??
                join(root, "target/debug/eagleclone.exe"),
            ),
          },
        },
      });
      assert.ok((await stat(join(data, "webview"))).isDirectory());
      // Optional CSS-only live reload for visual QA against the same compiled
      // stylesheet that the next normal build embeds. IPC and Rust stay real.
      if (process.env.EAGLECLONE_E2E_STYLESHEET) {
        const css = await readFile(process.env.EAGLECLONE_E2E_STYLESHEET, "utf8");
        await browser.execute((css) => { const style = document.createElement("style"); style.textContent = css; document.head.append(style); }, css);
      }
      if (!(await browser.$(".library-tools").getAttribute("open"))) await browser.$(".library-tools summary").click();
      await browser.$("button=画像を貼り付け").click();
      const dialog = await browser.$(".clipboard-dialog");
      await dialog.waitForDisplayed();
      await browser.waitUntil(
        async () => /160 × 120 px/.test(await dialog.getText()),
        { timeout: 15_000 },
      );
      const choice = join(data, "clipboard-save-choice.txt");
      await writeFile(choice, "");
      await dialog.$("button=PNGの保存先を選ぶ").click();
      await browser.waitUntil(
        async () => !(await dialog.getText()).includes("処理しています"),
      );
      assert.match(await dialog.getText(), /160 × 120 px/);
      await writeFile(choice, collision);
      await dialog.$("button=PNGの保存先を選ぶ").click();
      await browser.waitUntil(async () =>
        (await dialog.getText()).includes("同名のファイル"),
      );
      assert.equal(await readFile(collision, "utf8"), "existing original");
      // The clipboard provider changes after preparation, just as text/file-dialog
      // interactions could replace the OS clipboard. The saved snapshot stays 160x120.
      await writeFile(fixture, png(90, 70));
      await writeFile(choice, target);
      await dialog.$("button=PNGの保存先を選ぶ").click();
      await browser.waitUntil(
        async () =>
          (await dialog.getText()).includes("保存して参照登録しました"),
        { timeout: 15_000 },
      );
      const saved = await readFile(target);
      assert.equal(saved.readUInt32BE(16), 160);
      assert.equal(saved.readUInt32BE(20), 120);
      await browser.saveScreenshot(join(run, "clipboard-saved.png"));
      await dialog.$("button=閉じる").click();
      await browser.waitUntil(
        async () => (await browser.$$(".tile img")).length === 1,
        { timeout: 15_000 },
      );
      await browser.$(".tile").click();
      assert.match(await browser.$(".tile").getText(), /160 × 120/);
      await browser.$(".tile").doubleClick();
      await browser.waitUntil(
        async () =>
          browser.execute(() =>
            [...document.querySelectorAll('[role="dialog"] img')].some(
              (image) =>
                image.complete &&
                image.naturalWidth === 160 &&
                image.naturalHeight === 120,
            ),
          ),
        { timeout: 10_000 },
      );
      await browser.saveScreenshot(join(run, "clipboard-preview.png"));
      assert.deepEqual(await readFile(target), saved);
      await browser.keys("\uE00C");
      if (!(await browser.$(".library-tools").getAttribute("open"))) await browser.$(".library-tools summary").click();
      await browser.$("button=画像を貼り付け").click();
      const recoveryDialog = await browser.$(".clipboard-dialog");
      await browser.waitUntil(
        async () => /90 × 70 px/.test(await recoveryDialog.getText()),
        { timeout: 15_000 },
      );
      await recoveryDialog.$("summary").click();
      db = new DatabaseSync(join(data, "catalog.sqlite"));
      db.exec("PRAGMA busy_timeout=5000");
      const failInsert = () =>
        db.exec(
          "CREATE TRIGGER capture_e2e_failure BEFORE INSERT ON assets WHEN NEW.path LIKE '%interrupted.png' OR NEW.path LIKE '%legacy.png' BEGIN SELECT RAISE(ABORT,'fixture capture interruption'); END;",
        );
      const resumeInsert = () => db.exec("DROP TRIGGER capture_e2e_failure");
      const interrupted = join(run, "interrupted.png");
      failInsert();
      await writeFile(choice, interrupted);
      await recoveryDialog.$("button=PNGの保存先を選ぶ").click();
      await browser.waitUntil(
        async () => (await recoveryDialog.$$(".capture-record")).length === 1 && (await recoveryDialog.$(".capture-record").getText()).includes("interrupted.png"),
        { timeout: 10_000 },
      );
      resumeInsert();
      const moved = join(run, "外部で改名した画像.png");
      await rename(interrupted, moved);
      const movedBytes = await readFile(moved);
      await browser.waitUntil(
        async () => (await recoveryDialog.$$(".capture-record")).length === 1,
        { timeout: 10_000 },
      );
      await recoveryDialog.$("button=この取り込みを再試行").click();
      await browser.waitUntil(
        async () => (await recoveryDialog.$$(".capture-record")).length === 0,
        { timeout: 10_000 },
      );
      assert.deepEqual(await readFile(moved), movedBytes);
      await assert.rejects(stat(interrupted), { code: "ENOENT" });
      // An old, unpublished hard-link receipt cannot be republished silently.
      const legacy = join(run, "legacy.png");
      failInsert();
      await writeFile(choice, legacy);
      await recoveryDialog.$("button=PNGの保存先を選ぶ").click();
      await browser.waitUntil(
        async () => (await recoveryDialog.$$(".capture-record")).length === 1 && (await recoveryDialog.$(".capture-record").getText()).includes("legacy.png"),
        { timeout: 10_000 },
      );
      resumeInsert();
      const inbox = join(data, "capture-inbox");
      const receiptName = (await readdir(inbox)).find((name) =>
        name.endsWith(".json"),
      );
      const receiptPath = join(inbox, receiptName);
      const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      await rename(legacy, join(run, `.eagleclone-${receipt.id}.png.partial`));
      delete receipt.atomic_publish;
      await writeFile(receiptPath, JSON.stringify(receipt));
      await browser.waitUntil(
        async () => (await recoveryDialog.getText()).includes("旧形式の記録"),
        { timeout: 10_000 },
      );
      assert.equal(
        await recoveryDialog.$("button=この取り込みを再試行").isEnabled(),
        false,
      );
      assert.equal(await recoveryDialog.$(".capture-record label").getCSSProperty("flex-direction").then(value => value.value), "row");
      await browser.saveScreenshot(join(run, "clipboard-legacy-confirm.png"));
      await recoveryDialog.$('.capture-record input[type="checkbox"]').click();
      await recoveryDialog.$("button=この取り込みを再試行").click();
      await browser.waitUntil(
        async () => (await recoveryDialog.$$(".capture-record")).length === 0,
        { timeout: 10_000 },
      );
      const legacyBytes = await readFile(legacy);
      await writeFile(join(inbox, "broken.json"), "malformed receipt");
      await browser.waitUntil(
        async () => (await recoveryDialog.$$(".capture-record")).length === 1,
        { timeout: 10_000 },
      );
      await recoveryDialog.$("button=予定を解除（画像は保持）").click();
      await browser.waitUntil(
        async () => (await recoveryDialog.$$(".capture-record")).length === 0,
        { timeout: 10_000 },
      );
      assert.deepEqual(await readFile(target), saved);
      assert.deepEqual(await readFile(moved), movedBytes);
      assert.deepEqual(await readFile(legacy), legacyBytes);
      db.close();
      db = undefined;
      console.log(`Clipboard UI artifacts: ${run}`);
    } catch (error) {
      try {
        if (browser) await browser.saveScreenshot(join(run, "failure.png"));
      } catch {}
      throw error;
    } finally {
      db?.close();
      if (browser)
        try {
          await browser.deleteSession();
        } catch {}
      driver.kill();
      await writeFile(join(run, "driver.log"), log);
    }
  },
);
