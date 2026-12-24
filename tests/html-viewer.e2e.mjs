import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { promisify } from "node:util";
import { join } from "node:path";
import {
  appendFile,
  copyFile,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { freemem } from "node:os";
import { afterPdfClipboardWrite } from "./support/pdf-clipboard.mjs";
import { withApp } from "./support/app.mjs";
import { htmlPlacement } from "./support/html-placement.mjs";

const needle = "Synthetic paragraph 128";
const large = process.env.EAGLECLONE_TEST_HTML_LARGE;
const load = process.env.EAGLECLONE_TEST_HTML_LOAD_LABEL ?? "baseline";
assert.match(load, /^[a-z0-9-]+$/);
const sandbox = process.env.EAGLECLONE_TEST_HTML_RUN === "1";
const receiver = createSocket("udp4");
receiver.bind(0, "127.0.0.1");
await once(receiver, "listening");
const port = receiver.address().port;
const control = once(receiver, "message");
await new Promise((resolve, reject) =>
  receiver.send(Buffer.from("positive control"), port, "127.0.0.1", (error) =>
    error ? reject(error) : resolve(),
  ),
);
assert.equal((await control)[0].toString(), "positive control");
let received = 0;
const traced = Boolean(process.env.EAGLECLONE_TEST_HTML_NETLOG);
const nativeIo = process.env.EAGLECLONE_TEST_HTML_NATIVE_IO === "1";
const materials = process.env.EAGLECLONE_TEST_HTML_MATERIALS === "1";
receiver.on("message", () => {
  received += 1;
});
receiver.unref();

await withApp(
  "html-viewer",
  {
    binary: process.env.EAGLECLONE_TEST_HTML_BINARY,
    runPrefix: !sandbox
      ? "html-viewer-normal-"
      : large
        ? `html-viewer-large-${load}-`
        : traced
          ? "html-viewer-loopback-"
          : nativeIo || materials
            ? "html-viewer-io-"
            : "html-viewer-",
    build: async (folder) =>
      new Map([
        [
          join(folder, "作品.HTML"),
          Buffer.from(`<!doctype html><meta charset="utf-8">
        <button id="probe-hit" style="position:absolute;top:8px;left:8px;width:210px;height:28px">Compute</button><div style="height:42px"></div>
        <h1>${needle}</h1><p id="state">js pending</p><p id="network"></p>
        <input type=file id="probe-file"><input type=file webkitdirectory id="probe-directory"><p id="picked"></p><button id="probe-output" style="position:absolute;top:8px;left:230px;width:160px;height:28px">Output</button>
        <script type=module src="./allow.mjs"></script>
        <script>document.querySelector("#state").textContent =
          isSecureContext || typeof showDirectoryPicker !== "undefined" ||
          typeof window.__TAURI_INTERNALS__ !== "undefined" ? "Isolation failed" : "Isolated JavaScript 42";
          let clicks = 0;
          document.querySelector("#probe-hit").onclick = (event) => { event.currentTarget.textContent = "Native answer " + (6 * 7) + " trusted " + event.isTrusted + " count " + (++clicks); };
          fetch("./unlisted.json").catch(() => {});
          try {
            window.probeConnection = new RTCPeerConnection({iceServers:[{urls:"stun:127.0.0.1:${port}"}]});
            probeConnection.createDataChannel("synthetic");
            probeConnection.createOffer().then(offer => probeConnection.setLocalDescription(offer))
              .then(() => { document.querySelector("#network").textContent = "Loopback probe activated"; });
          } catch { document.querySelector("#network").textContent = "Loopback probe unavailable"; }
          document.querySelector("#probe-file").onchange = async event => {
            document.querySelector("#picked").textContent = await event.target.files[0]?.text();
          };
          document.querySelector("#probe-output").onclick = () => {
            const object = URL.createObjectURL(new Blob(["Generated synthetic output"], {type:"text/plain"}));
            Object.assign(document.createElement("a"), {href:object, download:"generated.txt"}).click();
            setTimeout(() => URL.revokeObjectURL(object), 30000);
          };
        </script>`),
        ],
        [
          join(folder, "資料.HtM"),
          large
            ? await readFile(large)
            : Buffer.from(
                `<!doctype html><meta charset="utf-8"><p>${needle}</p>`,
              ),
        ],
        [join(folder, "excluded.xhtml"), Buffer.from("<p>excluded</p>")],
        [join(folder, "unlisted.json"), Buffer.from('{"synthetic":true}')],
        [
          join(folder, "allow.mjs"),
          Buffer.from('document.body.append("Approved module 73");'),
        ],
        [
          join(folder, "synthetic-input.txt"),
          Buffer.from("Selected synthetic file 87"),
        ],
      ]),
  },
  async (app) => {
    const { browser } = app;
    const wait = (test) => browser.waitUntil(test, { timeout: 60_000 });
    const response = await app.ipc("search_assets", {
      request: {
        filter: { kind: "kinds", values: ["html"] },
        sort: "name",
        descending: false,
        offset: 0,
        seed: 0,
      },
    });
    assert.equal(response.total, 2);
    assert.ok(
      response.items.every((a) => a.thumbnail === null && a.width === 0),
    );
    const assetId = (name) =>
      response.items.find((item) => item.name === name).id;
    const operation = (name, op, options = null) =>
      app.ipc("html_preview", {
        assetId: assetId(name),
        operation: op,
        options,
      });
    const assetTile = (name) =>
      browser.$(
        `.tile[data-asset-id="${response.items.find((item) => item.name === name).id}"]`,
      );
    const tile = assetTile("作品.HTML");
    const attemptLog = (stage, details = {}) =>
      appendFile(
        join(app.run, "attempts.jsonl"),
        JSON.stringify({
          stage,
          load,
          at: new Date().toISOString(),
          freeMemory: freemem(),
          ...details,
        }) + "\n",
      );
    async function searchFor(term, count) {
      const field = browser.$('input[aria-label="作品内を検索"]');
      if (!(await field.isExisting())) await browser.$("button=検索").click();
      await field.setValue(term);
      const submit = browser.$(".html-reader form button[type=submit]");
      await submit.waitForEnabled();
      await submit.click();
      await browser.waitUntil(
        async () =>
          await browser.execute(
            (term, count) =>
              document.querySelector(".html-reader form input")?.value ===
                term &&
              document.querySelector(".html-reader form [role=status]")
                ?.textContent === count &&
              !document.querySelector(".html-reader form button[type=submit]")
                ?.disabled,
            term,
            count,
          ),
      );
    }
    async function clickWork(x, y) {
      await htmlPlacement(app, assetId("作品.HTML"), { x, y });
      await operation("作品.HTML", "native-click", { x, y });
    }
    const nativeDialog = (...args) =>
      promisify(execFile)(
        "pwsh.exe",
        [
          "-NoProfile",
          "-File",
          join(import.meta.dirname, "support", "html-native-dialog.ps1"),
          ...args,
        ],
        { windowsHide: true, timeout: 25_000 },
      );
    const count = async () =>
      (await readdir(join(app.data, "html-works")).catch(() => [])).filter(
        (name) => /^session-[0-9a-f]{32}$/.test(name),
      ).length;
    await tile.waitForDisplayed();
    await tile.click();
    assert.equal(await count(), 0);
    await tile.doubleClick();
    await browser.$(".html-reader").waitForDisplayed();
    assert.equal(await count(), 0);
    if (sandbox) {
      let iteration = "interactive";
      try {
        await attemptLog("work-open");
        await browser.$("button=HTML を実行").click();
        await htmlPlacement(app, assetId("作品.HTML"));
        await searchFor("Isolated JavaScript 42", "1件");
        assert.equal(await count(), 1);
        const placementThree = await htmlPlacement(app, assetId("作品.HTML"), {
          x: 25,
          y: 20,
        });
        await clickWork(25, 20);
        await searchFor("Native answer 42 trusted true count 1", "1件");
        await searchFor("Loopback probe activated", "1件");
        await browser.$('button[aria-label="拡大"]').click();
        if (nativeIo) {
          await operation("作品.HTML", "test-input", { text: "folder" });
          await browser.pause(1000);
          assert.equal(
            await browser.$("button=入力ファイルを1件選ぶ").isExisting(),
            false,
          );
          await operation("作品.HTML", "test-input", { text: "single" });
          await browser.$("button=入力ファイルを1件選ぶ").waitForDisplayed();
          const choose = (title, fixture) =>
            promisify(execFile)(
              "pwsh.exe",
              [
                "-NoProfile",
                "-File",
                join(import.meta.dirname, "support", "html-native-dialog.ps1"),
                "-Title",
                title,
                "-Fixture",
                fixture,
              ],
              { windowsHide: true, timeout: 25_000 },
            );
          const dialog = choose(
            "作品に渡すファイルを1件選択",
            join(app.originals, "synthetic-input.txt"),
          );
          await browser.execute(() =>
            [...document.querySelectorAll("button")]
              .find((button) => button.textContent === "入力ファイルを1件選ぶ")
              .click(),
          );
          await dialog;
          await browser
            .$("button=入力ファイルを1件選ぶ")
            .waitForExist({ reverse: true });
          await htmlPlacement(app, assetId("作品.HTML"), { x: 270, y: 20 });
          await searchFor("Selected synthetic file 87", "1件");
          await attemptLog("input-completed");
          const file = join(app.run, "synthetic-output.txt");
          await browser.$("button=次の保存を許可").click();
          await clickWork(270, 20);
          await browser.$("button=生成物を保存").waitForDisplayed();
          const cancelOutput = nativeDialog(
            "-Title",
            "生成物を新しいファイルに保存",
            "-Cancel",
          );
          await browser.execute(() =>
            [...document.querySelectorAll("button")]
              .find((button) => button.textContent === "生成物を保存")
              .click(),
          );
          await cancelOutput;
          await browser
            .$("button=生成物を保存")
            .waitForExist({ reverse: true });
          await browser.$("button=次の保存を許可").click();
          await clickWork(270, 20);
          await browser.$("button=生成物を保存").waitForDisplayed();
          const save = choose("生成物を新しいファイルに保存", file);
          await browser.execute(() =>
            [...document.querySelectorAll("button")]
              .find((button) => button.textContent === "生成物を保存")
              .click(),
          );
          await save;
          await wait(
            async () =>
              (await readFile(file, "utf8").catch(() => "")) ===
              "Generated synthetic output",
          );
          await attemptLog("output-completed");
          app.check(
            "Native single-file selection, folder denial, and confirmed Blob save",
          );
        }
        if (materials) {
          await searchFor("Approved module 73", "0件");
          await browser.$(".html-reader-toolbar label").click();
          const files = nativeDialog(
            "-Title",
            "作品に公開する素材だけを選択",
            "-Fixture",
            join(app.originals, "allow.mjs"),
          );
          const approval = nativeDialog(
            "-Title",
            "作品の公開範囲を確認",
            "-Confirm",
          );
          await browser.execute(() =>
            [...document.querySelectorAll("button")]
              .find((button) => button.textContent === "素材を追加")
              .click(),
          );
          await files;
          await approval;
          await browser
            .$("button=素材を追加")
            .waitForEnabled({ timeout: 45_000 });
          await htmlPlacement(app, assetId("作品.HTML"));
          assert.equal(
            await browser.$(".html-reader form [role=status]").isExisting(),
            false,
          );
          assert.equal(
            await browser
              .$(".html-reader-toolbar input[type=checkbox]")
              .isSelected(),
            true,
          );
          await searchFor("Approved module 73", "1件");
        }
        await browser.$('[aria-label="4ペインに切り替える"]').click();
        await browser.$(".folder-view").waitForDisplayed();
        assert.equal(await count(), 1);
        const placementFour = await htmlPlacement(app, assetId("作品.HTML"));
        const clickCount = materials ? 1 : 2;
        await clickWork(25, 20);
        await searchFor(
          `Native answer 42 trusted true count ${clickCount}`,
          "1件",
        );
        await browser.$('button[aria-label="メニュー"]').click();
        await htmlPlacement(app, assetId("作品.HTML"), { visible: false });
        await browser.$('button[aria-label="メニュー"]').click();
        await htmlPlacement(app, assetId("作品.HTML"));
        await browser.$('button[aria-label="メニュー"]').click();
        await browser.$(".app-menu").$("button*=環境設定").click();
        await browser.$(".settings-dialog").waitForDisplayed();
        await htmlPlacement(app, assetId("作品.HTML"), { visible: false });
        await browser.keys("Escape");
        await browser.$(".settings-dialog").waitForExist({ reverse: true });
        await htmlPlacement(app, assetId("作品.HTML"));
        await browser.saveScreenshot(join(app.run, "html-four-pane.png"));
        const capture = await operation("作品.HTML", "snapshot");
        await copyFile(capture.path, join(app.run, "html-guest.png"));
        const main = await browser.getWindowHandle();
        await browser.$('[aria-label="別ウインドウで開く"]').click();
        await wait(async () => (await browser.getWindowHandles()).length === 2);
        const viewer = (await browser.getWindowHandles()).find(
          (id) => id !== main,
        );
        await browser.switchToWindow(viewer);
        await browser.$("button=HTML を実行").click();
        await browser
          .$(".html-reader-surface")
          .waitForDisplayed({ timeout: 60_000 });
        assert.equal(await count(), 1);
        const placementWindow = await htmlPlacement(app, assetId("作品.HTML"));
        assert.equal(placementFour.parent, placementThree.parent);
        assert.equal(placementWindow.child, placementFour.child);
        assert.notEqual(placementWindow.parent, placementFour.parent);
        assert.equal(await browser.$("button=110%").isExisting(), true);
        assert.equal(
          await browser.$('input[aria-label="作品内を検索"]').getValue(),
          `Native answer 42 trusted true count ${clickCount}`,
        );
        await clickWork(25, 20);
        await searchFor(
          `Native answer 42 trusted true count ${clickCount + 1}`,
          "1件",
        );
        await writeFile(
          join(app.run, "placements.json"),
          JSON.stringify(
            { placementThree, placementFour, placementWindow },
            null,
            2,
          ),
        );
        await browser.saveScreenshot(join(app.run, "html-viewer-window.png"));
        await browser.$('[aria-label="HTML を閉じる"]').click();
        await wait(async () => (await browser.getWindowHandles()).length === 1);
        await browser.switchToWindow(main);
        await wait(async () => (await count()) === 0);
        if (materials) {
          await assetTile("作品.HTML").doubleClick();
          await browser.$("button=HTML を実行").click();
          await browser
            .$(".html-reader-surface")
            .waitForDisplayed({ timeout: 60_000 });
          await searchFor("Approved module 73", "1件");
          const revocation = nativeDialog(
            "-Title",
            "作品の公開範囲を確認",
            "-Confirm",
          );
          await browser.execute(() =>
            [...document.querySelectorAll("button")]
              .find((button) => button.textContent === "素材許可を取消")
              .click(),
          );
          await revocation;
          await browser
            .$("button=素材許可を取消")
            .waitForEnabled({ timeout: 45_000 });
          await htmlPlacement(app, assetId("作品.HTML"));
          assert.equal(
            await browser.$(".html-reader form [role=status]").isExisting(),
            false,
          );
          assert.equal(
            await browser
              .$(".html-reader-toolbar input[type=checkbox]")
              .isSelected(),
            false,
          );
          await searchFor("Approved module 73", "0件");
          await browser.$('[aria-label="HTML を閉じる"]').click();
          await browser.$(".html-reader").waitForExist({ reverse: true });
          await wait(async () => (await count()) === 0);
          app.check(
            "Relative JavaScript needs approval, can be remembered, and is refused again after revocation",
          );
        }
        const next = assetTile("資料.HtM");
        await next.doubleClick();
        const execute = browser.$("button=HTML を実行");
        await execute.waitForDisplayed();
        const started = performance.now();
        iteration = "first";
        await attemptLog("opening", { iteration });
        await execute.click();
        const largePlacement = await htmlPlacement(app, assetId("資料.HtM"));
        await attemptLog("ready", {
          iteration,
          elapsedMs: performance.now() - started,
          placement: largePlacement,
        });
        await searchFor(needle, "1件");
        const metrics = await operation("資料.HtM", "measure");
        const timing = {
          openAndFindMs: Math.round(performance.now() - started),
          guest: JSON.parse(JSON.parse(metrics.text)),
          peakWorkingSet: metrics.metrics,
          placement: largePlacement,
        };
        await attemptLog("measured", { iteration, ...timing });
        await writeFile(
          join(app.run, "html-timing.json"),
          JSON.stringify(timing),
        );
        const largeCapture = await operation("資料.HtM", "snapshot");
        await copyFile(largeCapture.path, join(app.run, "html-tail.png"));
        if (process.env.EAGLECLONE_TEST_HTML_CLIPBOARD === "1") {
          const pasted = await afterPdfClipboardWrite(app, () =>
            operation("資料.HtM", "test-copy"),
          );
          assert.ok(pasted.includes(needle));
        }
        const firstClose = performance.now();
        await attemptLog("closing", { iteration });
        await browser.$('[aria-label="HTML を閉じる"]').click();
        await browser.$(".html-reader").waitForExist({ reverse: true });
        await wait(async () => (await count()) === 0);
        await attemptLog("closed", {
          iteration,
          closeMs: performance.now() - firstClose,
        });
        if (process.env.EAGLECLONE_TEST_HTML_REPEATS === "1") {
          const samples = [];
          for (let attempt = 0; attempt < 10; ++attempt) {
            iteration = attempt + 1;
            await attemptLog("opening", { iteration });
            await assetTile("資料.HtM").doubleClick();
            const execute = browser.$("button=HTML を実行");
            await execute.waitForDisplayed();
            const opening = performance.now();
            await execute.click();
            const placement = await htmlPlacement(app, assetId("資料.HtM"));
            await attemptLog("ready", {
              iteration,
              elapsedMs: performance.now() - opening,
              placement,
            });
            const measurement = await operation("資料.HtM", "measure");
            const openMs = Math.round(performance.now() - opening);
            await attemptLog("measured", {
              iteration,
              openMs,
              peakWorkingSet: measurement.metrics,
              guest: JSON.parse(JSON.parse(measurement.text)),
            });
            const closing = performance.now();
            await attemptLog("closing", { iteration });
            await browser.$('[aria-label="HTML を閉じる"]').click();
            await browser.$(".html-reader").waitForExist({ reverse: true });
            await wait(async () => (await count()) === 0);
            samples.push({
              openMs,
              closeMs: Math.round(performance.now() - closing),
              peakWorkingSet: measurement.metrics,
              placement,
            });
            await attemptLog("closed", { iteration, ...samples.at(-1) });
          }
          await writeFile(
            join(app.run, "html-repeat.json"),
            JSON.stringify(samples, null, 2),
          );
          app.check(
            "Ten large-work sessions opened and their temporary directories were removed",
          );
        }
        assert.equal(received, 0);
        app.check(
          "Sandboxed work: renders and finds script output, moves through the panes and viewer, then closes both sessions",
        );
        if (traced) {
          const folder = join(app.data, "html-works");
          const paths = (await readdir(folder)).filter((file) =>
            /^trace-[a-f0-9]+\.json$/.test(file),
          );
          let sendAttempts = 0;
          for (const file of paths) {
            const log = JSON.parse(await readFile(join(folder, file), "utf8"));
            const kinds = log.constants.logEventTypes;
            const ids = new Set(
              log.events
                .filter((event) =>
                  JSON.stringify(event.params ?? {}).includes(
                    "127.0.0.1:" + port,
                  ),
                )
                .map((event) => event.source.id),
            );
            sendAttempts += log.events.filter(
              (event) =>
                event.type === kinds.UDP_BYTES_SENT &&
                ids.has(event.source.id) &&
                event.params?.byte_count === 20,
            ).length;
          }
          assert.ok(
            sendAttempts > 0,
            "No WebRTC STUN send trace for the controlled loopback endpoint",
          );
          await writeFile(
            join(app.run, "loopback.json"),
            JSON.stringify({ sendAttempts, received }),
          );
          app.check(
            "Verified STUN send attempts and zero packets at the monitored loopback socket",
          );
        } else {
          app.check(
            "Loopback packet result inconclusive without a browser send trace",
          );
        }
      } catch (error) {
        const message = await browser
          .execute(
            () =>
              document.querySelector(".html-reader [role=alert]")
                ?.textContent ?? null,
          )
          .catch(() => null);
        await attemptLog("error", { iteration, error: String(error), message });
        throw error;
      }
    } else {
      assert.equal(await app.ipc("html_preview_available"), false);
      assert.equal(await browser.$("button=HTML を実行").isExisting(), false);
      app.check(
        "Ordinary build: HTML listing and reader placeholder without an execution entry point",
      );
    }
  },
);
