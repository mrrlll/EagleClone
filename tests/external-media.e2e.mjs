import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { fixture, outlinedPdf, root, withApp } from "./support/app.mjs";

const run = promisify(execFile);
const exe = join(root, "target/debug/eagleclone.exe");
function media(args) {
  return execFileSync(
    "ffmpeg",
    ["-v", "error", "-nostdin", ...args, "pipe:1"],
    {
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
}

await withApp(
  "external-media",
  {
    register: false,
    build: async (folder) =>
      new Map([
        [join(folder, "動く画像.gif"), await fixture("hover.gif")],
        [join(folder, "文書.pdf"), outlinedPdf()],
        [join(folder, "書体.ttf"), await fixture("preview-fixture.ttf")],
        [join(folder, "計算.xlsx"), await fixture("excel-formulas.xlsx")],
        [join(folder, "表.csv"), Buffer.from("name,count\nfixture,42\n")],
        [
          join(folder, "音.wav"),
          media([
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=mono",
            "-t",
            "1",
            "-f",
            "wav",
          ]),
        ],
        [
          join(folder, "動画.avi"),
          media([
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=160x90:r=10:d=1",
            "-c:v",
            "mpeg4",
            "-f",
            "avi",
          ]),
        ],
      ]),
  },
  async (app) => {
    const browser = app.browser;
    const settings = await app.ipc("get_settings");
    settings.general.externalSeparateWindow = true;
    await app.ipc("save_settings", { settings });
    const main = await browser.getWindowHandle();
    const associations = String.raw`HKCU\Software\EagleCloneTest\AssociationFixture\Software\EagleCloneTest\Capabilities\FileAssociations`;
    const formats = async () => {
      try {
        const { stdout } = await run("reg.exe", ["query", associations], {
          windowsHide: true,
        });
        return stdout.split(/\r?\n/).filter((line) => line.includes("REG_SZ"))
          .length;
      } catch (error) {
        if (error.code === 1) return 0;
        throw error;
      }
    };
    try {
      await app.ipc("set_file_associations", { enabled: true });
      assert.equal(await formats(), 40);
      await app.ipc("set_plugin_enabled", { id: "sheets", enabled: true });
      assert.equal(await formats(), 44);
      await app.ipc("set_plugin_enabled", { id: "sheets", enabled: false });
      assert.equal(await formats(), 40);
      await app.ipc("set_plugin_enabled", { id: "sheets", enabled: true });
      assert.equal(await formats(), 44);
      await app.ipc("set_file_associations", { enabled: true });
      assert.equal(await formats(), 44);
    } finally {
      await app.ipc("set_file_associations", { enabled: false });
    }
    assert.equal(await formats(), 0);
    app.check("隔離レジストリで候補の登録、プラグイン切替、再登録と解除");
    const launch = (filename) =>
      run(exe, [filename], {
        cwd: app.originals,
        env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: app.data },
        windowsHide: true,
      });
    const open = async (filename, ready) => {
      await launch(filename);
      await browser.waitUntil(
        async () => (await browser.getWindowHandles()).length === 2,
      );
      const viewer = (await browser.getWindowHandles()).find(
        (handle) => handle !== main,
      );
      await browser.switchToWindow(viewer);
      await browser.$(".viewer-window .external-status").waitForDisplayed();
      await ready();
      await browser
        .$(".viewer-window header button[aria-label='ウィンドウを閉じる']")
        .click();
      await browser.switchToWindow(main);
      await browser.waitUntil(
        async () => (await browser.getWindowHandles()).length === 1,
      );
      app.check(filename);
    };
    const waitForMedia = (selector) =>
      browser.waitUntil(
        () =>
          browser.execute((selector) => {
            const player = document.querySelector(selector);
            return player?.readyState >= 2 && !player.error;
          }, selector),
        { timeout: 30000 },
      );
    await open("動く画像.gif", () =>
      browser.$(".full-image[data-loaded]").waitForDisplayed(),
    );
    await open("文書.pdf", () =>
      browser.$(".pdf-reader canvas").waitForDisplayed(),
    );
    await open("表.csv", async () => {
      await browser.waitUntil(async () =>
        (await browser.$(".viewer-window").getText()).includes(
          "保存されません",
        ),
      );
    });
    await open("書体.ttf", () =>
      browser.$('.font-status[data-ready="true"]').waitForDisplayed(),
    );
    await open("計算.xlsx", () =>
      browser.$(".sheet-view input.sheet-formula[readonly]").waitForDisplayed(),
    );
    await open("音.wav", () => waitForMedia("audio"));
    await open("動画.avi", async () => {
      await waitForMedia("video");
      assert.match(
        await browser.$("video").getAttribute("src"),
        /compatible=1/,
      );
      await browser.saveScreenshot(join(app.run, "compatible-video.png"));
    });

    await launch("表.csv");
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2);
    const external = (await browser.getWindowHandles()).find((handle) => handle !== main);
    await browser.switchToWindow(external);
    await browser.$("button=インポート").click();
    await browser.waitUntil(async () => {
      const handles = await browser.getWindowHandles();
      return !handles.includes(external) && handles.length === 2;
    });
    const registered = (await browser.getWindowHandles()).find((handle) => handle !== main);
    await browser.switchToWindow(registered);
    await browser.$(".sheet-view input.sheet-formula:not([readonly])").waitForDisplayed();
    assert.equal(await browser.$(".external-status").isExisting(), false);
    await browser.switchToWindow(main);
    await launch("表.csv");
    assert.equal((await browser.getWindowHandles()).length, 2);
    app.check("別ウインドウから CSV をインポートし、同じ原本は登録済みのウインドウを再利用");
  },
);
