import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir, rename, writeFile, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { withApp } from "./support/app.mjs";
import { afterPdfClipboardWrite } from "./support/pdf-clipboard.mjs";
import { verifyHtmlHost } from "../scripts/verify-html-host.mjs";

const binary = resolve(process.env.EAGLECLONE_TEST_HTML_BINARY ?? "");
assert.ok(
  (await readFile(binary)).includes(
    Buffer.from("local.eagleclone.desktop.html-candidate"),
  ),
  "This GUI check must use the isolated release candidate binary",
);
const packageRoot = dirname(binary);
const layout = process.env.EAGLECLONE_TEST_HTML_LAYOUT ?? "unpacked";
assert.match(layout, /^(unpacked|nsis)$/);
const packageInfo = await verifyHtmlHost(join(packageRoot, "html-host"));
const command = promisify(execFile);
const large = process.env.EAGLECLONE_TEST_HTML_LARGE;

await withApp(
  "html-package",
  {
    binary,
    packageData: join(packageRoot, "candidate-data"),
    runPrefix: "html-package-" + layout + (large ? "-large-" : "-"),
    build: async (folder) =>
      new Map([
        [
          join(folder, "static.HTML"),
          Buffer.from("<meta charset=utf-8><p>Synthetic static paragraph</p>"),
        ],
        [
          join(folder, "work.HtM"),
          Buffer.from(`<!doctype html><meta charset="utf-8">
      <button style="width:200px;height:30px">Compute</button>
      <input type=file><p id="chosen">No file</p>
      <script>
        document.querySelector("button").onclick = event => {
          event.currentTarget.textContent = "Bundled JS " + (6 * 7) + " trusted " + event.isTrusted;
        };
        document.querySelector("input").onchange = async event => {
          document.querySelector("#chosen").textContent = await event.target.files[0]?.text();
        };
      </script>`),
        ],
        [join(folder, "sample.txt"), Buffer.from("Bundled selection marker")],
        ...(large ? [[join(folder, "large.HTML"), await readFile(large)]] : []),
      ]),
  },
  async (app) => {
    let { browser } = app;
    const workspace = join(app.data, "html-works");
    const sessions = async () =>
      (await readdir(workspace).catch(() => [])).filter((name) =>
        /^session-/.test(name),
      );
    const native = async (options = []) =>
      JSON.parse(
        (
          await command(
            "pwsh.exe",
            [
              "-NoProfile",
              "-File",
              join(import.meta.dirname, "support", "html-packaged-surface.ps1"),
              "-Workspace",
              workspace,
              ...options,
            ],
            { windowsHide: true, timeout: 20_000 },
          )
        ).stdout,
      );
    const results = [];
    async function visible() {
      const reader = browser.$('.html-reader-surface[data-ready="true"]');
      const ready = await browser.waitUntil(
        async () => {
          const failure = await browser.$(".html-reader [role=alert]");
          if (await failure.isDisplayed())
            return { error: await failure.getText() };
          return (await reader.isDisplayed()) && { error: null };
        },
        { timeout: 50_000 },
      );
      if (ready.error) throw Error(ready.error);
      // The host's readiness is separate from foreground placement in Windows.
      // Observe the actual surface before sending any pointer or keyboard event.
      let measured = await native(["-Focus"]);
      await browser
        .waitUntil(
          async () => {
            if (!measured.hit) measured = await native(["-Focus"]);
            return measured.hit;
          },
          {
            timeout: 15_000,
            timeoutMsg: "The packaged guest did not receive the Win32 hit test",
          },
        )
        .catch(async (error) => {
          await writeFile(
            join(app.run, "failed-placement.json"),
            JSON.stringify(measured, null, 2),
          );
          throw error;
        });
      assert.equal(
        measured.broker.toLowerCase(),
        join(
          packageRoot,
          "html-host",
          packageInfo.buildId,
          "HtmlHost.exe",
        ).toLowerCase(),
      );
      assert.ok(
        measured.hostPolicy.some(
          (file) =>
            dirname(file).toLowerCase() ===
            dirname(measured.executable).toLowerCase(),
        ),
      );
      const bounds = await browser.execute(() => {
        const box = document
          .querySelector(".html-reader-surface")
          .getBoundingClientRect();
        return [box.x, box.y, box.width, box.height].map((value) =>
          Math.round(value * devicePixelRatio),
        );
      });
      assert.ok(measured.hit && measured.child && measured.parent);
      for (const [i, key] of ["x", "y", "width", "height"].entries())
        assert.ok(Math.abs(measured[key] - bounds[i]) <= 2, key);
      return measured;
    }
    async function select(name) {
      const page = await app.ipc("query_assets", { text: name, offset: 0 });
      const asset = page.items.find((item) => item.name === name);
      await browser.$(`.tile[data-asset-id="${asset.id}"]`).doubleClick();
      await browser.$("button=HTML を実行").waitForDisplayed();
      return asset.id;
    }
    async function open(name) {
      await select(name);
      const start = performance.now();
      await browser.$("button=HTML を実行").click();
      const placement = await visible();
      results.push({
        file: name,
        visibleMs: Math.round(performance.now() - start),
        placement,
      });
      return placement;
    }
    async function find(word) {
      const field = browser.$('input[aria-label="作品内を検索"]');
      if (!(await field.isExisting())) await browser.$("button=検索").click();
      await field.setValue(word);
      await browser.$(".html-reader form button[type=submit]").click();
      await browser.waitUntil(
        async () =>
          (await browser.$(".html-reader form [role=status]").getText()) ===
          "1件",
      );
    }
    async function close() {
      await browser.$('[aria-label="HTML を閉じる"]').click();
      await browser.$(".html-reader").waitForExist({ reverse: true });
      await browser.waitUntil(async () => (await sessions()).length === 0, {
        timeout: 30_000,
      });
    }

    const staticAsset = await select("static.HTML");
    assert.deepEqual(await sessions(), []);
    const versionDir = join(packageRoot, "html-host", packageInfo.buildId);
    const tamper = join(versionDir, "unexpected.dll");
    await writeFile(tamper, "Synthetic unexpected package file", {
      flag: "wx",
    });
    try {
      await browser.$("button=HTML を実行").click();
      await browser
        .$(".html-reader [role=alert]")
        .waitForDisplayed({ timeout: 20_000 });
      assert.match(
        await browser.$(".html-reader [role=alert]").getText(),
        /同梱 HTML ホスト/,
      );
      assert.deepEqual(await sessions(), []);
    } finally {
      await unlink(tamper);
    }
    const target = join(versionDir, "HtmlHost.deps.json");
    await rename(target, target + ".hidden");
    try {
      await browser.$("button=HTML を実行").click();
      await browser
        .$(".html-reader [role=alert]")
        .waitForDisplayed({ timeout: 20_000 });
      assert.match(
        await browser.$(".html-reader [role=alert]").getText(),
        /同梱 HTML ホスト/,
      );
      assert.deepEqual(await sessions(), []);
    } finally {
      await rename(target + ".hidden", target);
    }
    await close();

    await open("static.HTML");
    await assert.rejects(rename(target, target + ".hidden"), (error) =>
      ["EACCES", "EPERM", "EBUSY"].includes(error.code),
    );
    await find("Synthetic static paragraph");
    await assert.rejects(
      app.ipc("html_preview", {
        assetId: staticAsset,
        operation: "test-copy",
        options: null,
      }),
    );
    await native(["-Click", "-X", "30", "-Y", "20"]);
    const copied = await afterPdfClipboardWrite(app, () =>
      native(["-Copy", "-X", "30", "-Y", "20"]),
    );
    assert.ok(copied.includes("Synthetic static paragraph"));
    await close();
    await rename(target, target + ".hidden");
    await rename(target + ".hidden", target);
    const three = await open("work.HtM");
    await native(["-Click", "-X", "30", "-Y", "20"]);
    await find("Bundled JS 42 trusted true");
    await native(["-Click", "-X", "247", "-Y", "20"]);
    await browser.$("button=入力ファイルを1件選ぶ").waitForDisplayed();
    const selectInput = command(
      "pwsh.exe",
      [
        "-NoProfile",
        "-File",
        join(import.meta.dirname, "support", "html-native-dialog.ps1"),
        "-Title",
        "作品に渡すファイルを1件選択",
        "-Fixture",
        join(app.originals, "sample.txt"),
      ],
      { windowsHide: true, timeout: 20_000 },
    );
    await browser.execute(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "入力ファイルを1件選ぶ")
        .click(),
    );
    await selectInput;
    await browser
      .$("button=入力ファイルを1件選ぶ")
      .waitForExist({ reverse: true });
    await visible();
    await find("Bundled selection marker");
    await browser.saveScreenshot(join(app.run, "package-app.png"));
    await browser.$('[aria-label="4ペインに切り替える"]').click();
    await browser.$(".folder-view").waitForDisplayed();
    const four = await visible();
    assert.equal(four.child, three.child);
    assert.equal(four.parent, three.parent);
    const main = await browser.getWindowHandle();
    await browser.$('[aria-label="別ウインドウで開く"]').click();
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 2,
    );
    await browser.switchToWindow(
      (await browser.getWindowHandles()).find((handle) => handle !== main),
    );
    await browser.$("button=HTML を実行").click();
    const popup = await visible();
    assert.equal(popup.child, four.child);
    assert.notEqual(popup.parent, four.parent);
    await browser.saveScreenshot(join(app.run, "package-popup.png"));
    await browser.$('[aria-label="HTML を閉じる"]').click();
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 1,
    );
    await browser.switchToWindow(main);
    await browser.waitUntil(async () => (await sessions()).length === 0);
    if (large) {
      await open("large.HTML");
      const start = performance.now();
      await find("Synthetic paragraph 128");
      results.at(-1).findMs = Math.round(performance.now() - start);
      await browser.saveScreenshot(join(app.run, "package-large.png"));
      await close();
      app.check(
        "The 200.2 MiB package fixture opened, found its last paragraph and cleaned up",
      );
    }
    browser = await app.restart();
    assert.deepEqual(await sessions(), []);
    await writeFile(
      join(app.run, "package.json"),
      JSON.stringify({ layout, packageInfo, results, four, popup }, null, 2),
    );
    app.check(
      "Unlisted/missing host file refused; verified static HTML and JS start in a native child without private IPC",
    );
    app.check("OS clipboard, single-file chooser, and cleanup confirmed");
  },
);
