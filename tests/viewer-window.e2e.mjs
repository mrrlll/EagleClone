import assert from "node:assert/strict";
import { join } from "node:path";
import { outlinedPdf, studies, twoPagePdf, withApp } from "./support/app.mjs";

await withApp(
  "viewer-window",
  {
    port: 4571,
    build: (folder) =>
      new Map([
        ...studies(join(folder, "資料"), 1),
        [join(folder, "三ページ.pdf"), outlinedPdf(true)],
        [join(folder, "別のPDF.pdf"), twoPagePdf()],
      ]),
  },
  async (app) => {
    const { browser, ipc } = app;
    const main = await browser.getWindowHandle();
    const page = () => browser.$('[aria-label="PDFのページ番号"]');
    const waitPage = (number) =>
      browser.waitUntil(
        async () => (await page().getValue()) === String(number),
      );
    const handles = () => browser.getWindowHandles();
    const waitWindows = (count) =>
      browser.waitUntil(async () => (await handles()).length === count);
    const { items } = await ipc("query_assets", { text: "", offset: 0 });
    const assetId = items.find((item) => item.name === "三ページ.pdf").id;
    const secondId = items.find((item) => item.name === "別のPDF.pdf").id;

    await app.search("三ページ");
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    await browser.$(".tile").doubleClick();
    const next = () => browser.$('[aria-label="PDFの次のページ"]');
    await next().waitForEnabled();
    await next().click();
    await waitPage(2);
    await next().click();
    await waitPage(3);
    await browser.$('[aria-label="別ウインドウで開く"]').click();
    await waitWindows(2);
    await browser.switchToWindow(main);
    await browser.$(".folder-view").waitForDisplayed();
    await browser.$(".pdf-reader").waitForExist({ reverse: true });
    const popup = (await handles()).find((handle) => handle !== main);

    await ipc("open_viewer_window", { assetId });
    assert.deepEqual(new Set(await handles()), new Set([main, popup]));
    app.check(
      "The popup button returns to the list and opening the same ID reuses its window",
    );

    await browser.switchToWindow(popup);
    await browser.$(".viewer-window .pdf-reader").waitForDisplayed();
    await waitPage(3);
    await browser.waitUntil(() =>
      browser.execute(() => {
        const scroll = document
          .querySelector(".pdf-scroll")
          .getBoundingClientRect();
        const third = document
          .querySelector('.pdfViewer [data-page-number="3"]')
          .getBoundingClientRect();
        return third.top >= scroll.top - 8 && third.top < scroll.top + 40;
      }),
    );
    assert.equal(await browser.$(".sidebar").isExisting(), false);
    assert.equal(await browser.$(".inspector").isExisting(), false);
    await browser.saveScreenshot(join(app.run, "viewer-window.png"));
    app.check(
      "The separate viewer restores the third page and has no side panes",
    );

    await browser.switchToWindow(main);
    await ipc("open_viewer_window", { assetId: secondId });
    await waitWindows(3);
    const second = (await handles()).find(
      (handle) => handle !== main && handle !== popup,
    );
    await browser.switchToWindow(second);
    await browser.$(".viewer-window .pdf-reader").waitForDisplayed();
    await browser.keys("Escape");
    await browser.switchToWindow(main);
    await waitWindows(2);
    app.check("Another asset opens a second viewer and Escape closes it");

    await app.clearSearch();
    await browser.$(".sidebar").$("button*=Studio Studies").click();
    await browser.$(".subfolder-card").waitForDisplayed();
    await browser.$(".subfolder-card").doubleClick();
    await browser.waitUntil(async () =>
      (await browser.$(".location-title").getText()).includes("資料"),
    );
    assert.ok((await handles()).includes(popup));
    app.check(
      "The main window navigates into another folder while the PDF stays open",
    );

    await browser.switchToWindow(popup);
    await browser.$('[aria-label="ウィンドウを閉じる"]').click();
    await browser.switchToWindow(main);
    await waitWindows(1);
    await ipc("open_viewer_window", { assetId });
    await waitWindows(2);
    await browser.switchToWindow(main);
    const [source] = await ipc("sources");
    await ipc("remove_source", { path: source.path });
    await waitWindows(1);
    app.check(
      "The window closes from its title bar or when the asset is removed",
    );
  },
);
