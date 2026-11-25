// Real Edge + the packaged extension + the Native Messaging host + the app.
// Covers: choosing a folder and tags in the popup, saving without a folder
// (「インポート」), batch save with size filtering and the larger original
// behind a thumbnail, area and full-page screenshots, Alt + right-click and
// the drag dock, the retry after the host was missing, and on the desktop:
// files moved to the collector folder with their folders and tags applied.
import { root, waitForDriver, withApp } from "./support/app.mjs";
import { ports } from "./support/ports.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { createServer } from "node:http";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  writeFile,
  stat,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { remote } from "webdriverio";
import { deflateSync } from "node:zlib";
const execute = promisify(execFile);
// Own, valid RGB fixtures. Do not depend on an unverified copied PNG payload.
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
function image(width, height, blue) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const row = width * 3 + 1;
  const pixels = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = y * row + 1 + x * 3;
      pixels[offset] = Math.round((x * 255) / Math.max(1, width - 1));
      pixels[offset + 1] = Math.round((y * 255) / Math.max(1, height - 1));
      pixels[offset + 2] = blue;
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const size = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];
/** Paths as the app keeps them (`\?\C:\…`), without the long-path prefix. */
const bare = (path) => path.replace(/^\\\\\?\\/, "");
const png = image(160, 120, 160);
const images = {
  "/auth.png": png,
  "/plain.png": image(150, 110, 40),
  "/small.png": image(40, 40, 90),
  "/thumb.png": image(120, 90, 200),
  "/full.png": image(640, 480, 220),
};
const page = `<!doctype html><title>収集の試験ページ😀</title>
<style>
  body { margin: 0; font: 16px sans-serif; }
  header { position: fixed; top: 0; left: 0; right: 0; height: 36px; background: #a44; }
  main { padding: 60px 20px; height: 2600px; background: linear-gradient(#fff, #cde); }
  img { display: block; margin: 0 0 16px; }
</style>
<header>固定の見出し</header>
<main>
  <img id="auth" src="/auth.png" alt="認証つき">
  <img id="small" src="/small.png" alt="小さい">
  <a href="/full.png"><img id="thumb" src="/thumb.png" alt="サムネイル"></a>
</main>`;

test(
  "Edge collector: folders and tags, Import, batch, screenshots, Alt-click, dock, retry and desktop import",
  { timeout: 300_000 },
  async () => {
    await withApp(
      "collector-browser",
      {
        register: false,
        binary: process.env.EAGLECLONE_E2E_BINARY,
        autoOpen: false,
        ready: "#root",
      },
      async (app) => {
        const { run, data, ipc } = app;
        // The app's default collector folder while testing (see main.rs).
        const collected = join(run, "Collected");
        const env = { ...process.env, EAGLECLONE_TEST_DATA_DIR: data };
        const identity = JSON.parse(
          await readFile(
            join(root, "browser-extension", "identity.json"),
            "utf8",
          ),
        );
        const origin = `chrome-extension://${identity.extensionId}/`;
        // A copy of the packaged extension for this run only: its panels use an
        // open shadow root so WebDriver can reach them, and it holds the host
        // access the options page would ask for (the drag dock, Alt + click).
        const extension = join(run, "extension");
        await cp(
          join(root, "target", "release", "browser-extension"),
          extension,
          {
            recursive: true,
          },
        );
        const manifest = JSON.parse(
          await readFile(join(extension, "manifest.json"), "utf8"),
        );
        manifest.version_name = "e2e";
        manifest.host_permissions = ["<all_urls>"];
        await writeFile(
          join(extension, "manifest.json"),
          JSON.stringify(manifest, null, 2),
        );
        // Use a registry name unique to this run. Uninstalling it must make the
        // host unreachable even when the user already has the collector installed.
        const hostName = `local.eagleclone.collector_test_${randomUUID().replaceAll("-", "")}`;
        const backgroundFile = join(
          extension,
          manifest.background.service_worker,
        );
        const background = await readFile(backgroundFile, "utf8");
        const packagedHost = '"local.eagleclone.collector"';
        assert.equal(
          background.split(packagedHost).length,
          2,
          "Packaged host name",
        );
        await writeFile(
          backgroundFile,
          background.replace(packagedHost, JSON.stringify(hostName)),
        );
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
          "-HostName",
          hostName,
        ];
        let installed = false;
        let browser, desktop, driver;
        let driverLog = "";
        let authed = 0;
        const server = createServer((request, response) => {
          const path = request.url?.split("?")[0] ?? "/";
          if (
            path === "/auth.png" &&
            !request.headers.cookie?.includes("owned=fixture")
          ) {
            response.writeHead(403);
            response.end("cookie required");
            return;
          }
          if (images[path]) {
            if (path === "/auth.png") authed++;
            response.writeHead(200, { "Content-Type": "image/png" });
            response.end(images[path]);
            return;
          }
          response.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
          });
          response.end(page);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const site = `http://127.0.0.1:${server.address().port}`;
        const inbox = async () =>
          Promise.all(
            (await readdir(join(data, "collector-inbox")).catch(() => []))
              .filter((name) => name.endsWith(".json"))
              .map(async (name) =>
                JSON.parse(
                  await readFile(join(data, "collector-inbox", name), "utf8"),
                ),
              ),
          );
        const waitInbox = (count, message) =>
          browser.waitUntil(async () => (await inbox()).length === count, {
            timeout: 30_000,
            interval: 250,
            timeoutMsg: message,
          });
        async function startDesktop() {
          desktop = await app.open();
        }
        async function stopDesktop() {
          await app.close();
          desktop = undefined;
          // Let the app close its database before the host or a new app opens it.
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        const inExtension = async (fn, ...args) => {
          await browser.switchToWindow(popupWindow);
          return browser.executeAsync(fn, ...args);
        };
        /** A button in the page's EagleClone panels, by its text. */
        async function panelButton(text) {
          let found;
          await browser.waitUntil(
            async () => {
              for (const button of await browser.$$(">>>.ec-root button"))
                if ((await button.getText()).trim().startsWith(text)) {
                  found = button;
                  return true;
                }
              return false;
            },
            { timeout: 10_000, timeoutMsg: `No panel button ${text}` },
          );
          return found;
        }
        // The page is brought to the front first: screenshots take what the
        // window shows.
        const start = async (tabId, mode) => {
          const result = await inExtension(
            (tabId, mode, done) =>
              chrome.tabs
                .update(tabId, { active: true })
                .then(() =>
                  chrome.runtime.sendMessage({ type: "start", tabId, mode }),
                )
                .then(done, (error) => done({ error: String(error) })),
            tabId,
            mode,
          );
          await browser.switchToWindow(siteWindow);
          return result;
        };
        let popupWindow, siteWindow;
        try {
          // 1. A folder in a library that is closed while the browser collects.
          await startDesktop();
          const folder = await ipc("save_collection", {
            collection: {
              id: "",
              name: "参考資料",
              parent_id: null,
              filter: null,
            },
          });
          assert.equal(bare(await ipc("collector_folder")), collected);
          await stopDesktop();

          await execute("powershell.exe", setupArgs, {
            windowsHide: true,
            maxBuffer: 1024 * 1024,
          });
          installed = true;
          driver = spawn(
            join(root, "target", "webdriver", "msedgedriver.exe"),
            [`--port=${ports.collectorEdge}`],
            { windowsHide: true, env, stdio: ["ignore", "pipe", "pipe"] },
          );
          driver.stdout.on("data", (v) => (driverLog += v));
          driver.stderr.on("data", (v) => (driverLog += v));
          await waitForDriver(ports.collectorEdge);
          const downloads = join(run, "downloads");
          await mkdir(downloads);
          browser = await remote({
            hostname: "127.0.0.1",
            port: ports.collectorEdge,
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
                  `--load-extension=${extension}`,
                  `--disable-extensions-except=${extension}`,
                  "--no-first-run",
                  "--no-default-browser-check",
                  "--window-size=1200,900",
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
          await browser.url(site);
          siteWindow = await browser.getWindowHandle();
          // The popup as a page in its own tab.
          popupWindow = (await browser.createWindow("tab")).handle;
          await browser.switchToWindow(popupWindow);
          await browser.url(origin + "popup.html");
          await browser.$("#image-url").waitForDisplayed({ timeout: 15_000 });
          const status = await browser.executeAsync((hostName, done) => {
            chrome.runtime.sendNativeMessage(
              hostName,
              { command: "status" },
              (reply) =>
                done({ reply, error: chrome.runtime.lastError?.message }),
            );
          }, hostName);
          assert.equal(status.error, undefined, JSON.stringify(status));
          assert.equal(status.reply?.ok, true, JSON.stringify(status));
          assert.equal(
            status.reply?.isolated,
            true,
            "Require a private host environment before collecting files",
          );
          await browser.waitUntil(
            async () =>
              (await browser.$("#connection").getText()).includes(
                "保存できます",
              ),
            { timeout: 15_000 },
          );

          // 2. The host lists the closed library's folders; pick one and a tag.
          const option = browser.$('[role="option"]*=参考資料');
          await option.waitForDisplayed({ timeout: 15_000 });
          await option.click();
          await browser
            .$('input[aria-label="タグを追加"]')
            .setValue("ブラウザー");
          await browser.keys("Enter");
          await browser.waitUntil(
            async () =>
              (await browser.$("#target").getText()).includes("#ブラウザー"),
            { timeout: 5_000 },
          );
          const settings = await browser.executeAsync((done) =>
            chrome.storage.local.get("settings").then((d) => done(d.settings)),
          );
          assert.deepEqual(settings.target, {
            folders: [folder.id],
            tags: ["ブラウザー"],
          });
          await browser.$("#image-url").setValue(site + "/auth.png");
          await browser.$('#url-form button[type="submit"]').click();
          await browser.waitUntil(
            async () =>
              (await browser.$("#history").getText()).includes(
                "送信済み · 参考資料・#ブラウザー",
              ),
            {
              timeout: 30_000,
              timeoutMsg: "Download/native delivery did not finish",
            },
          );
          await waitInbox(1, "The first capture did not reach the inbox");
          const [envelope] = await inbox();
          assert.equal(envelope.request.image_url, site + "/auth.png");
          assert.deepEqual(envelope.request.folders, [folder.id]);
          assert.deepEqual(envelope.request.tags, ["ブラウザー"]);
          assert.deepEqual(await readFile(envelope.request.file_path), png);
          assert.ok(
            authed > 0,
            "Browser cookies must reach the requested image",
          );
          await browser.saveScreenshot(join(run, "extension.png"));
          // The same request twice is one capture.
          const repeat = await browser.executeAsync(
            (hostName, request, done) =>
              chrome.runtime.sendNativeMessage(
                hostName,
                { command: "collect", request },
                (reply) =>
                  done({ reply, error: chrome.runtime.lastError?.message }),
              ),
            hostName,
            envelope.request,
          );
          assert.equal(repeat.reply?.ok, true, JSON.stringify(repeat));
          assert.equal((await inbox()).length, 1);

          // 3. Without a folder the capture goes to 「インポート」.
          await browser.$('button[aria-label="参考資料を外す"]').click();
          await browser
            .$('button[aria-label="タグ ブラウザー を外す"]')
            .click();
          await browser.waitUntil(
            async () =>
              (await browser.$("#target").getText()).includes(
                "インポート（フォルダなし）",
              ),
            { timeout: 5_000 },
          );
          await browser.$("#image-url").setValue(site + "/plain.png");
          await browser.$('#url-form button[type="submit"]').click();
          await waitInbox(2, "The capture without a folder was not sent");
          const plain = (await inbox()).find(
            (e) => e.request.image_url === site + "/plain.png",
          );
          assert.deepEqual(plain.request.folders, []);
          assert.deepEqual(plain.request.tags, []);
          await browser.waitUntil(
            async () =>
              (await browser.$("#history").getText()).includes(
                "送信済み · インポート",
              ),
            { timeout: 10_000 },
          );

          // 4. Native host unavailable: keep the completed file, then retry even
          // after its browser download-history entry has been erased.
          await execute("powershell.exe", [...setupArgs, "-Uninstall"], {
            windowsHide: true,
          });
          installed = false;
          await browser.$("#image-url").setValue(site + "/auth.png?retry=1");
          await browser.$('#url-form button[type="submit"]').click();
          await browser
            .$("button=もう一度送る")
            .waitForDisplayed({ timeout: 15_000 });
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
            (downloadId, done) =>
              chrome.downloads.erase({ id: downloadId }, done),
            failed.downloadId,
          );
          await execute("powershell.exe", setupArgs, { windowsHide: true });
          installed = true;
          await browser.$("button=もう一度送る").click();
          await browser.waitUntil(
            async () =>
              await browser.executeAsync((id, done) => {
                chrome.storage.local.get("capture:" + id, (data) =>
                  done(data["capture:" + id]?.status === "sent"),
                );
              }, failed.meta.id),
            { timeout: 15_000 },
          );
          assert.equal((await inbox()).length, 3);

          // 5. Batch save on the page: the 40 px image is filtered out, and the
          // thumbnail is replaced by the full image it links to.
          const tabId = await browser.executeAsync(
            (url, done) =>
              chrome.tabs
                .query({})
                .then((tabs) =>
                  done(tabs.find((t) => t.url?.startsWith(url))?.id),
                ),
            site,
          );
          assert.ok(
            tabId,
            "The test page tab is found: " +
              JSON.stringify(
                await browser.executeAsync((done) =>
                  chrome.tabs
                    .query({})
                    .then((tabs) =>
                      chrome.permissions
                        .getAll()
                        .then((p) =>
                          done({
                            tabs: tabs.map((t) => [t.id, t.url, t.pendingUrl]),
                            p,
                          }),
                        ),
                    ),
                ),
              ),
          );
          assert.deepEqual(await start(tabId, "batch"), {
            value: { ok: true },
          });
          await browser.switchToWindow(siteWindow);
          const counter = browser.$(">>>.ec-batch-head .ec-muted");
          await counter.waitForDisplayed({ timeout: 10_000 });
          await browser.waitUntil(
            async () => (await counter.getText()) === "2 / 3 件を表示",
            {
              timeout: 10_000,
              timeoutMsg: "Batch save did not filter by size",
            },
          );
          const urls = [];
          for (const tile of await browser.$$(">>>.ec-grid .ec-item"))
            urls.push(await tile.getAttribute("title"));
          assert.deepEqual(urls.sort(), [
            site + "/auth.png",
            site + "/full.png",
          ]);
          await (await panelButton("表示中をすべて選ぶ")).click();
          for (const row of await browser.$$('>>>.ec-batch [role="option"]'))
            if ((await row.getText()).includes("参考資料")) {
              await row.click();
              break;
            }
          await browser.saveScreenshot(join(run, "batch.png"));
          await (await panelButton("2 件を保存")).click();
          await browser.waitUntil(
            async () => {
              for (const toast of await browser.$$(">>>.ec-toast"))
                if (
                  (await toast.getText()).includes(
                    "2件を「参考資料」へ保存しました",
                  )
                )
                  return true;
              return false;
            },
            { timeout: 30_000, timeoutMsg: "Batch save did not report" },
          );
          await waitInbox(5, "Batch save did not reach the inbox");
          const batch = (await inbox()).filter(
            (e) =>
              e.request.folders.includes(folder.id) &&
              e.request.id !== envelope.request.id,
          );
          assert.deepEqual(batch.map((e) => e.request.image_url).sort(), [
            site + "/auth.png",
            site + "/full.png",
          ]);
          const full = batch.find(
            (e) => e.request.image_url === site + "/full.png",
          );
          assert.deepEqual(
            await readFile(full.request.file_path),
            images["/full.png"],
          );

          // 6. Area screenshot: drag a box over the page.
          assert.deepEqual(await start(tabId, "area"), { value: { ok: true } });
          await browser.switchToWindow(siteWindow);
          await browser
            .$(">>>.ec-select")
            .waitForDisplayed({ timeout: 10_000 });
          await browser.performActions([
            {
              type: "pointer",
              id: "area-pointer",
              parameters: { pointerType: "mouse" },
              actions: [
                { type: "pointerMove", origin: "viewport", x: 40, y: 80 },
                { type: "pointerDown", button: 0 },
                {
                  type: "pointerMove",
                  origin: "viewport",
                  x: 140,
                  y: 140,
                  duration: 150,
                },
                {
                  type: "pointerMove",
                  origin: "viewport",
                  x: 240,
                  y: 230,
                  duration: 150,
                },
                { type: "pointerUp", button: 0 },
              ],
            },
          ]);
          await browser.releaseActions();
          await waitInbox(6, "Area screenshot was not sent");
          const ratio = await browser.execute(() => devicePixelRatio);
          const shotOf = async (known) =>
            (await inbox()).find(
              (e) =>
                e.request.kind === "screenshot" &&
                !known.includes(e.request.id),
            );
          const area = await shotOf([]);
          assert.deepEqual(size(await readFile(area.request.file_path)), [
            Math.round(200 * ratio),
            Math.round(150 * ratio),
          ]);
          assert.deepEqual(area.request.folders, []);

          // An element: point at it, then click.
          assert.deepEqual(await start(tabId, "element"), {
            value: { ok: true },
          });
          await browser.$(">>>.ec-hint").waitForDisplayed({ timeout: 10_000 });
          const auth = await browser.$("#auth");
          await browser.performActions([
            {
              type: "pointer",
              id: "element-pointer",
              parameters: { pointerType: "mouse" },
              actions: [
                {
                  type: "pointerMove",
                  origin: auth,
                  x: 5,
                  y: 5,
                  duration: 100,
                },
                { type: "pause", duration: 100 },
                { type: "pointerDown", button: 0 },
                { type: "pointerUp", button: 0 },
              ],
            },
          ]);
          await browser.releaseActions();
          await waitInbox(7, "Element screenshot was not sent");
          const element = await shotOf([area.request.id]);
          assert.deepEqual(size(await readFile(element.request.file_path)), [
            Math.round(160 * ratio),
            Math.round(120 * ratio),
          ]);

          // 7. Full page: scrolled, stitched and as tall as the page.
          const pageSize = await browser.execute(() => [
            document.documentElement.scrollWidth,
            document.documentElement.scrollHeight,
          ]);
          assert.ok(pageSize[1] > 2000, "The page is taller than the window");
          assert.deepEqual(await start(tabId, "full"), { value: { ok: true } });
          await browser.switchToWindow(siteWindow);
          await waitInbox(8, "Full-page screenshot was not sent");
          const whole = await shotOf([area.request.id, element.request.id]);
          assert.deepEqual(size(await readFile(whole.request.file_path)), [
            Math.round(pageSize[0] * ratio),
            Math.round(pageSize[1] * ratio),
          ]);
          await browser.saveScreenshot(join(run, "after-full.png"));
          assert.equal(
            await browser.execute(() => scrollY),
            0,
            "The page scrolls back after a full-page screenshot",
          );

          // 8. Alt + right-click saves the larger original right away, and the
          // drag dock takes a dropped image (both turned on in the options).
          await inExtension((done) =>
            chrome.storage.local
              .get("settings")
              .then((d) =>
                chrome.storage.local
                  .set({
                    settings: { ...d.settings, altClick: true, dock: true },
                  })
                  .then(() => done(true)),
              ),
          );
          await browser.switchToWindow(siteWindow);
          await browser.pause(500);
          const thumb = await browser.$("#thumb");
          await thumb.scrollIntoView({ block: "center" });
          await browser.performActions([
            {
              type: "key",
              id: "alt-key",
              actions: [
                { type: "keyDown", value: "\uE00A" },
                { type: "pause", duration: 0 },
                { type: "pause", duration: 0 },
                { type: "pause", duration: 0 },
                { type: "keyUp", value: "\uE00A" },
              ],
            },
            {
              type: "pointer",
              id: "alt-pointer",
              parameters: { pointerType: "mouse" },
              actions: [
                { type: "pointerMove", origin: thumb, x: 0, y: 0 },
                { type: "pointerDown", button: 2 },
                { type: "pointerUp", button: 2 },
                { type: "pause", duration: 0 },
                { type: "pause", duration: 0 },
              ],
            },
          ]);
          await browser.releaseActions();
          await waitInbox(9, "Alt + right-click did not save");
          const alt = (await inbox()).filter(
            (e) =>
              e.request.image_url === site + "/full.png" &&
              !e.request.folders.length,
          );
          assert.equal(
            alt.length,
            1,
            "Alt + right-click saves the linked original",
          );

          await auth.scrollIntoView({ block: "start" });
          await browser.performActions([
            {
              type: "pointer",
              id: "drag-pointer",
              parameters: { pointerType: "mouse" },
              actions: [
                { type: "pointerMove", origin: auth, x: 0, y: 0 },
                { type: "pointerDown", button: 0 },
                { type: "pause", duration: 150 },
                {
                  type: "pointerMove",
                  origin: "pointer",
                  x: 20,
                  y: 10,
                  duration: 150,
                },
                { type: "pause", duration: 300 },
              ],
            },
          ]);
          let docked = false;
          try {
            await browser.$(">>>.ec-dock").waitForDisplayed({ timeout: 5_000 });
            docked = true;
            await browser.saveScreenshot(join(run, "dock.png"));
            const zone = await browser.$(">>>.ec-dock .ec-zone");
            await browser.performActions([
              {
                type: "pointer",
                id: "drag-pointer",
                parameters: { pointerType: "mouse" },
                actions: [
                  {
                    type: "pointerMove",
                    origin: zone,
                    x: 0,
                    y: 0,
                    duration: 500,
                  },
                  { type: "pause", duration: 200 },
                  { type: "pointerUp", button: 0 },
                ],
              },
            ]);
          } finally {
            await browser.releaseActions();
          }
          let expected = 9;
          if (docked) {
            await waitInbox(10, "The image dropped on the dock was not saved");
            expected = 10;
          } else
            console.log("Drag dock: WebDriver did not start a native drag");

          if (process.env.EAGLECLONE_COLLECTOR_MENU_PAUSE === "1") {
            await browser.$("#auth").click({ button: "right" });
            console.log(`Collector native menu ready: ${run}`);
            await browser.waitUntil(
              async () => (await inbox()).length === expected + 1,
              {
                timeout: 180_000,
                interval: 500,
                timeoutMsg: "Native image context menu was not selected",
              },
            );
            expected++;
          }
          // The options page opens in a tab and still reaches the worker.
          await browser.switchToWindow(popupWindow);
          await browser.url(origin + "options.html");
          await browser.$('[role="option"]*=参考資料').waitForDisplayed({
            timeout: 15_000,
          });
          assert.equal(await browser.$("#dock").isSelected(), true);
          assert.equal(await browser.$("#alt-click").isSelected(), true);
          // Whether the suggested keys were assigned is up to the browser.
          const keys = await browser.execute(() =>
            [...document.querySelectorAll("#keys li")].map(
              (li) => li.textContent,
            ),
          );
          assert.equal(keys.length, 3, JSON.stringify(keys));
          assert.ok(
            keys.every((key) => !key.includes("未設定")),
            "The suggested shortcuts do not clash with the browser's own",
          );
          console.log(`Shortcuts: ${keys.join(" / ")}`);
          await browser.saveScreenshot(join(run, "options.png"));

          const sent = await inbox();
          await browser.deleteSession();
          browser = undefined;
          driver.kill();
          driver = undefined;
          if (process.env.EAGLECLONE_COLLECTOR_TRANSPORT_ONLY === "1") {
            console.log(`Collector transport artifacts: ${run}`);
            return;
          }

          // 9. The app imports what was collected while it was closed.
          await startDesktop();
          assert.ok((await stat(join(data, "webview"))).isDirectory());
          await desktop.waitUntil(
            async () =>
              (await ipc("count_assets", {
                filter: { kind: "all", rules: [] },
              })) === expected,
            {
              timeout: 60_000,
              timeoutMsg: "Closed-app captures did not import after startup",
            },
          );
          const placed = sent.filter((e) => e.request.folders.length).length;
          assert.equal(placed, 3);
          assert.equal(
            await ipc("count_assets", {
              filter: { kind: "collection", id: folder.id },
            }),
            placed,
          );
          assert.equal(
            await ipc("count_assets", { filter: { kind: "inbox" } }),
            expected - placed,
          );
          // Files moved out of the download folder into the collector folder.
          const all = await ipc("search_assets", {
            request: {
              filter: { kind: "all", rules: [] },
              offset: 0,
              sort: "name",
            },
          });
          assert.equal(all.items.length, expected);
          for (const asset of all.items)
            assert.ok(
              bare(asset.path).startsWith(collected),
              `${asset.path} is in the collector folder`,
            );
          for (const e of sent)
            assert.equal(
              existsSync(e.request.file_path),
              false,
              "moved, not copied",
            );
          const tagged = all.items.filter((a) => a.tags.includes("ブラウザー"));
          assert.equal(tagged.length, 1);
          assert.deepEqual(await readFile(tagged[0].path), png);

          await desktop.$("button*=インポート").click();
          await desktop.waitUntil(
            async () =>
              (await desktop.$$(".tile")).length === expected - placed,
            {
              timeout: 15_000,
              timeoutMsg: "インポート does not list the captures",
            },
          );
          await desktop.waitUntil(
            async () =>
              (await desktop.$$(".tile img")).length === expected - placed,
            {
              timeout: 60_000,
              timeoutMsg: "Thumbnails of the captures are missing",
            },
          );
          await desktop.saveScreenshot(join(run, "desktop-imports.png"));
          await desktop.$(".tile").click();
          await desktop.$(".capture-source").waitForDisplayed();
          assert.match(
            await desktop.$(".capture-source").getText(),
            /ブラウザーから収集|ページのスクリーンショット/,
          );
          await desktop.$("button[aria-label=メニュー]").click();
          await desktop.$("button*=環境設定").click();
          await desktop
            .$('.//button[@role="tab"][contains(., "ブラウザー収集")]')
            .click();
          await desktop.$(".collector-dialog").waitForDisplayed();
          const dialog = await desktop.$(".collector-dialog").getText();
          assert.match(dialog, /参照登録済み/);
          assert.ok(
            dialog.includes(collected),
            "The dialog shows the collector folder",
          );
          await desktop.saveScreenshot(join(run, "desktop-collector.png"));
          console.log(`Collector browser artifacts: ${run}`);
        } catch (error) {
          const within = (work) =>
            Promise.race([work, new Promise((r) => setTimeout(r, 10_000))]);
          try {
            if (browser)
              await within(
                browser.saveScreenshot(join(run, "browser-failure.png")),
              );
            if (desktop)
              await within(
                desktop.saveScreenshot(join(run, "desktop-failure.png")),
              );
          } catch {}
          throw error;
        } finally {
          if (browser)
            try {
              await browser.deleteSession();
            } catch {}
          driver?.kill();
          await new Promise((resolve) => server.close(resolve));
          if (installed)
            await execute("powershell.exe", [...setupArgs, "-Uninstall"], {
              windowsHide: true,
              maxBuffer: 1024 * 1024,
            });
          await writeFile(join(run, "edge-driver.log"), driverLog);
        }
      },
    );
  },
);
