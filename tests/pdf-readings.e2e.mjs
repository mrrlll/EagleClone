import assert from "node:assert/strict";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { withApp } from "./support/app.mjs";
import { readingPdf } from "./support/reading-pdf.mjs";

await withApp(
  "pdf-readings",
  {
    build: (folder) =>
      new Map([[join(folder, "読みの試料.pdf"), readingPdf()]]),
  },
  async (app) => {
    let { browser } = app;
    const { run } = app;
    const [original] = app.files.keys();
    const originalModified = (await stat(original)).mtimeMs;
    await app.waitTiles(1);
    await browser.$(".tile").doubleClick();
    let pdf = browser.$(".pdf-reader");
    await pdf.waitForDisplayed();
    await pdf
      .$('[aria-label="PDFの倍率"]')
      .selectByAttribute("value", "page-fit");
    await browser.execute(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text) => {
            window.pdfCopied = text;
          },
        },
      });
    });

    const point = async (page, search, select = 0) => {
      let result;
      await browser.waitUntil(async () => {
        result = await browser.execute(
          (page, search, select) => {
            const layer = document.querySelector(
              `.pdfViewer [data-page-number="${page}"] .textLayer`,
            );
            if (!layer) return null;
            const box = layer.getBoundingClientRect();
            if (box.top >= innerHeight || box.bottom <= 0) return null;
            const walker = document.createTreeWalker(
              layer,
              NodeFilter.SHOW_TEXT,
            );
            const nodes = [];
            for (let node = walker.nextNode(); node; node = walker.nextNode())
              nodes.push(node);
            const all = nodes.map((node) => node.data).join("");
            const start = all.indexOf(search);
            if (start < 0) return null;
            const pos = (index) => {
              for (const node of nodes) {
                if (index < node.length) return [node, index];
                index -= node.length;
              }
              return [nodes.at(-1), nodes.at(-1).length];
            };
            const range = document.createRange();
            range.setStart(...pos(start));
            range.setEnd(...pos(start + (select || 1)));
            if (select) {
              window.getSelection().removeAllRanges();
              window.getSelection().addRange(range);
            }
            const rect = range.getClientRects()[0];
            return rect
              ? {
                  x: Math.round((rect.left + rect.right) / 2),
                  y: Math.round((rect.top + rect.bottom) / 2),
                }
              : null;
          },
          page,
          search,
          select,
        );
        return !!result;
      });
      return result;
    };
    const bubble = () => browser.$('[aria-label="PDFの読み"]');
    const hover = async (page, phrase) => {
      await browser.execute(() => {
        document.querySelector(".pdf-scroll").focus();
        window.getSelection().removeAllRanges();
      });
      const location = await point(page, phrase);
      await browser.action("pointer").move(location).perform();
      const start = performance.now();
      await browser.action("key").down("\uE00A").perform(true);
      await bubble().waitForDisplayed({ timeout: 7000 });
      return Math.round(performance.now() - start);
    };
    const altUp = () => browser.action("key").up("\uE00A").perform();
    const closeBubble = async () => {
      await browser.keys("Escape");
      await altUp();
      await bubble().waitForExist({ reverse: true });
      assert.equal(await pdf.isDisplayed(), true);
    };

    const warmup = await hover(1, "深淵");
    assert.match(await bubble().getText(), /アビス.*原文のルビ/s);
    await browser.saveScreenshot(join(run, "pdf-reading-source.png"));
    const box = await bubble().getLocation();
    await browser
      .action("pointer")
      .move({ x: Math.round(box.x + 12), y: Math.round(box.y + 12) })
      .perform(true);
    await altUp();
    await browser.pause(450);
    await bubble().$("button=修正／登録").click();
    const editor = () => browser.$(".pdf-reading-editor");
    await editor().waitForDisplayed();
    assert.equal(await editor().$('input[type="radio"]').isSelected(), true);
    const field = editor().$('input[aria-label="読み"]');
    await field.click();
    await browser.keys(["Control", "a"]);
    await browser.keys("Backspace");
    await field.addValue("しんえん");
    await browser.saveScreenshot(join(run, "pdf-reading-editor.png"));
    await editor().$("button=保存").click();
    await editor().waitForExist({ reverse: true, timeout: 12000 });

    const localMs = await hover(1, "深淵");
    assert.match(await bubble().getText(), /しんえん.*ここだけの修正/s);
    await closeBubble();

    async function copyAt(page, search, units, expected) {
      const target = await point(page, search, units);
      await browser.execute(() => {
        window.pdfCopied = undefined;
      });
      await browser
        .action("pointer")
        .move(target)
        .down({ button: 2 })
        .up({ button: 2 })
        .perform();
      const menu = browser.$('[aria-label="PDFの操作"]');
      await menu.waitForDisplayed();
      await menu.$("button=ふりがな付きでコピー").click();
      await browser.waitUntil(
        async () =>
          typeof (await browser.execute(() => window.pdfCopied)) === "string",
      );
      assert.equal(await browser.execute(() => window.pdfCopied), expected);
    }
    await copyAt(
      1,
      "深淵アビスを覗く",
      "深淵アビスを覗く".length,
      "深淵（しんえん）を覗（のぞ）く",
    );
    await copyAt(1, "深淵", 1, "深");
    await copyAt(1, "アビス", 3, "アビス");

    const pageInput = pdf.$('[aria-label="PDFのページ番号"]');
    async function goPage(number) {
      await pageInput.click();
      await browser.keys(["Control", "a"]);
      await browser.keys(String(number));
      await browser.keys("Enter");
      await browser.waitUntil(
        async () => (await pageInput.getValue()) === String(number),
      );
    }
    await goPage(2);
    const remoteMs = await hover(2, "深淵");
    assert.match(await bubble().getText(), /アビス.*1ページのルビ/s);
    await closeBubble();
    const panel = pdf.$('button[aria-label="PDFのパネル"]');
    if ((await panel.getAttribute("aria-pressed")) !== "true")
      await panel.click();
    await pdf.$("button=辞書").click();
    let dictionary = pdf.$(".pdf-dictionary");
    await dictionary.waitForDisplayed();
    await dictionary.$("button=全ページのルビを調べる").click();
    await browser.waitUntil(async () =>
      (await dictionary.getText()).includes("4 / 4 ページ調査済み"),
    );
    await goPage(3);
    await hover(3, "深淵");
    assert.match(await bubble().getText(), /しんえん.*原文のルビ候補/s);
    await closeBubble();
    await goPage(4);
    await hover(4, "深淵");
    assert.match(await bubble().getText(), /しんえん.*原文のルビ候補/s);
    await closeBubble();
    await goPage(2);
    await hover(2, "小鳥");
    await bubble().$("button=範囲を調整").click();
    await editor().waitForDisplayed();
    await browser.waitUntil(async () =>
      (await editor().$(".pdf-reading-range").getText()).includes("範囲を調整"),
    );
    const selected = editor().$(".pdf-reading-range strong");
    if ((await selected.getText()) === "小鳥")
      await editor().$("button=右を広げる").click();
    assert.equal(await selected.getText(), "小鳥遊");
    const name = editor().$('input[aria-label="読み"]');
    await name.click();
    await browser.keys(["Control", "a"]);
    await browser.keys("Backspace");
    await name.addValue("たかなし");
    await editor().$("label=このPDFの辞書に登録").click();
    await editor().$("button=保存").click();
    await editor().waitForExist({ reverse: true });
    await copyAt(2, "小鳥遊", 3, "小鳥遊（たかなし）");
    await goPage(1);
    await copyAt(1, "小鳥遊", 3, "小鳥遊（たかなし）");
    await browser.waitUntil(async () =>
      (await dictionary.getText()).includes("たかなし"),
    );
    await browser.saveScreenshot(join(run, "pdf-reading-dictionary.png"));
    const remoteResources = await browser.execute(() =>
      performance
        .getEntriesByType("resource")
        .map(({ name }) => new URL(name))
        .filter(
          ({ protocol, hostname }) =>
            /^https?:$/.test(protocol) &&
            hostname !== "localhost" &&
            !hostname.endsWith(".localhost"),
        )
        .map(({ origin }) => origin),
    );
    assert.deepEqual(remoteResources, []);
    assert.equal((await stat(original)).mtimeMs, originalModified);
    browser = await app.restart();
    pdf = browser.$(".pdf-reader");
    dictionary = pdf.$(".pdf-dictionary");
    await app.waitTiles(1);
    await browser.$(".tile").doubleClick();
    await pdf.waitForDisplayed();
    const reopenedPanel = pdf.$('button[aria-label="PDFのパネル"]');
    await reopenedPanel.waitForEnabled({ timeout: 30000 });
    if ((await reopenedPanel.getAttribute("aria-pressed")) !== "true")
      await reopenedPanel.click();
    await pdf.$("button=辞書").click();
    await dictionary.waitForDisplayed();
    await browser.waitUntil(async () =>
      (await dictionary.getText()).includes("たかなし"),
    );
    app.check(
      "全ページ調査、横書き・縦書きのタグなしルビ、範囲調整、PDF内の別ページへの辞書適用と再起動後の保持",
    );
    app.check("WebViewのリソース取得先はローカル。元PDFの更新日時は不変");
    app.check(
      `元ルビ、個別修正、別ページの読み、RTだけ・部分選択、送り仮名付きコピー。Altから表示まで ${warmup}/${localMs}/${remoteMs} ms (WebDriver含む)`,
    );
  },
);
