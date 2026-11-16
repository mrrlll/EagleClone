import { runFolder } from "./support/run-folder.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
  stat,
  rename,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { remote } from "webdriverio";
const execute = promisify(execFile);

async function makeVideo(path, webm = false, small = false) {
  await execute(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=size=${small || webm ? "320x180" : "960x540"}:rate=30`,
      ...(!webm
        ? ["-f", "lavfi", "-i", "sine=frequency=660:sample_rate=44100"]
        : []),
      "-t",
      small ? "2" : "4",
      "-threads",
      "1",
      ...(webm
        ? ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8"]
        : [
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-c:a",
            "aac",
          ]),
      path,
    ],
    { windowsHide: true, maxBuffer: 1024 * 1024 },
  );
}

test(
  "Windows video: thumbnails, playback, seek, ranges, source overwrite and rename",
  { timeout: 150_000 },
  async () => {
    const workspace = resolve(import.meta.dirname, "..");
    const run = await runFolder("e2e-video-");
    const originals = join(run, "動画📷");
    await mkdir(originals);
    const mp4 = join(originals, "映像😀.mp4");
    const webm = join(originals, "動画.webm");
    await makeVideo(mp4);
    await makeVideo(webm, true);
    const originalMp4 = await readFile(mp4);
    const originalWebm = await readFile(webm);
    assert.ok(
      originalMp4.length > 1024 * 1024,
      "Use a real video spanning multiple response chunks",
    );
    const driver = spawn(
      process.env.TAURI_DRIVER ?? "tauri-driver",
      [
        "--port",
        "4445",
        "--native-port",
        "4446",
        "--native-driver",
        process.env.EDGE_DRIVER ??
          join(workspace, "target", "webdriver", "msedgedriver.exe"),
      ],
      {
        windowsHide: true,
        env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: join(run, "library") },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let log = "";
    driver.stdout.on("data", (value) => (log += value));
    driver.stderr.on("data", (value) => (log += value));
    driver.on("error", (error) => (log += error.message));
    let browser;
    try {
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        try {
          if ((await fetch("http://127.0.0.1:4445/status")).ok) break;
        } catch {}
        if (driver.exitCode !== null) throw Error(`Driver stopped: ${log}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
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
                join(workspace, "target", "debug", "eagleclone.exe"),
            ),
          },
        },
      });
      assert.ok(
        (await stat(join(run, "library", "webview"))).isDirectory(),
        "Require an isolated WebView/library before importing fixtures",
      );
      const ipc = async (command, args = {}) => {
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
      };
      const all = () =>
        ipc("search_assets", {
          request: {
            filter: { kind: "all", rules: [] },
            sort: "name",
            descending: false,
            offset: 0,
          },
        });
      await ipc("register_sources", { paths: [originals] });
      await browser.waitUntil(
        async () => {
          const page = await all();
          return (
            page.total === 2 &&
            page.items.every(
              (a) => a.kind === "video" && a.thumbnail && a.duration_ms > 3900,
            )
          );
        },
        {
          timeout: 30_000,
          timeoutMsg: "Video thumbnails/metadata did not finish",
        },
      );
      const assets = (await all()).items;
      async function openVideo(asset, width, height) {
        const tile = await browser.$(`[data-asset-id="${asset.id}"]`);
        await tile.waitForDisplayed();
        await tile.doubleClick();
        await browser.$("video.full-video").waitForDisplayed();
        await browser.waitUntil(
          async () =>
            browser.execute(
              (width, height) => {
                const video = document.querySelector("video");
                return (
                  video &&
                  !video.error &&
                  video.readyState >= 2 &&
                  video.videoWidth === width &&
                  video.videoHeight === height
                );
              },
              width,
              height,
            ),
          {
            timeout: 20_000,
            timeoutMsg: `Video did not decode ${width}x${height}`,
          },
        );
        assert.equal(await browser.$("img.full-image").isExisting(), false);
        assert.equal(await browser.$("button=注釈").isExisting(), false);
        return browser.$("video.full-video");
      }
      async function playbackAndSeek(seconds) {
        await browser.execute(() => {
          const v = document.querySelector("video");
          v.muted = true;
          v.focus();
        });
        await browser.keys("Space");
        await browser.waitUntil(
          async () =>
            browser.execute(() => {
              const v = document.querySelector("video");
              return v && !v.paused && v.currentTime > 0.2;
            }),
          {
            timeout: 10_000,
            timeoutMsg: "Keyboard did not start real playback",
          },
        );
        await browser.keys("Space");
        await browser.waitUntil(async () =>
          browser.execute(
            () => document.querySelector("video")?.paused === true,
          ),
        );
        await browser.execute((time) => {
          const v = document.querySelector("video");
          v.currentTime = time;
          v.volume = 0.4;
        }, seconds);
        await browser.waitUntil(
          async () =>
            browser.execute((time) => {
              const v = document.querySelector("video");
              return (
                v &&
                !v.seeking &&
                v.readyState >= 2 &&
                Math.abs(v.currentTime - time) < 0.1
              );
            }, seconds),
          { timeout: 10_000, timeoutMsg: "Real player did not finish seeking" },
        );
        assert.equal(
          await browser.execute(() => document.querySelector("video").volume),
          0.4,
        );
      }
      const mp4Asset = assets.find((a) => a.path.endsWith(".mp4"));
      await openVideo(mp4Asset, 960, 540);
      await playbackAndSeek(3.2);
      const url = await browser.$("video").getAttribute("src");
      async function fetchMedia(method, range, target = url) {
        return browser.executeAsync(
          (url, method, range, done) => {
            fetch(url, { method, headers: range ? { Range: range } : {} })
              .then(async (response) =>
                done({
                  status: response.status,
                  length: (await response.arrayBuffer()).byteLength,
                  contentRange: response.headers.get("Content-Range"),
                  contentLength: response.headers.get("Content-Length"),
                  type: response.headers.get("Content-Type"),
                }),
              )
              .catch((error) => done({ error: error?.message ?? String(error) }));
          },
          target,
          method,
          range,
        );
      }
      const firstChunk = await fetchMedia("GET", "bytes=0-");
      assert.equal(firstChunk.status, 206);
      assert.equal(firstChunk.length, 1024 * 1024);
      assert.equal(
        firstChunk.contentRange,
        `bytes 0-1048575/${originalMp4.length}`,
      );
      const secondChunk = await fetchMedia("GET", "bytes=1048576-");
      assert.equal(secondChunk.status, 206);
      assert.equal(
        secondChunk.length,
        Math.min(1024 * 1024, originalMp4.length - 1024 * 1024),
      );
      const head = await fetchMedia("HEAD", null);
      assert.equal(head.status, 200);
      assert.equal(head.length, 0);
      assert.equal(Number(head.contentLength), originalMp4.length);
      assert.equal((await fetchMedia("GET", "bytes=0-1,5-6")).status, 416);
      const unknown = new URL(url);
      unknown.pathname = "/not-registered";
      assert.equal(
        (await fetchMedia("GET", "bytes=0-", unknown.href)).status,
        404,
      );
      await browser.saveScreenshot(join(run, "video-mp4.png"));
      await browser.$('button[aria-label="プレビューを閉じる"]').click();
      const webmAsset = assets.find((a) => a.path.endsWith(".webm"));
      await openVideo(webmAsset, 320, 180);
      await playbackAndSeek(2.5);
      await browser.saveScreenshot(join(run, "video-webm.png"));
      await browser.$('button[aria-label="プレビューを閉じる"]').click();
      assert.deepEqual(await readFile(mp4), originalMp4);
      assert.deepEqual(await readFile(webm), originalWebm);
      await ipc("update_metadata", {
        id: mp4Asset.id,
        name: "動画表示名",
        tags: "保持する動画タグ",
        note: "動画メモ",
        rating: 4,
      });
      await makeVideo(mp4, false, true);
      const replacedBytes = await readFile(mp4);
      await browser.waitUntil(
        async () => {
          const asset = await ipc("get_asset", { id: mp4Asset.id });
          return (
            asset.width === 320 &&
            asset.height === 180 &&
            asset.duration_ms > 1900 &&
            asset.duration_ms < 2100 &&
            asset.thumbnail !== mp4Asset.thumbnail
          );
        },
        {
          timeout: 30_000,
          timeoutMsg: "Video overwrite did not refresh metadata/thumbnail",
        },
      );
      const moved = join(originals, "外部改名😀.mp4");
      await rename(mp4, moved);
      await browser.waitUntil(
        async () =>
          (await ipc("get_asset", { id: mp4Asset.id })).path.endsWith(
            "外部改名😀.mp4",
          ),
        { timeout: 20_000 },
      );
      const fresh = await ipc("get_asset", { id: mp4Asset.id });
      assert.equal(fresh.tags, "保持する動画タグ");
      assert.equal(fresh.kind, "video");
      assert.equal(fresh.rating, 4);
      await openVideo(fresh, 320, 180);
      await playbackAndSeek(1.2);
      await browser.$('button[aria-label="プレビューを閉じる"]').click();
      assert.deepEqual(await readFile(moved), replacedBytes);
      assert.deepEqual(await readFile(webm), originalWebm);
      console.log(`Video E2E artifacts: ${run}`);
    } catch (error) {
      if (browser) {
        try {
          await browser.saveScreenshot(join(run, "failure.png"));
          await writeFile(
            join(run, "failure.html"),
            await browser.getPageSource(),
          );
        } catch {}
      }
      throw error;
    } finally {
      if (browser)
        try {
          await browser.deleteSession();
        } catch {}
      driver.kill();
      await writeFile(join(run, "driver.log"), log);
    }
  },
);
