import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fixture, outlinedPdf, studies, withApp } from "./support/app.mjs";

await withApp(
  "media-viewer-layout",
  {
    port: 4575,
    build: async (folder) =>
      new Map([
        ...studies(folder, 1),
        [join(folder, "3ページ.pdf"), outlinedPdf(true)],
        [join(folder, "アニメーション.gif"), await fixture("hover.gif")],
        [join(folder, "アニメーション.apng"), await fixture("hover.apng")],
        [
          join(folder, "音声.wav"),
          execFileSync("ffmpeg", [
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=5",
            "-f",
            "wav",
            "pipe:1",
          ]),
        ],
        [
          join(folder, "動画.mp4"),
          execFileSync("ffmpeg", [
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=160x90:r=10:d=3",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "frag_keyframe+empty_moov",
            "-f",
            "mp4",
            "pipe:1",
          ]),
        ],
      ]),
  },
  async (app) => {
    const { browser } = app;
    const tile = (name) =>
      browser.$(
        `.//button[contains(@class, "tile") and contains(., "${name}")]`,
      );
    const open = async (name) => {
      await tile(name).waitForDisplayed();
      await tile(name).doubleClick();
    };
    const page = () => browser.$('[aria-label="PDFのページ番号"]');
    const media = () => browser.$(".image-viewer .full-image[data-loaded]");
    const layoutButton = (count) =>
      browser.$(`[aria-label="${count}ペインに切り替える"]`);
    const waitVideo = (selector) =>
      browser.waitUntil(() =>
        browser.execute((selector) => {
          const video = document.querySelector(selector);
          return !!video && !video.error && video.readyState >= 2;
        }, selector),
      );

    assert.equal(
      (await app.ipc("get_settings")).preview.mediaDisplay,
      "overlay",
    );
    await open("3ページ.pdf");
    await layoutButton(4).click();
    await browser.$("main[data-explorer-position]").waitForDisplayed();
    await page().waitForEnabled();
    await page().click();
    await browser.keys(["Control", "a"]);
    await browser.keys("3");
    await browser.keys("Enter");
    await browser.waitUntil(async () => (await page().getValue()) === "3");
    const pdf = await browser.$(".pdf-reader");
    async function samePdf() {
      assert.equal((await browser.$(".pdf-reader")).elementId, pdf.elementId);
      assert.equal(await page().getValue(), "3");
      assert.equal(
        await browser
          .$("main[data-explorer-position] .folder-view")
          .isDisplayed(),
        true,
      );
    }

    await open("アニメーション.gif");
    await browser.$(".image-popup .full-image[data-loaded]").waitForDisplayed();
    await samePdf();
    await browser.keys("Escape");
    await browser.$(".image-popup").waitForExist({ reverse: true });
    await samePdf();
    app.check(
      "The default image overlay closes back to the same PDF at page 3",
    );

    await open("動画.mp4");
    await waitVideo(".image-dialog video");
    await samePdf();
    await browser.$('[aria-label="プレビューを閉じる"]').click();
    await browser.$(".image-dialog").waitForExist({ reverse: true });
    await samePdf();
    app.check(
      "The default video overlay loads and closes without replacing the PDF",
    );

    await open("音声.wav");
    const audio = () => browser.$(".audio-player");
    await audio().waitForDisplayed();
    await browser.waitUntil(() =>
      browser.execute(() => {
        const player = document.querySelector(".audio-player audio");
        return !!player && player.readyState >= 2 && !player.paused;
      }),
    );
    await samePdf();
    await audio().$('[aria-label="プレイヤーを閉じる"]').click();
    await audio().waitForExist({ reverse: true });
    app.check(
      "The existing audio player plays while the same PDF remains on page 3",
    );

    await browser.keys(["Control", ","]);
    const settings = browser.$(".settings-dialog");
    await settings
      .$('.//button[@role="tab" and normalize-space(.)="プレビュー"]')
      .click();
    await settings.$('.//label[contains(., "ビューアーに表示")]').click();
    await settings.$("button=変更を保存").click();
    await settings.waitForExist({ reverse: true });
    assert.equal(
      (await app.ipc("get_settings")).preview.mediaDisplay,
      "viewer",
    );

    await open("アニメーション.gif");
    await media().waitForDisplayed();
    assert.equal(await browser.$(".pdf-reader").isExisting(), false);
    assert.equal(await browser.$(".image-popup").isExisting(), false);
    const stage = () => browser.$(".image-viewer .image-popup-stage");
    const scale = Number(await stage().getAttribute("data-scale"));
    await browser.$('.image-viewer [aria-label="拡大"]').click();
    await browser.waitUntil(
      async () => Number(await stage().getAttribute("data-scale")) > scale,
    );
    await browser.$(".image-viewer").$("button=静止表示").click();
    await browser.waitUntil(async () =>
      (await media().getAttribute("src")).includes("animate=0"),
    );
    await browser.$(".image-viewer").$("button=アニメーションを再生").click();
    await browser.waitUntil(async () =>
      (await media().getAttribute("src")).includes("animate=1"),
    );
    await open("01 Studio 1.svg");
    await media().waitForDisplayed();
    await browser.waitUntil(async () => (await media().getSize("width")) > 100);
    await browser.saveScreenshot(join(app.run, "image-in-viewer.png"));
    await open("アニメーション.apng");
    await media().waitForDisplayed();
    assert.equal(await media().getAttribute("alt"), "アニメーション.apng");
    await browser.$(".image-viewer").$("button=静止表示").click();
    await browser.waitUntil(async () =>
      (await media().getAttribute("src")).includes("animate=0"),
    );
    app.check(
      "Viewer mode replaces the PDF, with image zoom and GIF/APNG animation controls",
    );

    await open("動画.mp4");
    await waitVideo(".video-viewer video");
    await layoutButton(3).click();
    await browser.$(".folder-view").waitForDisplayed({ reverse: true });
    await waitVideo(".video-viewer video");
    await browser.$('[aria-label="フォルダの一覧に戻る"]').click();
    await open("アニメーション.gif");
    await media().waitForDisplayed();
    assert.equal(await browser.$(".folder-view").isDisplayed(), false);
    app.check(
      "Video uses the inline viewer, and images also open there in three-pane mode",
    );
  },
);
