// The PDF reader in the real app: it opens in the centre pane without
// disturbing the side panes, with outline, text selection, search and page
// navigation, and Esc, the sidebar or the back button return to the list.
import { afterPdfClipboardWrite } from "./support/pdf-clipboard.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { outlinedPdf, studies, withApp } from "./support/app.mjs";

await withApp(
  "pdf-reader",
  {
    build: (folder) =>
      new Map([
        ...studies(folder, 4),
        [join(folder, "三ページ.pdf"), outlinedPdf(true, { links: true })],
        [
          join(folder, "ラベル付き.pdf"),
          outlinedPdf(true, { outline: false, labels: true }),
        ],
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
    const page = () => browser.$('[aria-label="PDFのページ番号"]');
    const scale = () => browser.$('[aria-label="PDFの倍率"]');
    const scrollPosition = () =>
      browser.execute(() => document.querySelector(".pdf-scroll").scrollTop);
    const documentFocused = () =>
      browser.execute(() => document.activeElement.matches(".pdf-scroll"));
    const checkContextSelection = async (label) => {
      const rect = await browser.execute(() => {
        const area = document
          .querySelector(".pdf-scroll")
          .getBoundingClientRect();
        const span = [
          ...document.querySelectorAll('.textLayer span[role="presentation"]'),
        ].find((s) => {
          const r = s.getBoundingClientRect();
          return (
            s.textContent.length > 6 &&
            r.left >= area.left &&
            r.right <= area.right &&
            r.top >= area.top &&
            r.bottom <= area.bottom
          );
        });
        if (!span) return null;
        // Text spans may hold letter-spaced runs (pdfTextRuns.ts).
        const point = (element, index) => {
          const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
          );
          let last;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (index < node.data.length) return [node, index];
            index -= node.data.length;
            last = node;
          }
          return [last, last.data.length];
        };
        const range = document.createRange();
        range.setStart(...point(span, 0));
        range.setEnd(...point(span, 6));
        const r = range.getBoundingClientRect();
        return { left: r.left, right: r.right, y: (r.top + r.bottom) / 2 };
      });
      assert.ok(rect, `${label}: visible PDF text`);
      await browser
        .action("pointer")
        .move({ x: Math.round(rect.left + 1), y: Math.round(rect.y) })
        .down()
        .move({
          x: Math.round(rect.right - 1),
          y: Math.round(rect.y),
          duration: 200,
        })
        .up()
        .perform();
      const selected = await browser.execute(() =>
        window.getSelection().toString(),
      );
      assert.ok(selected, `${label}: mouse selection`);
      await browser
        .action("pointer")
        .move({
          x: Math.round((rect.left + rect.right) / 2),
          y: Math.round(rect.y),
        })
        .down({ button: 2 })
        .up({ button: 2 })
        .perform();
      const menu = browser.$('[aria-label="PDFの操作"]');
      await menu.waitForDisplayed();
      const painted = await browser.execute(() => {
        const h = CSS.highlights.get("pdf-context-selection");
        const range = h && [...h][0];
        return (
          range && {
            text: range.toString(),
            color: getComputedStyle(
              range.startContainer.parentElement,
              "::highlight(pdf-context-selection)",
            ).backgroundColor,
          }
        );
      });
      assert.equal(painted?.text, selected);
      assert.equal(painted.color, "rgba(53, 139, 213, 0.5)");
      await browser.keys("コピー");
      assert.equal(await menu.$("button=コピー").isDisplayed(), true);
      await browser.keys("Escape");
      await menu.waitForExist({ reverse: true });
      await browser.waitUntil(
        async () =>
          (await browser.execute(() => window.getSelection().toString())) ===
          selected,
      );
    };
    const fitsWidth = () =>
      browser.execute(() => {
        const area = document.querySelector(".pdf-scroll");
        return area.scrollWidth <= area.clientWidth;
      });
    await browser.$(".pdf-outline").waitForDisplayed();
    const chapter = () =>
      browser.$('[role="treeitem"][aria-label="Chapter one"]');
    const second = () =>
      browser.$('[role="treeitem"][aria-label="Second section"]');
    assert.equal(await second().isExisting(), false);
    await browser.waitUntil(fitsWidth);
    assert.ok(await documentFocused());
    const openingPosition = await scrollPosition();
    await browser.keys("PageDown");
    await browser.waitUntil(
      async () => (await scrollPosition()) > openingPosition,
    );
    await browser.keys("Home");
    await browser.waitUntil(async () => (await page().getValue()) === "1");
    const originalSize = await browser.getWindowSize();
    await browser.setWindowSize(900, originalSize.height);
    await browser.waitUntil(fitsWidth);
    await browser.setWindowSize(originalSize.width, originalSize.height);
    await browser.waitUntil(fitsWidth);
    app.check(
      "Width fit follows the outline and window size; PageDown works on open",
    );

    await scale().selectByAttribute("value", "page-fit");
    await browser.keys(["Control", "g"]);
    await browser.keys(["1", "Enter"]);
    assert.ok(await documentFocused());
    await browser.keys("PageDown");
    await browser.waitUntil(async () => (await page().getValue()) === "2");
    await browser.keys(["Control", "g"]);
    await browser.keys(["9", "9", "Enter"]);
    assert.equal(await page().getValue(), "2");
    assert.equal(await page().getAttribute("aria-invalid"), "true");
    app.check(
      "Page entry refocuses the document and marks out-of-range values",
    );
    const controls = await browser.execute(() =>
      [
        ...document.querySelectorAll(
          ".pdf-toolbar-group > button:not(.pdf-history-back), .pdf-other summary",
        ),
      ].map((button) => ({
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
    await browser.keys(["Control", "g"]);
    await browser.keys(["1", "Enter"]);
    await browser.waitUntil(
      async () => (await chapter().getAttribute("aria-current")) === "location",
    );
    await browser.execute(() =>
      document.querySelector('[role="treeitem"]').focus(),
    );
    if ((await chapter().getAttribute("aria-expanded")) === "true")
      await browser.keys("ArrowLeft");
    assert.equal(await second().isExisting(), false);
    await browser.keys("ArrowRight");
    await second().waitForExist();
    await browser.keys("ArrowDown");
    await browser.keys("Enter");
    await browser.waitUntil(
      async () =>
        (await browser.$('[aria-label="PDFのページ番号"]').getValue()) === "2",
    );
    assert.equal(await second().getAttribute("aria-current"), "location");
    await browser.waitUntil(() =>
      browser.execute(() =>
        document.querySelector(".pdf-scroll").contains(document.activeElement),
      ),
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
    await browser.keys(["Control", "f"]);
    await browser.$('[aria-label="PDF内を検索"]').setValue("Second");
    await browser.waitUntil(
      async () => (await browser.$$(".pdf-reader .highlight")).length > 0,
    );
    const search = () => browser.$('[aria-label="PDF内を検索"]');
    const findStatus = () => browser.$(".pdf-find-status").getText();
    await browser.keys("F3");
    await browser.waitUntil(async () =>
      (await findStatus()).includes("先頭に戻りました"),
    );
    await browser.keys(["Shift", "F3"]);
    await browser.waitUntil(async () =>
      (await findStatus()).includes("末尾に戻りました"),
    );
    await search().setValue("zzzqqq");
    await browser.waitUntil(async () => (await findStatus()).includes("0件"));
    await browser.keys("Escape");
    assert.equal(await search().getValue(), "");
    assert.equal(await browser.$(".pdf-reader").isDisplayed(), true);
    await browser.waitUntil(
      async () => (await browser.$$(".pdf-reader .highlight")).length === 0,
    );
    await browser.keys("Escape");
    assert.ok(await documentFocused());
    await browser.saveScreenshot(join(run, "pdf-reader-three-pane.png"));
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

    const panel = () => browser.$(".pdf-panel");
    const panelToggle = () => browser.$('button[aria-label="PDFのパネル"]');
    const thumbnails = () =>
      browser.$(".pdf-panel-tabs").$("button=サムネイル");
    await browser.$(".tile").doubleClick();
    await panel().waitForDisplayed();
    await thumbnails().click();
    await browser
      .$('.pdf-thumbnails [aria-current="page"] canvas[data-rendered]')
      .waitForExist();
    await browser.$(".pdf-thumbnails").$("button=2").click();
    await browser.waitUntil(async () => (await page().getValue()) === "2");
    await browser.execute(() =>
      document.querySelector(".pdf-panel-resizer").focus(),
    );
    await browser.keys("ArrowRight");
    await browser.waitUntil(
      async () => Math.round((await panel().getSize()).width) === 246,
    );
    await panelToggle().click();
    await panel().waitForExist({ reverse: true });
    await browser.$('[aria-label="フォルダの一覧に戻る"]').click();
    await app.search("ラベル付き");
    const labeledTile = browser.$(
      '//button[contains(@class,"tile") and contains(.,"ラベル付き.pdf")]',
    );
    await labeledTile.waitForDisplayed();
    await labeledTile.doubleClick();
    await panelToggle().waitForEnabled();
    assert.equal(await panel().isExisting(), false);
    await panelToggle().click();
    assert.equal(await thumbnails().getAttribute("aria-selected"), "true");
    assert.equal(Math.round((await panel().getSize()).width), 246);
    await browser.keys(["Control", "g"]);
    await browser.keys(["i", "i", "Enter"]);
    await browser.waitUntil(async () => (await page().getValue()) === "ii");
    assert.equal(await browser.$(".pdf-page-count").getText(), "(2 / 3)");
    app.check(
      "Rendered thumbnails, selected page, global panel settings and printed page labels",
    );

    await browser.$('[aria-label="4ペインに切り替える"]').click();
    await browser.$(".explorer-resizer").waitForDisplayed();
    await panel().waitForDisplayed();
    await browser.$(".pdf-panel-resizer").waitForExist({ reverse: true });
    await page().click();
    await browser.keys(["i", "Enter"]);
    await browser.waitUntil(async () => (await page().getValue()) === "i");
    await scale().selectByAttribute("value", "page-width");
    const fitsBesidePanel = () =>
      browser.execute(() => {
        const panel = document
          .querySelector(".pdf-panel")
          ?.getBoundingClientRect();
        const scroll = document.querySelector(".pdf-scroll");
        const page = scroll?.querySelector('.page[data-page-number="1"]');
        if (!panel || !page?.querySelector("canvas")) return false;
        const area = scroll.getBoundingClientRect();
        const paper = page.getBoundingClientRect();
        return (
          panel.right <= area.left + 0.5 &&
          paper.left >= area.left - 0.5 &&
          paper.right <= area.left + scroll.clientWidth + 0.5 &&
          paper.width >= scroll.clientWidth - 44 &&
          scroll.scrollWidth <= scroll.clientWidth
        );
      });
    const waitForPanelFit = () =>
      browser.waitUntil(fitsBesidePanel, {
        timeoutMsg:
          "The open panel covers the PDF or the PDF exceeds the reading width",
      });
    await waitForPanelFit();
    await checkContextSelection("four panes");
    const toolbar = () => browser.$(".pdf-toolbar");
    assert.ok((await toolbar().getSize()).height < 60);
    await browser.saveScreenshot(join(run, "pdf-reader-four-pane.png"));
    await browser.setWindowSize(originalSize.width - 160, originalSize.height);
    await waitForPanelFit();
    await browser.saveScreenshot(
      join(run, "pdf-reader-four-pane-narrower.png"),
    );
    await browser.setWindowSize(originalSize.width, originalSize.height);
    await waitForPanelFit();
    await browser.$(".pdf-thumbnails").$("button=iii").click();
    await panel().waitForExist({ reverse: true });
    assert.equal(await page().getValue(), "iii");
    assert.equal(await search().isDisplayed(), false);
    await browser.keys(["Control", "f"]);
    await search().waitForDisplayed();
    await browser.keys("Escape");
    await search().waitForDisplayed({ reverse: true });
    app.check(
      "In four panes the PDF fits visibly beside the open panel through resizes, selection closes the panel, and Ctrl+F opens compact search",
    );

    const main = await browser.getWindowHandle();
    await browser.$('[aria-label="別ウインドウで開く"]').click();
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 2,
    );
    const separate = (await browser.getWindowHandles()).find(
      (handle) => handle !== main,
    );
    await browser.switchToWindow(separate);
    await page().waitForEnabled();
    await browser.waitUntil(async () => (await page().getValue()) === "iii");
    await checkContextSelection("separate window");
    await browser.saveScreenshot(join(run, "pdf-reader-separate-window.png"));
    await browser.keys("Escape");
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 1,
    );
    await browser.switchToWindow(main);
    app.check(
      "The separate viewer restores its page and shared panel preferences",
    );

    await app.search("三ページ");
    const outlineTile = () =>
      browser.$(
        '//button[contains(@class,"tile") and contains(.,"三ページ.pdf")]',
      );
    await outlineTile().waitForDisplayed();
    await outlineTile().doubleClick();
    await page().waitForEnabled();
    await browser.$('[aria-label="3ペインに切り替える"]').click();
    await browser.$(".explorer-resizer").waitForExist({ reverse: true });
    await browser.execute(() => document.querySelector(".pdf-scroll").focus());
    await browser.keys("Home");
    await scale().selectByAttribute("value", "page-fit");
    await browser.execute(() => {
      const app = window.__TAURI_INTERNALS__;
      const nativeFetch = window.fetch.bind(window);
      const openLink = app.convertFileSrc("open_link", "ipc");
      window.pdfOpenedUrls = [];
      window.fetch = (url, options) => {
        if (url === openLink) {
          window.pdfOpenedUrls.push(JSON.parse(options.body).url);
          return Promise.resolve(
            new Response("null", {
              headers: {
                "Tauri-Response": "ok",
                "Content-Type": "application/json",
              },
            }),
          );
        }
        return nativeFetch(url, options);
      };
    });
    const annotations = () =>
      browser.$('.pdfViewer .page[data-page-number="1"]');
    const external = () =>
      annotations().$('a[title*="https://example.com/pdf"]');
    await external().waitForDisplayed();
    assert.match(await external().getAttribute("title"), /既定のアプリで開く/);
    await external().click();
    await browser.waitUntil(async () =>
      (await browser.execute(() => window.pdfOpenedUrls)).includes(
        "https://example.com/pdf",
      ),
    );
    const denied = () => annotations().$('a[title*="ftp://example.com/file"]');
    await denied().click();
    assert.deepEqual(await browser.execute(() => window.pdfOpenedUrls), [
      "https://example.com/pdf",
    ]);
    await annotations().$("[data-internal-link] a").click();
    await browser.waitUntil(thirdPage);
    const back = () => browser.$('[aria-label="1 ページへ戻る"]');
    await back().click();
    await browser.waitUntil(async () => (await page().getValue()) === "1");
    await browser.keys(["Alt", "ArrowRight"]);
    await browser.waitUntil(thirdPage);
    await browser.keys(["Alt", "ArrowLeft"]);
    await browser.waitUntil(async () => (await page().getValue()) === "1");
    await browser.keys(["Control", "g"]);
    await browser.keys(["2", "Enter"]);
    await browser.waitUntil(async () => (await page().getValue()) === "2");
    await browser.keys(["Alt", "ArrowLeft"]);
    await browser.waitUntil(async () => (await page().getValue()) === "1");
    app.check(
      "Allowed external URL handed to native opener, FTP blocked, internal and input jumps can be reversed",
    );

    const viewMenu = () => browser.$('[aria-label="PDFの表示と操作"]');
    await viewMenu().click();
    await browser
      .$(".pdf-view-menu-content")
      .$("button=見開き（表紙を独立）")
      .click();
    assert.equal((await browser.$$(".pdfViewer .spread")).length, 2);
    await viewMenu().click();
    await browser.$(".pdf-view-menu-content").$("button=ページ単位").click();
    await browser.waitUntil(
      async () => (await browser.$$(".pdfViewer .page")).length === 1,
    );
    await browser.keys("ArrowRight");
    await browser.waitUntil(
      async () => (await browser.$$(".pdfViewer .page")).length === 2,
    );
    const rotation = () =>
      browser.$(".pdfViewer .textLayer").getAttribute("data-main-rotation");
    await browser.keys(["Control", "]"]);
    await browser.waitUntil(async () => (await rotation()) === "90");
    await browser.keys("Escape");
    await browser.$(".pdf-reader").waitForExist({ reverse: true });
    await outlineTile().doubleClick();
    await page().waitForEnabled();
    await browser.waitUntil(async () => (await rotation()) === "90");
    assert.equal((await browser.$$(".pdfViewer .spread")).length, 1);
    await viewMenu().click();
    assert.equal(
      await browser
        .$(".pdf-view-menu-content")
        .$("button=ページ単位")
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.equal(
      await browser
        .$(".pdf-view-menu-content")
        .$("button=見開き（表紙を独立）")
        .getAttribute("aria-pressed"),
      "true",
    );
    await browser.saveScreenshot(join(run, "pdf-reader-display-menu.png"));
    await browser.keys("Escape");
    await browser.keys(["Control", "g"]);
    await browser.keys(["1", "Enter"]);
    await browser.waitUntil(async () => (await page().getValue()) === "1");
    const selectFirstPageText = () =>
      browser.waitUntil(() =>
        browser.execute(() => {
          const span = document.querySelector(
            '.pdfViewer [data-page-number="1"] .textLayer span',
          );
          if (!span) return false;
          const range = document.createRange();
          range.selectNodeContents(span);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          return selection.toString().includes("First document page");
        }),
      );
    await selectFirstPageText();
    await browser.execute(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (value) => {
            window.pdfCopied = value;
          },
        },
      });
    });
    await annotations().click({ button: "right" });
    const context = () => browser.$('[aria-label="PDFの操作"]');
    await context().$("button=コピー").click();
    assert.equal(
      await browser.execute(() => window.pdfCopied),
      "First document page",
    );
    // Real mouse: drag across two lines, then right-click inside the selection.
    const lineBox = (text) =>
      browser.execute((text) => {
        const span = [
          ...document.querySelectorAll(".pdfViewer .textLayer span"),
        ].find((s) => s.textContent.includes(text));
        const r = span.getBoundingClientRect();
        return { l: r.left, t: r.top, r: r.right, b: r.bottom };
      }, text);
    const joinedMenuFlow = async (label) => {
      await browser.execute(() => window.getSelection().removeAllRanges());
      const first = await lineBox("First document");
      const next = await lineBox("Internal");
      await browser
        .action("pointer")
        .move({ x: Math.round(first.l + 2), y: Math.round(first.t + 2) })
        .down()
        .move({
          x: Math.round(next.r - 2),
          y: Math.round(next.b - 2),
          duration: 200,
        })
        .up()
        .perform();
      const raw = await browser.execute(() => window.getSelection().toString());
      assert.match(raw, /First/);
      assert.match(raw, /\n/, `${label}: selection spans two lines`);
      const rightClick = (x, y) =>
        browser
          .action("pointer")
          .move({ x: Math.round(x), y: Math.round(y) })
          .down({ button: 2 })
          .up({ button: 2 })
          .perform();
      await rightClick((next.l + next.r) / 2, (next.t + next.b) / 2);
      await context().waitForDisplayed();
      assert.equal(await context().$("button=コピー").isExisting(), true);
      await browser.saveScreenshot(
        join(run, `pdf-reader-copy-joined-menu-${label}.png`),
      );
      const painted = await browser.execute((expected) => {
        const highlight = CSS.highlights.get("pdf-context-selection");
        const span =
          highlight && [...highlight][0].startContainer.parentElement;
        return {
          range:
            highlight &&
            [...highlight].some(
              (range) =>
                range.toString().replace(/\s/g, "") ===
                expected.replace(/\s/g, ""),
            ),
          color:
            span &&
            getComputedStyle(span, "::highlight(pdf-context-selection)")
              .backgroundColor,
          focused: document.activeElement.getAttribute("aria-label"),
        };
      }, raw);
      assert.equal(painted.range, true);
      assert.equal(painted.color, "rgba(53, 139, 213, 0.5)");
      assert.equal(painted.focused, "メニューの操作を検索");
      await browser.keys("Escape");
      await context().waitForExist({ reverse: true });
      await browser.waitUntil(
        async () =>
          (await browser.execute(() => window.getSelection().toString())) ===
          raw,
      );
      await rightClick((next.l + next.r) / 2, (next.t + next.b) / 2);
      await context().waitForDisplayed();
      const copied = await afterPdfClipboardWrite(app, async () => {
        await context().$("button=段落を保ってコピー").click();
        await browser.waitUntil(
          async () =>
            (await browser.execute(() => window.getSelection().toString())) ===
            raw,
        );
      });
      // A 12 pt line, then a 9 pt one: another paragraph, so the break
      // stays (pdf-paragraph-copy covers the joining).
      assert.match(
        copied,
        /First document page\nIn/,
        `${label}: the break between the two lines stays`,
      );
      await context().waitForExist({ reverse: true });
      // Right-clicking with nothing selected offers neither copy item.
      await browser.execute(() => window.getSelection().removeAllRanges());
      await rightClick((first.l + first.r) / 2, (first.t + first.b) / 2);
      await context().waitForDisplayed();
      assert.equal(
        await context().$("button=段落を保ってコピー").isExisting(),
        false,
      );
      assert.equal(await context().$("button=コピー").isExisting(), false);
      await browser.keys("Escape");
    };
    await browser.keys(["Control", "["]);
    await browser.waitUntil(async () => (await rotation()) === "0");
    await joinedMenuFlow("upright");
    await browser.keys(["Control", "]"]);
    await browser.waitUntil(async () => (await rotation()) === "90");
    await joinedMenuFlow("rotated");
    await selectFirstPageText();
    await annotations().click({ button: "right" });
    await context().$("button=この語で文書内を検索").click();
    assert.equal(await search().getValue(), "First document page");
    await annotations().click({ button: "right" });
    await context().$("button=このページ番号をコピー").click();
    assert.equal(await browser.execute(() => window.pdfCopied), "1");
    await annotations().click({ button: "right" });
    await context().$("button*=左に回転").click();
    await browser.waitUntil(async () => (await rotation()) === "0");
    await browser.execute(() => delete navigator.clipboard);
    app.check(
      "Facing and page-by-page modes and rotation survive reopening; context menu copies text and page number, searches selected text and rotates",
    );
  },
);
