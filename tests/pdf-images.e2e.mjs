import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";
import { embeddedImagesPdf, jpeg } from "./support/pdf-images.mjs";

const pdf = embeddedImagesPdf();
const menuItems = ["画像を保存", "画像をコピー", "ライブラリに取り込む"];
await withApp(
  "pdf-images",
  {
    build: (folder) => new Map([[join(folder, "埋め込み画像.pdf"), pdf]]),
  },
  async ({ browser, originals, ipc, waitTiles, check }) => {
    await waitTiles(1);
    await browser.$(".tile").doubleClick();
    const next = () => browser.$('[aria-label="PDFの次のページ"]');
    await next().waitForEnabled({ timeout: 30000 });
    const item = (label) =>
      browser.$(
        `//*[@role="menuitem" and span/span[@class="context-label" and text()="${label}"]]`,
      );
    const menu = () => browser.$('[aria-label="PDFの操作"]');
    const rightClick = async (page, u, v) => {
      const canvas = browser.$(
        `.page[data-page-number="${page}"] .canvasWrapper canvas`,
      );
      await canvas.waitForDisplayed();
      const point = await browser.execute(
        (page, u, v) => {
          const r = document
            .querySelector(`.page[data-page-number="${page}"] .canvasWrapper`)
            .getBoundingClientRect();
          return {
            x: Math.round(r.left + u * r.width),
            y: Math.round(r.top + v * r.height),
          };
        },
        page,
        u,
        v,
      );
      await browser
        .action("pointer")
        .move(point)
        .down({ button: 2 })
        .up({ button: 2 })
        .perform();
      await menu().waitForDisplayed();
    };
    async function checkRevealToast(text, screenshot) {
      const toast = browser.$(
        `//div[@role="status" and span[text()="${text}"]]`,
      );
      await toast.$("button=フォルダを開く").waitForDisplayed();
      if (screenshot) await browser.saveScreenshot(screenshot);
    }
    const waitToast = (text) =>
      browser
        .$(`//div[contains(@class,"toast")]/span[text()="${text}"]`)
        .waitForDisplayed();
    const jpgClick = () => rightClick(1, 0.18, 0.22);
    await jpgClick();
    for (const label of menuItems)
      await item(label).$("svg.icon").waitForDisplayed();
    if (process.env.EAGLECLONE_PDF_SCREENSHOT) {
      await browser.saveScreenshot(process.env.EAGLECLONE_PDF_SCREENSHOT);
    }
    await item(menuItems[0]).click();
    await checkRevealToast(
      "埋め込み画像_p1_1.jpg を保存しました",
      process.env.EAGLECLONE_PDF_SAVE_SCREENSHOT,
    );
    assert.deepEqual(
      await readFile(join(originals, "埋め込み画像_p1_1.jpg")),
      jpeg,
    );
    await jpgClick();
    await item(menuItems[0]).click();
    await waitToast("埋め込み画像_p1_1 (2).jpg を保存しました");
    assert.deepEqual(
      await readFile(join(originals, "埋め込み画像_p1_1 (2).jpg")),
      jpeg,
    );
    check(
      "JPEG is saved next to the PDF, byte-identical and numbered on collision",
    );

    await rightClick(1, 0.34, 0.22); // Overlap: the later RGB image must win.
    await item(menuItems[0]).click();
    await waitToast("埋め込み画像_p1_2.png を保存しました");
    const rgb = await readFile(join(originals, "埋め込み画像_p1_2.png"));
    assert.deepEqual([rgb.readUInt32BE(16), rgb.readUInt32BE(20)], [19, 13]);

    await rightClick(1, 0.78, 0.22);
    await item(menuItems[0]).click();
    await waitToast("埋め込み画像_p1_3.png を保存しました");
    const alpha = await readFile(join(originals, "埋め込み画像_p1_3.png"));
    const decoded = await browser.executeAsync((base64, done) => {
      const image = new Image();
      image.onerror = () => done(null);
      image.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
        done([image.width, image.height, pixels[3], pixels[4 * 10 + 3]]);
      };
      image.src = "data:image/png;base64," + base64;
    }, alpha.toString("base64"));
    assert.deepEqual(decoded, [17, 11, 0, 128]);
    check(
      "overlapping and masked images export at native resolution with alpha",
    );

    await rightClick(1, 0.4, 0.7);
    await item("このページをブックマーク").waitForDisplayed();
    for (const label of menuItems)
      assert.equal(await item(label).isExisting(), false);
    await browser.keys("Escape");
    const before = await ipc("file_clipboard_sequence");
    await jpgClick();
    await item(menuItems[1]).click();
    await waitToast("画像をコピーしました");
    const clipboard = await ipc("read_file_clipboard");
    assert.notEqual(clipboard.sequence, before);
    assert.equal(clipboard.image, true);
    assert.deepEqual(clipboard.paths, []);
    const draft = await ipc("prepare_clipboard_capture");
    assert.deepEqual([draft.width, draft.height], [37, 23]);
    await ipc("discard_clipboard_capture", { id: draft.id });
    check("blank paper has page actions only, and copy publishes an OS image");

    await next().click();
    await rightClick(2, 0.44, 0.4);
    await item(menuItems[2]).click();
    await checkRevealToast(
      "埋め込み画像_p2_1.png をライブラリに取り込みました",
      process.env.EAGLECLONE_PDF_IMPORT_SCREENSHOT,
    );
    const [source] = await ipc("sources");
    const registered = await ipc("query_assets", {
      text: "埋め込み画像_p2_1",
      offset: 0,
      source: source.path,
    });
    assert.ok(
      registered.items.some(({ path }) =>
        path.endsWith("埋め込み画像_p2_1.png"),
      ),
    );
    assert.deepEqual(await readFile(join(originals, "埋め込み画像.pdf")), pdf);
    check(
      "image on the rotated page is imported into the PDF's reference folder",
    );

    await browser.$('[aria-label="PDFの前のページ"]').click();
    await browser.$('[aria-label="4ペインに切り替える"]').click();
    await browser.$(".folder-view").waitForDisplayed();
    await browser.$('[aria-label="3ペインに切り替える"]').waitForDisplayed();
    await browser.waitUntil(() =>
      browser.execute(() => {
        const page = document.querySelector(
          '.page[data-page-number="1"] .canvasWrapper',
        );
        const pane = page?.closest(".inline-reader-pane");
        if (!pane) return false;
        const r = page.getBoundingClientRect();
        return pane.contains(
          document.elementFromPoint(
            r.left + r.width * 0.18,
            r.top + r.height * 0.22,
          ),
        );
      }),
    );
    await jpgClick();
    for (const label of menuItems) await item(label).waitForDisplayed();
    await browser.keys("Escape");
    check("image actions are available in the four-pane reader");

    const main = await browser.getWindowHandle();
    const assets = await ipc("query_assets", {
      text: "埋め込み画像.pdf",
      offset: 0,
    });
    const pdfAsset = assets.items.find(
      (asset) => asset.name === "埋め込み画像.pdf",
    );
    assert.ok(pdfAsset);
    await ipc("open_viewer_window", { assetId: pdfAsset.id });
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 2,
    );
    const handle = (await browser.getWindowHandles()).find((id) => id !== main);
    await browser.switchToWindow(handle);
    try {
      await next().waitForEnabled({ timeout: 30000 });
      await jpgClick();
      for (const label of menuItems) await item(label).waitForDisplayed();
    } finally {
      await browser.closeWindow();
      await browser.switchToWindow(main);
    }
    check("image actions are available in the separate reader window");
  },
);
