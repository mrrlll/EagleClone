import { pasteClipboard } from "./support/pdf-clipboard.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";
import { pdfReadingPoint } from "./support/pdf-reading-point.mjs";
import { readingPdf } from "./support/reading-pdf.mjs";

await withApp(
  "pdf-readings-windows",
  {
    build: (folder) =>
      new Map([[join(folder, "別窓コピー.pdf"), readingPdf()]]),
  },
  async (app) => {
    const { browser } = app;
    await app.waitTiles(1);
    await browser.$(".tile").doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();
    const main = await browser.getWindowHandle();
    const {
      items: [{ id: assetId }],
    } = await app.ipc("query_assets", { text: "", offset: 0 });
    await app.ipc("open_viewer_window", { assetId });
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 2,
    );
    const separate = (await browser.getWindowHandles()).find(
      (handle) => handle !== main,
    );
    await browser.switchToWindow(separate);
    await browser.$(".pdf-reader").waitForDisplayed();
    await pdfReadingPoint(browser, 1, "小鳥遊");
    await browser.switchToWindow(main);
    await browser.$(".pdf-scroll").click();

    async function race(phrase, newer, pasteBeforeRelease) {
      // Keep the OS clipboard real. Only hold the local analyzer's HTTP response
      // so the old copy attempts its publish after the real newer Ctrl+C.
      await browser.execute(() => {
        const fetch = window.fetch;
        delete window.resumePdfCopy;
        delete window.pdfCopyAccepted;
        window.fetch = async (url, options) => {
          const response = await fetch(url, options);
          if (
            typeof url === "string" &&
            url.endsWith("/analyse_pdf_readings")
          ) {
            await new Promise((resume) => {
              window.resumePdfCopy = resume;
            });
          } else if (
            typeof url === "string" &&
            url.endsWith("/copy_pdf_text_if_current")
          ) {
            window.pdfCopyAccepted = await response.clone().json();
            window.fetch = fetch;
          }
          return response;
        };
      });
      const target = await pdfReadingPoint(browser, 1, phrase, phrase.length);
      await browser
        .action("pointer")
        .move(target)
        .down({ button: 2 })
        .up({ button: 2 })
        .perform();
      await browser
        .$('[aria-label="PDFの操作"]')
        .$("button=ふりがな付きでコピー")
        .click();
      await browser.waitUntil(
        () => browser.execute(() => typeof window.resumePdfCopy === "function"),
        { timeout: 30000 },
      );
      await browser.$(".pdf-reading-progress").waitForDisplayed();

      await browser.switchToWindow(separate);
      await browser.$(".pdf-scroll").click();
      await pdfReadingPoint(browser, 1, newer, newer.length);
      await browser.keys(["Control", "c"]);
      if (pasteBeforeRelease)
        assert.equal((await pasteClipboard(browser)).trimEnd(), newer);
      await browser.switchToWindow(main);
      await browser.$(".pdf-scroll").click();
      assert.equal(await browser.execute(() => document.hasFocus()), true);
      await browser.execute(() => window.resumePdfCopy());
      await browser.$(".pdf-reading-progress").waitForExist({ reverse: true });
      assert.equal(await browser.execute(() => window.pdfCopyAccepted), false);
      assert.equal((await pasteClipboard(browser)).trimEnd(), newer);
    }

    await race("深淵アビスを覗く", "小鳥遊", true);
    // The newer copy must win even before any consumer has pasted it.
    await race("一色です", "深淵", false);

    await browser.switchToWindow(separate);
    await browser.$(".pdf-scroll").click();
    await browser.keys("Escape");
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 1,
    );
    await browser.switchToWindow(main);
    app.check(
      "別WebViewのCtrl+Cを優先。先に貼り付けた場合と未貼り付けの場合の両方で、元の窓へ戻った後も実際のCtrl+Vは新しい内容",
    );
  },
);
