import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  writeFile,
  stat,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { remote } from "webdriverio";
import { deflateSync } from "node:zlib";
const execute = promisify(execFile);
// Own, valid RGB fixture. Do not depend on an unverified copied PNG payload.
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const size = Buffer.alloc(4),
    checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, body, checksum]);
}
const header = Buffer.alloc(13);
header.writeUInt32BE(160, 0);
header.writeUInt32BE(120, 4);
header[8] = 8;
header[9] = 2;
const pixels = Buffer.alloc((160 * 3 + 1) * 120);
for (let y = 0; y < 120; y++)
  for (let x = 0; x < 160; x++) {
    const offset = y * 481 + 1 + x * 3;
    pixels[offset] = Math.round((x * 255) / 159);
    pixels[offset + 1] = Math.round((y * 255) / 119);
    pixels[offset + 2] = 160;
  }
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", header),
  chunk("IDAT", deflateSync(pixels)),
  chunk("IEND", Buffer.alloc(0)),
]);
test(
  "Edge collector: real download, Native Messaging, closed-app inbox and desktop import",
  { timeout: 180_000 },
  async () => {
    const root = resolve(import.meta.dirname, "..");
    const run = await mkdtemp(join(root, "target", "collector-browser-"));
    const data = join(run, "library");
    const env = { ...process.env, EAGLECLONE_TEST_DATA_DIR: data };
    const identity = JSON.parse(
      await readFile(join(root, "browser-extension", "identity.json"), "utf8"),
    );
    const origin = `chrome-extension://${identity.extensionId}/`;
    const script = join(root, "scripts", "install-collector.ps1");
    const setupArgs = [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
      "-HostExecutable",
      join(root, "target", "debug", "eagleclone-collector-host.exe"),
      "-ManifestDirectory",
      join(run, "native-registration"),
      "-ExtensionOrigin",
      origin,
    ];
    let installed = false;
    let browser, desktop, driver, tauri;
    let driverLog = "";
    let authed = 0;
    const server = createServer((request, response) => {
      if (request.url?.split("?")[0] === "/auth.png") {
        if (!request.headers.cookie?.includes("owned=fixture")) {
          response.writeHead(403);
          response.end("cookie required");
          return;
        }
        authed++;
        response.writeHead(200, { "Content-Type": "image/png" });
        response.end(png);
      } else {
        response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        response.end(
          '<!doctype html><title>収集の試験ページ😀</title><img src="/auth.png">',
        );
      }
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const site = `http://127.0.0.1:${server.address().port}`;
    try {
      await execute("powershell.exe", setupArgs, {
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      });
      installed = true;
      driver = spawn(
        join(root, "target", "webdriver", "msedgedriver.exe"),
        ["--port=9537"],
        { windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      driver.stdout.on("data", (v) => (driverLog += v));
      driver.stderr.on("data", (v) => (driverLog += v));
      for (let tries = 0; tries < 100; tries++) {
        try {
          if ((await fetch("http://127.0.0.1:9537/status")).ok) break;
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const downloads = join(run, "downloads");
      await mkdir(downloads);
      browser = await remote({
        hostname: "127.0.0.1",
        port: 9537,
        logLevel: "warn",
        connectionRetryCount: 0,
        connectionRetryTimeout: 30_000,
        capabilities: {
          browserName: "MicrosoftEdge",
          "ms:edgeOptions": {
            binary:
              "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
            args: [
              `--user-data-dir=${join(run, "edge-profile")}`,
              `--load-extension=${join(root, "target", "release", "browser-extension")}`,
              `--disable-extensions-except=${join(root, "target", "release", "browser-extension")}`,
              "--no-first-run",
              "--no-default-browser-check",
            ],
            prefs: {
              "download.default_directory": downloads,
              "download.prompt_for_download": false,
              "download.directory_upgrade": true,
            },
          },
        },
      });
      await browser.url(site);
      await browser.setCookies({
        name: "owned",
        value: "fixture",
        domain: "127.0.0.1",
        path: "/",
      });
      await browser.url(origin + "popup.html");
      await browser.$("#image-url").waitForDisplayed({ timeout: 15_000 });
      const status = await browser.executeAsync((done) => {
        chrome.runtime.sendNativeMessage(
          "local.eagleclone.collector",
          { command: "status" },
          (reply) => done({ reply, error: chrome.runtime.lastError?.message }),
        );
      });
      assert.equal(status.error, undefined, JSON.stringify(status));
      assert.equal(status.reply?.ok, true, JSON.stringify(status));
      assert.equal(
        status.reply?.isolated,
        true,
        "Require a private host environment before collecting files",
      );
      await browser.$("#image-url").setValue(site + "/auth.png");
      await browser.$('#url-form button[type="submit"]').click();
      await browser.waitUntil(
        async () =>
          (await browser.$("#history").getText()).includes("送信済み"),
        {
          timeout: 30_000,
          timeoutMsg: "Download/native delivery did not finish",
        },
      );
      const files = (await readdir(join(data, "collector-inbox"))).filter(
        (name) => name.endsWith(".json"),
      );
      assert.equal(files.length, 1);
      const envelope = JSON.parse(
        await readFile(join(data, "collector-inbox", files[0]), "utf8"),
      );
      assert.equal(envelope.request.image_url, site + "/auth.png");
      assert.deepEqual(await readFile(envelope.request.file_path), png);
      assert.ok(authed > 0, "Browser cookies must reach the requested image");
      await browser.saveScreenshot(join(run, "extension.png"));
      const repeat = await browser.executeAsync(
        (request, done) =>
          chrome.runtime.sendNativeMessage(
            "local.eagleclone.collector",
            { command: "collect", request },
            (reply) =>
              done({ reply, error: chrome.runtime.lastError?.message }),
          ),
        envelope.request,
      );
      assert.equal(repeat.reply?.ok, true, JSON.stringify(repeat));
      assert.equal(
        (await readdir(join(data, "collector-inbox"))).filter((name) =>
          name.endsWith(".json"),
        ).length,
        1,
      );
      // Native host unavailable: keep the completed file, then retry even after
      // its browser download-history entry has been erased. Own test profile only.
      await execute("powershell.exe", [...setupArgs, "-Uninstall"], {
        windowsHide: true,
      });
      installed = false;
      await browser.$("#image-url").setValue(site + "/auth.png?retry=1");
      await browser.$('#url-form button[type="submit"]').click();
      await browser.waitUntil(
        async () =>
          (await browser.$("#history").getText()).includes(
            "保存済みファイルをもう一度送る",
          ),
        { timeout: 15_000 },
      );
      const failed = await browser.executeAsync((done) => {
        chrome.storage.local.get(null).then((data) =>
          done(
            Object.entries(data)
              .filter(([key]) => key.startsWith("capture:"))
              .map(([, value]) => value)
              .find((value) => value.status === "failed"),
          ),
        );
      });
      assert.ok(
        failed?.filePath,
        "Completed capture must keep its verified file path",
      );
      assert.deepEqual(await readFile(failed.filePath), png);
      await browser.executeAsync(
        (downloadId, done) => chrome.downloads.erase({ id: downloadId }, done),
        failed.downloadId,
      );
      await execute("powershell.exe", setupArgs, { windowsHide: true });
      installed = true;
      await browser.$("button=保存済みファイルをもう一度送る").click();
      await browser.waitUntil(
        async () => await browser.executeAsync((id, done) => {
          chrome.storage.local.get("capture:" + id, (data) => done(data["capture:" + id]?.status === "sent"));
        }, failed.meta.id),
        { timeout: 15_000 },
      );
      assert.equal(
        (await readdir(join(data, "collector-inbox"))).filter((name) =>
          name.endsWith(".json"),
        ).length,
        2,
      );
      assert.deepEqual(await readFile(failed.filePath), png);
      let expected = 2;
      if (process.env.EAGLECLONE_COLLECTOR_MENU_PAUSE === "1") {
        await browser.url(site);
        await browser.$("img").waitForDisplayed();
        await browser.$("img").click({ button: "right" });
        console.log(`Collector native menu ready: ${run}`);
        await browser.waitUntil(
          async () =>
            (await readdir(join(data, "collector-inbox"))).filter((name) =>
              name.endsWith(".json"),
            ).length === 3,
          {
            timeout: 180_000,
            interval: 500,
            timeoutMsg: "Native image context menu was not selected",
          },
        );
        const envelopes = await Promise.all(
          (await readdir(join(data, "collector-inbox")))
            .filter((name) => name.endsWith(".json"))
            .map(async (name) =>
              JSON.parse(
                await readFile(join(data, "collector-inbox", name), "utf8"),
              ),
            ),
        );
        const context = envelopes.find(
          (item) =>
            item.request.id !== envelope.request.id &&
            item.request.id !== failed.meta.id,
        );
        assert.equal(context.request.page_url, site + "/");
        assert.equal(context.request.page_title, "収集の試験ページ😀");
        assert.deepEqual(await readFile(context.request.file_path), png);
        expected = 3;
      }
      await browser.deleteSession();
      browser = undefined;
      driver.kill();
      driver = undefined;
      if (process.env.EAGLECLONE_COLLECTOR_TRANSPORT_ONLY === "1") {
        console.log(`Collector transport artifacts: ${run}`);
        return;
      }
      tauri = spawn(
        process.env.TAURI_DRIVER ?? "tauri-driver",
        [
          "--port",
          "4445",
          "--native-port",
          "4446",
          "--native-driver",
          join(root, "target", "webdriver", "msedgedriver.exe"),
        ],
        { windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      tauri.stdout.on("data", (v) => (driverLog += v));
      tauri.stderr.on("data", (v) => (driverLog += v));
      for (let tries = 0; tries < 100; tries++) {
        try {
          if ((await fetch("http://127.0.0.1:4445/status")).ok) break;
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      desktop = await remote({
        hostname: "127.0.0.1",
        port: 4445,
        logLevel: "warn",
        connectionRetryCount: 0,
        connectionRetryTimeout: 30_000,
        capabilities: {
          "tauri:options": {
            application: resolve(
              process.env.EAGLECLONE_E2E_BINARY ??
                join(root, "target", "debug", "eagleclone.exe"),
            ),
          },
        },
      });
      assert.ok((await stat(join(data, "webview"))).isDirectory());
      await desktop.waitUntil(
        async () => (await desktop.$$(".tile img")).length === expected,
        {
          timeout: 30_000,
          timeoutMsg: "Closed-app capture did not import after startup",
        },
      );
      await desktop.$(".tile").click();
      await desktop.$(".capture-source").waitForDisplayed();
      assert.match(
        await desktop.$(".capture-source").getText(),
        /ブラウザーから収集/,
      );
      await desktop.$("button=ブラウザー収集").click();
      await desktop.$(".collector-dialog").waitForDisplayed();
      assert.match(
        await desktop.$(".collector-dialog").getText(),
        /参照登録済み/,
      );
      await desktop.saveScreenshot(join(run, "desktop-import.png"));
      assert.deepEqual(await readFile(envelope.request.file_path), png);
      console.log(`Collector browser artifacts: ${run}`);
    } catch (error) {
      try {
        if (browser)
          await browser.saveScreenshot(join(run, "browser-failure.png"));
        if (desktop)
          await desktop.saveScreenshot(join(run, "desktop-failure.png"));
      } catch {}
      throw error;
    } finally {
      if (browser)
        try {
          await browser.deleteSession();
        } catch {}
      if (desktop)
        try {
          await desktop.deleteSession();
        } catch {}
      driver?.kill();
      tauri?.kill();
      await new Promise((resolve) => server.close(resolve));
      if (installed)
        await execute("powershell.exe", [...setupArgs, "-Uninstall"], {
          windowsHide: true,
          maxBuffer: 1024 * 1024,
        });
      await writeFile(join(run, "driver.log"), driverLog);
    }
  },
);
