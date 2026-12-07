import assert from "node:assert/strict";
import { join } from "node:path";
import { outlinedPdf, withApp } from "./support/app.mjs";

await withApp(
  "pdf-bookmarks",
  {
    build: (folder) =>
      new Map([
        [
          join(folder, "しおりの検証.pdf"),
          outlinedPdf(true, { bookmarkText: true }),
        ],
      ]),
  },
  async (app) => {
    const dialog = () => app.browser.$(".context-name-dialog");
    const field = () => dialog().$('input[aria-label="名前"]');
    const toolbar = () =>
      app.browser.$('button[aria-keyshortcuts="Control+D"]');
    const page = () => app.browser.$('[aria-label="PDFのページ番号"]');
    const bookmark = (name) =>
      app.browser.$(
        `//ul[@class="pdf-bookmarks"]//button[span[@class="pdf-bookmark-name" and text()="${name}"]]`,
      );
    const menu = () => app.browser.$("[data-context-menu-root]");
    const open = async () => {
      await app.waitTiles(1);
      await app.browser.$(".tile").doubleClick();
      await toolbar().waitForEnabled({ timeout: 30000 });
      await app.browser
        .$('[aria-label="PDFの倍率"]')
        .selectByAttribute("value", "page-fit");
    };
    const go = async (number) => {
      await app.browser.keys(["Control", "g"]);
      await app.browser.keys([String(number), "Enter"]);
      await app.browser.waitUntil(
        async () => (await page().getValue()) === String(number),
      );
    };
    const expectName = async (expected) => {
      await field().waitForDisplayed();
      assert.equal(await field().getValue(), expected);
      assert.deepEqual(
        await app.browser.execute(() => {
          const input = document.querySelector(".context-name-dialog input");
          return [
            document.activeElement === input,
            input.selectionStart,
            input.selectionEnd,
          ];
        }),
        [true, 0, expected.length],
      );
    };
    const save = async () => {
      await dialog().$("button=保存").click();
      await dialog().waitForExist({ reverse: true });
    };
    const menuAction = async (label) => {
      const button = menu().$(`button*=${label}`);
      await button.waitForDisplayed();
      await button.click();
    };
    const showBookmarks = async () => {
      const panel = app.browser.$('[aria-label="PDFのパネル"][aria-pressed]');
      if ((await panel.getAttribute("aria-pressed")) === "false")
        await panel.click();
      const tab = app.browser.$("button=ブックマーク");
      await tab.waitForDisplayed();
      await tab.click();
    };
    const currentHighlight = () =>
      app.browser.execute(() => {
        const highlight = CSS.highlights.get("pdf-bookmark");
        const range = highlight && [...highlight][0];
        if (!range) return null;
        const span = range.startContainer.parentElement.closest(
          '[role="presentation"]',
        );
        const box = range.getBoundingClientRect();
        const viewport = span.closest(".pdf-scroll").getBoundingClientRect();
        return {
          text: range.toString(),
          line: span.textContent,
          page: span.closest(".page").dataset.pageNumber,
          visible: box.top >= viewport.top && box.bottom <= viewport.bottom,
        };
      });
    const expectHighlight = async () => {
      await app.browser.waitUntil(
        async () => (await currentHighlight())?.visible,
      );
      assert.deepEqual(await currentHighlight(), {
        text: "repeat",
        line: "Two repeat there",
        page: "2",
        visible: true,
      });
    };

    await open();
    await go(3);
    await app.browser.keys(["Control", "d"]);
    await expectName("ブックマーク(3)");
    await app.browser.saveScreenshot(join(app.run, "bookmark-dialog.png"));
    await save();
    await go(1);
    await toolbar().click();
    await expectName("ブックマーク(1)");
    await save();
    app.check(
      "Ctrl+D and the toolbar register the current page with the entire default name selected",
    );
    await app.browser
      .$('.pdfViewer [data-page-number="1"]')
      .click({ button: "right" });
    await menuAction("このページをブックマーク");
    await expectName("ブックマーク(1)");
    await dialog().$("button=キャンセル").click();
    await dialog().waitForExist({ reverse: true });
    app.check("The page context menu proposes the clicked page");

    await go(2);
    const line = app.browser
      .$('.pdfViewer [data-page-number="2"] .textLayer')
      .$("span=Two repeat there");
    await line.waitForDisplayed();
    const points = await app.browser.execute(() => {
      const layer = document.querySelector(
        '.pdfViewer [data-page-number="2"] .textLayer',
      );
      const span = [...layer.querySelectorAll("span")].find(
        (span) => span.textContent === "Two repeat there",
      );
      // Text spans may hold letter-spaced runs (pdfTextRuns.ts).
      const point = (element, index) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let last;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (index < node.data.length) return [node, index];
          index -= node.data.length;
          last = node;
        }
        return [last, last.data.length];
      };
      const range = document.createRange();
      range.setStart(...point(span, 4));
      range.setEnd(...point(span, 10));
      const box = range.getBoundingClientRect();
      const y = Math.round((box.top + box.bottom) / 2);
      return {
        from: { x: Math.round(box.left + 1), y },
        to: { x: Math.round(box.right - 1), y },
        middle: { x: Math.round((box.left + box.right) / 2), y },
      };
    });
    const pointer = () => app.browser.action("pointer");
    await pointer()
      .move(points.from)
      .down()
      .move({ ...points.to, duration: 300 })
      .up()
      .perform();
    assert.equal(
      await app.browser.execute(() => window.getSelection().toString()),
      "repeat",
    );
    await pointer()
      .move(points.middle)
      .down({ button: 2 })
      .up({ button: 2 })
      .perform();
    await menuAction("ブックマークに追加");
    await expectName("repeat");
    await field().setValue("本文のしおり");
    await save();
    await bookmark("本文のしおり").waitForDisplayed();
    assert.deepEqual(
      await app.browser.$$(".pdf-bookmark-name").map((item) => item.getText()),
      ["ブックマーク(1)", "本文のしおり", "ブックマーク(3)"],
    );
    assert.equal(
      await bookmark("本文のしおり").$(".pdf-bookmark-excerpt").getText(),
      "repeat",
    );
    await app.browser.saveScreenshot(join(app.run, "bookmark-list.png"));
    await go(1);
    await bookmark("本文のしおり").click();
    assert.equal(await page().getValue(), "2");
    await expectHighlight();
    await app.browser.saveScreenshot(join(app.run, "bookmark-highlight.png"));
    app.check(
      "Mouse selection and right-click capture the second occurrence, restore page 2, and highlight the selected word",
    );

    const scale = () => app.browser.$('[aria-label="PDFの倍率"]');
    await scale().selectByAttribute("value", "1.5");
    await go(1);
    const firstLine = app.browser
      .$('.pdfViewer [data-page-number="1"] .textLayer')
      .$("span=First document page");
    const nextLine = app.browser
      .$('.pdfViewer [data-page-number="2"] .textLayer')
      .$("span=One repeat here");
    await firstLine.waitForDisplayed();
    await nextLine.waitForDisplayed();
    const acrossPoints = await app.browser.execute(() => {
      const box = (number, text) =>
        [
          ...document.querySelectorAll(
            `.pdfViewer [data-page-number="${number}"] .textLayer span`,
          ),
        ]
          .find((span) => span.textContent === text)
          .getBoundingClientRect();
      const a = box(1, "First document page");
      const b = box(2, "One repeat here");
      const point = (box, x) => ({
        x: Math.round(x),
        y: Math.round((box.top + box.bottom) / 2),
      });
      return [
        point(a, a.left + 2),
        point(a, (a.left + a.right) / 2),
        point(b, b.right - 2),
        point(b, (b.left + b.right) / 2),
      ];
    });
    await pointer()
      .move(acrossPoints[0])
      .down()
      .move({ ...acrossPoints[1], duration: 180 })
      .move({ ...acrossPoints[2], duration: 300 })
      .up()
      .perform();
    assert.equal(
      await app.browser.execute(() =>
        window.getSelection().toString().replace(/\s+/g, " ").trim(),
      ),
      "First document page One repeat here",
    );
    await pointer()
      .move(acrossPoints[3])
      .down({ button: 2 })
      .up({ button: 2 })
      .perform();
    await menuAction("ブックマークに追加");
    await expectName("First document page One repeat here");
    await save();
    const across = bookmark("First document page One repeat here");
    await across.click();
    await app.browser.waitUntil(() =>
      app.browser.execute(() => {
        const highlight = CSS.highlights.get("pdf-bookmark");
        return highlight?.size === 2;
      }),
    );
    await across.click({ button: "right" });
    await menuAction("削除");
    await across.waitForExist({ reverse: true });
    app.check(
      "A selection across pages saves a space-separated name and highlights both rendered text ranges",
    );

    const {
      items: [{ id: assetId }],
    } = await app.ipc("query_assets", { text: "", offset: 0 });
    const unavailable = await app.ipc("add_pdf_bookmark", {
      assetId,
      page: 2,
      name: "参照先にないテキスト",
      anchors: [
        { page: 2, text: "This wording is absent", prefix: "", suffix: "" },
      ],
    });
    await bookmark(unavailable.name).click();
    await app.browser.waitUntil(async () => (await page().getValue()) === "2");
    await app.browser.waitUntil(() =>
      app.browser.execute(() =>
        document.body.innerText.includes(
          "ブックマークのテキストが見つかりませんでした。",
        ),
      ),
    );
    assert.equal(await currentHighlight(), null);
    await app.ipc("delete_pdf_bookmark", { assetId, id: unavailable.id });
    await bookmark(unavailable.name).waitForExist({ reverse: true });
    app.check(
      "An unavailable quote still opens its page and reports that the text was not found",
    );

    await app.browser.keys(["Control", "]"]);
    await app.browser.waitUntil(
      async () =>
        (await app.browser
          .$(".pdfViewer .textLayer")
          .getAttribute("data-main-rotation")) === "90",
    );
    await app.browser.$(".pdf-other summary").click();
    await app.browser
      .$(".pdf-view-menu-content")
      .$("button=見開き（表紙を独立）")
      .click();
    await scale().selectByAttribute("value", "0.75");
    await bookmark("本文のしおり").click();
    await expectHighlight();
    await app.browser.waitUntil(async () => !(await currentHighlight()), {
      timeout: 6500,
    });
    app.check(
      "The same text is highlighted after changing rotation, spread and magnification, and the highlight expires",
    );

    const main = await app.browser.getWindowHandle();
    await app.browser.$('[aria-label="別ウインドウで開く"]').click();
    await app.browser.waitUntil(
      async () => (await app.browser.getWindowHandles()).length === 2,
    );
    const separate = (await app.browser.getWindowHandles()).find(
      (handle) => handle !== main,
    );
    // Opening the separate viewer closes the original reader. Reopen it before
    // editing so both windows have already loaded the same list.
    await app.browser.switchToWindow(main);
    await open();
    await bookmark("本文のしおり").waitForDisplayed();
    await app.browser.switchToWindow(separate);
    await bookmark("本文のしおり").waitForDisplayed();
    await bookmark("本文のしおり").click({ button: "right" });
    await menuAction("名前を変更");
    await expectName("本文のしおり");
    await field().setValue("変更したしおり");
    await save();
    await bookmark("ブックマーク(3)").click({ button: "right" });
    await menuAction("削除");
    await bookmark("ブックマーク(3)").waitForExist({ reverse: true });
    await app.browser.switchToWindow(main);
    await bookmark("変更したしおり").waitForDisplayed();
    await bookmark("ブックマーク(3)").waitForExist({ reverse: true });
    app.check(
      "The separate window shows the same bookmarks and changes update the open main viewer",
    );

    await app.browser.switchToWindow(separate);
    await app.browser.keys("Escape");
    await app.browser.waitUntil(
      async () => (await app.browser.getWindowHandles()).length === 1,
    );
    await app.browser.switchToWindow(main);
    await app.restart();
    await open();
    await showBookmarks();
    await bookmark("変更したしおり").waitForDisplayed();
    assert.deepEqual(
      await app.browser.$$(".pdf-bookmark-name").map((item) => item.getText()),
      ["ブックマーク(1)", "変更したしおり"],
    );
    app.check("Renamed and deleted entries persist across a real app restart");
    await app.browser.$('[aria-label="4ペインに切り替える"]').click();
    await app.browser.$(".explorer-resizer").waitForDisplayed();
    await showBookmarks();
    await bookmark("変更したしおり").click();
    await expectHighlight();
    app.check("The same bookmark opens and highlights the text in four panes");
  },
);
