// The PDF reader in the real app: it opens in the centre pane without
// disturbing the side panes, with outline, text selection, search and page
// navigation, and Esc, the sidebar or the back button return to the list.
import assert from "node:assert/strict";
import { join } from "node:path";
import { outlinedPdf, studies, withApp } from "./support/app.mjs";

await withApp(
  "pdf-reader",
  {
    port: 4517,
    build: (folder) =>
      new Map([
        ...studies(folder, 4),
        [join(folder, "三ページ.pdf"), outlinedPdf(true)],
      ]),
  },
  async (app) => {
    const { browser, run } = app;
    await app.waitTiles(4);
    await app.search("三ページ");
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    await browser.$(".tile").click();
    await browser.$(".inspector-format-details summary").click();
    await browser.waitUntil(async () => {
      const info = await browser.$(".inspector-format-details").getText();
      return (
        /ページ数\s+3\b/.test(info) &&
        /1ページ目\s+[\d.]+ × [\d.]+ mm/.test(info)
      );
    });
    app.check("inspector shows the PDF page count and first page dimensions");
    // pdf.js's stylesheet must not touch the app around the reader: it once
    // resized and shifted the left pane, and that stayed after closing.
    const paneLayout = () =>
      browser.execute(() => {
        const box = (selector) => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return [r.left, r.top, r.width, r.height].map(Math.round).join(",");
        };
        const style = getComputedStyle(document.querySelector(".sidebar"));
        return {
          sidebar: box(".sidebar"),
          inspector: box(".inspector"),
          sidebarBorder: style.borderTopWidth + " " + style.borderRadius,
          colorScheme: getComputedStyle(document.documentElement).colorScheme,
        };
      });
    const before = await paneLayout();
    await browser.$(".tile").doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();
    await browser
      .$('[aria-label="PDFの次のページ"]')
      .waitForEnabled({ timeout: 30000 });
    const controls = await browser.execute(() =>
      [...document.querySelectorAll(".pdf-toolbar button")].map((button) => ({
        text: button.textContent.trim(),
        icon: !!button.querySelector("svg.icon"),
        label: button.getAttribute("aria-label"),
        title: button.getAttribute("title"),
      })),
    );
    assert.ok(
      controls.every(
        (button) => !button.text && button.icon && button.label && button.title,
      ),
    );
    const wheel = (deltaY, ctrlKey) =>
      browser.execute(
        (deltaY, ctrlKey) => {
          const area = document.querySelector(".pdf-scroll");
          const rect = area.getBoundingClientRect();
          const event = new WheelEvent("wheel", {
            deltaY,
            ctrlKey,
            bubbles: true,
            cancelable: true,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
          });
          return {
            prevented: !area.dispatchEvent(event),
            scale: document.querySelector('[aria-label="PDFの倍率"]').value,
          };
        },
        deltaY,
        ctrlKey,
      );
    const scaleValue = async () =>
      Number(await browser.$('[aria-label="PDFの倍率"]').getValue());
    await browser.$('[aria-label="PDFの倍率"]').selectByAttribute("value", "1");
    assert.equal((await wheel(-120, true)).prevented, true);
    await browser.waitUntil(async () => (await scaleValue()) > 1);
    const zoomed = await scaleValue();
    await wheel(120, true);
    await browser.waitUntil(async () => (await scaleValue()) < zoomed);
    assert.equal((await wheel(120, false)).prevented, false);
    const scrollPosition = () =>
      browser.execute(() => document.querySelector(".pdf-scroll").scrollTop);
    const beforeScroll = await scrollPosition();
    const scrollRect = await browser.execute(() => {
      const rect = document
        .querySelector(".pdf-scroll")
        .getBoundingClientRect();
      return {
        x: Math.round(rect.left + rect.width / 2),
        y: Math.round(rect.top + rect.height / 2),
      };
    });
    await browser.performActions([
      {
        type: "wheel",
        id: "pdf-wheel",
        actions: [
          {
            type: "scroll",
            x: scrollRect.x,
            y: scrollRect.y,
            deltaX: 0,
            deltaY: 160,
            duration: 100,
          },
        ],
      },
    ]);
    await browser.releaseActions();
    await browser.waitUntil(
      async () => (await scrollPosition()) > beforeScroll,
    );
    await wheel(-100000, true);
    await browser.waitUntil(async () => (await scaleValue()) === 25);
    await wheel(100000, true);
    await browser.waitUntil(async () => (await scaleValue()) === 0.1);
    await browser.$('[aria-label="PDFの倍率"]').selectByAttribute("value", "1");
    app.check("PDF toolbar icons and Ctrl+wheel zoom limits");
    await browser.$(".pdf-outline").waitForDisplayed();
    await browser.$('[aria-label="Chapter oneを折りたたむ"]').click();
    assert.equal(
      await browser.$(".pdf-outline").$("button=Second section").isExisting(),
      false,
    );
    await browser.$('[aria-label="Chapter oneを展開"]').click();
    await browser.$(".pdf-outline").$("button=Second section").click();
    await browser.waitUntil(
      async () =>
        (await browser.$('[aria-label="PDFのページ番号"]').getValue()) === "2",
    );
    app.check(
      "PDF outline hierarchy, collapse/expand and destination navigation",
    );

    await browser.waitUntil(
      async () => (await browser.$$(".pdf-reader .textLayer span")).length >= 2,
      { timeout: 30000 },
    );
    const selectedText = await browser.execute(() => {
      const span = [
        ...document.querySelectorAll(".pdf-reader .textLayer span"),
      ].find((s) => s.textContent.includes("Second"));
      if (!span) return "";
      const range = document.createRange();
      range.selectNodeContents(span);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.toString();
    });
    assert.ok(selectedText.includes("Second"));
    assert.equal((await browser.$$(".pdfViewer .page")).length, 3);
    await browser.$('[aria-label="PDF内を検索"]').setValue("Second");
    await browser.waitUntil(
      async () => (await browser.$$(".pdf-reader .highlight")).length > 0,
    );
    await browser.saveScreenshot(join(run, "pdf-reader.png"));
    app.check(
      "PDF.js continuous pages, selectable text, document search and page navigation",
    );

    assert.equal(
      await browser.execute(
        () => document.querySelector(".pdf-reader").closest("main")?.tagName,
      ),
      "MAIN",
    );
    assert.equal(await browser.$(".sidebar").isDisplayed(), true);
    assert.equal(await browser.$(".inspector").isDisplayed(), true);
    assert.deepEqual(await paneLayout(), before, "panes unchanged while open");
    const edges = await browser.execute(() => {
      const m = document.querySelector("main").getBoundingClientRect();
      const s = document.querySelector(".sidebar").getBoundingClientRect();
      return {
        mainLeft: Math.round(m.left),
        sidebarRight: Math.round(s.right),
      };
    });
    assert.ok(
      edges.mainLeft >= edges.sidebarRight - 1,
      "centre pane overlaps the sidebar: " + JSON.stringify(edges),
    );
    const page = () => browser.$('[aria-label="PDFのページ番号"]');
    const scale = () => browser.$('[aria-label="PDFの倍率"]');
    await scale().selectByAttribute("value", "1.5");
    const thirdPage = async () => (await page().getValue()) === "3";
    await page().click();
    await browser.keys(["Control", "a"]);
    await browser.keys("3");
    await browser.keys("Enter");
    await browser.waitUntil(thirdPage);
    await browser.keys("Escape");
    await browser.$(".pdf-reader").waitForExist({ reverse: true });
    assert.deepEqual(
      await paneLayout(),
      before,
      "panes unchanged after closing",
    );
    await browser.$(".tile").doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();
    await browser.waitUntil(thirdPage);
    assert.equal(await scale().getValue(), "1.5");
    app.check("Reopening the PDF restores its third page and zoom");
    await browser.$(".sidebar-views .nav-row").click();
    await browser.$(".pdf-reader").waitForExist({ reverse: true });
    await browser.$(".tile").doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();
    await browser.$('[aria-label="フォルダの一覧に戻る"]').click();
    await browser.$(".pdf-reader").waitForExist({ reverse: true });
    app.check(
      "PDF embedded in center pane without disturbing the side panes; Esc, sidebar and back button restore the folder view",
    );
  },
);
