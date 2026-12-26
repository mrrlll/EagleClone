import {
  afterPdfClipboardWrite,
  pasteClipboard,
} from "./support/pdf-clipboard.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { stat, utimes, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { withApp } from "./support/app.mjs";
import { pdfReadingPoint } from "./support/pdf-reading-point.mjs";
import { readingPdf } from "./support/reading-pdf.mjs";

import { launchExternal } from "./support/external-launch.mjs";

const external = process.argv.includes("--external");
await withApp(
  "pdf-readings",
  {
    register: !external,
    runPrefix: external ? "external-pdf-readings-" : undefined,
    build: (folder) =>
      new Map([[join(folder, "読みの試料.pdf"), readingPdf()]]),
  },
  async (app) => {
    let { browser } = app;
    const { run } = app;
    const [original] = app.files.keys();
    const stamp = new Date("2026-12-20T12:00:00Z");
    await utimes(original, stamp, stamp);
    const originalModified = (await stat(original)).mtimeMs;
    if (external) await launchExternal(app, original);
    else {
      await app.waitTiles(1);
      await browser.$(".tile").doubleClick();
    }
    let pdf = browser.$(".pdf-reader");
    await pdf.waitForDisplayed();
    await pdf
      .$('[aria-label="PDFの倍率"]')
      .selectByAttribute("value", "page-fit");
    const point = (page, search, select) =>
      pdfReadingPoint(browser, page, search, select);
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

    // Review 2: change only a ToUnicode mapping, keeping the bytes count and
    // the original timestamps. The first editor must retain its original digest.
    const editor = () => browser.$(".pdf-reading-editor");
    const fillReading = async (value) => {
      const input = editor().$('input[aria-label="読み"]');
      await input.click();
      await browser.keys(["Control", "a"]);
      await browser.keys("Backspace");
      await input.addValue(value);
    };
    async function copyAt(page, search, units, expected) {
      const drag = units === 1;
      const selectedText = search.slice(0, units);
      if (drag) {
        // Start a new selection instead of dragging the previous highlighted text.
        await browser.execute(() => {
          document.querySelector(".pdf-scroll")?.focus({ preventScroll: true });
          window.getSelection()?.removeAllRanges();
        });
      }
      const target = await pdfReadingPoint(browser, page, search, units, {
        drag,
      });
      const menuSelector = '[aria-label="PDFの操作"]';
      await browser.execute(() => {
        window.pdfTestContext = null;
        document.addEventListener(
          "contextmenu",
          (event) => {
            const selection = window.getSelection();
            const range = selection?.rangeCount && selection.getRangeAt(0);
            window.pdfTestContext = {
              text: selection?.toString(),
              offsets: range && [range.startOffset, range.endOffset],
              point: [event.clientX, event.clientY],
              target: event.target?.className,
              focus: document.activeElement?.className,
              scrollTop: document.querySelector(".pdf-scroll")?.scrollTop,
            };
          },
          { capture: true, once: true },
        );
      });
      try {
        if (drag) {
          const { left, right, y } = target;
          await browser
            .action("pointer")
            .move({ x: left, y })
            .down()
            .move({ x: right, y, duration: 260 })
            .up()
            .perform();
          assert.equal(
            await browser.execute(() => window.getSelection()?.toString()),
            selectedText,
          );
        }
        await browser
          .action("pointer")
          .move({ x: target.x, y: target.y })
          .down({ button: 2 })
          .up({ button: 2 })
          .perform();
        if (drag) {
          assert.equal(
            await browser.execute(() => window.pdfTestContext?.text),
            selectedText,
          );
        }
        const menu = browser.$(menuSelector);
        await menu.waitForDisplayed();
        const readingCopy = menu.$("button=ふりがな付きでコピー");
        await readingCopy.waitForDisplayed();
        const copied = await afterPdfClipboardWrite(app, () =>
          readingCopy.click(),
        );
        if (expected !== undefined) assert.equal(copied, expected);
        if (drag)
          app.check("1字を実ドラッグし、右クリックからOSにコピーして実貼付");
        return copied;
      } catch (error) {
        const observed = await browser
          .execute(
            (selector, point) => ({
              context: window.pdfTestContext,
              hit: document.elementFromPoint(point.x, point.y)?.className,
              selection: window.getSelection()?.toString(),
              focus: document.activeElement?.className,
              menu: document.querySelector(selector)?.innerText ?? null,
            }),
            menuSelector,
            target,
          )
          .catch((failure) => String(failure));
        console.error(
          "PDF copy state",
          JSON.stringify({ page, search, units, target, observed }),
        );
        throw error;
      }
    }
    if (external) {
      await copyAt(
        1,
        "深淵アビスを覗く",
        "深淵アビスを覗く".length,
        "深淵（アビス）を覗（のぞ）く",
      );
      await copyAt(1, "深淵", 1, "深");
      await copyAt(1, "アビス", 3, "アビス");
      await hover(1, "深淵");
      assert.match(await bubble().getText(), /アビス/);
      assert.equal(await bubble().$("button=修正／登録").isExisting(), false);
      assert.equal(await bubble().$("button=範囲を調整").isExisting(), false);
      await closeBubble();
      await browser.$(".external-viewer-dialog").$("button=閉じる").click();
      await pdf.waitForExist({ reverse: true });
      app.check("本体でふりがな付きコピー、読み表示、編集非表示と Esc を確認");
      return;
    }
    await hover(1, "深淵");
    await bubble().$("button=修正／登録").click();
    await editor().waitForDisplayed();
    await fillReading("ふかみ");
    await editor().$("button=保存").waitForEnabled();
    const originalBytes = app.files.get(original);
    const hex = (char) =>
      Buffer.from(char, "utf16le").swap16().toString("hex").toUpperCase();
    const replacement = Buffer.from(
      originalBytes.toString().replace(`<${hex("覗")}>`, `<${hex("書")}>`),
    );
    assert.notDeepEqual(replacement, originalBytes);
    assert.equal(replacement.length, originalBytes.length);
    try {
      await writeFile(original, replacement);
      await utimes(original, stamp, stamp);
      assert.equal((await stat(original)).mtimeMs, originalModified);
      await editor().$("button=保存").click();
      await editor().$('[role="alert"]').waitForDisplayed();
      assert.match(await editor().$('[role="alert"]').getText(), /開き直/);
    } finally {
      await writeFile(original, originalBytes);
      await utimes(original, stamp, stamp);
    }
    await editor().$("button=キャンセル").click();
    await altUp();
    await browser.keys("Escape");
    await pdf.waitForExist({ reverse: true });
    await browser.$(".tile").doubleClick();
    await pdf.waitForDisplayed();

    // Review 6: Escape cancels a pending close. The next Alt gesture must
    // close normally and must survive pointer movement within one word.
    await hover(1, "深淵");
    await browser
      .action("key")
      .up("\uE00A")
      .down("\uE00C")
      .up("\uE00C")
      .perform();
    await bubble().waitForExist({ reverse: true });
    await hover(1, "深淵");
    await browser
      .action("pointer")
      .move(await point(1, "淵"))
      .perform(true);
    await browser.pause(400);
    assert.equal(await bubble().isDisplayed(), true);
    await altUp();
    await bubble().waitForExist({ reverse: true });

    await hover(1, "深淵");
    await browser.execute(() => window.dispatchEvent(new Event("blur")));
    await bubble().waitForExist({ reverse: true });
    await altUp();
    await hover(1, "深淵");
    const top = await browser.execute(() => {
      const scroll = document.querySelector(".pdf-scroll");
      const previous = scroll.scrollTop;
      scroll.scrollTop += 24;
      return previous;
    });
    await bubble().waitForExist({ reverse: true });
    await altUp();
    await browser.execute((top) => {
      document.querySelector(".pdf-scroll").scrollTop = top;
    }, top);
    await hover(1, "深淵");
    await altUp();
    await bubble().waitForExist({ reverse: true });

    // Review 1: hold the analyzer response while a real Ctrl+C copies the
    // newer selection. Observe both PDF.js's native copy and subsequent IPC.
    await browser.execute(() => {
      const originalFetch = window.fetch;
      window.fetch = async (url, options) => {
        if (typeof url === "string" && url.endsWith("/analyse_pdf_readings")) {
          window.fetch = originalFetch;
          await new Promise((resolve) => {
            window.resumePdfAnalysis = resolve;
          });
          const response = await originalFetch(url, options);
          window.pdfAnalysisReturned = true;
          return response;
        }
        return originalFetch(url, options);
      };
    });
    await browser
      .action("pointer")
      .move(await point(1, "深淵アビスを覗く", 8))
      .down({ button: 2 })
      .up({ button: 2 })
      .perform();
    await browser
      .$('[aria-label="PDFの操作"]')
      .$("button=ふりがな付きでコピー")
      .click();
    await browser.waitUntil(() =>
      browser.execute(() => typeof window.resumePdfAnalysis === "function"),
    );
    await browser.$(".pdf-reading-progress").waitForDisplayed();
    await point(1, "小鳥遊", 3);
    await browser.keys(["Control", "c"]);
    assert.equal((await pasteClipboard(browser)).trimEnd(), "小鳥遊");
    await browser.execute(() => window.resumePdfAnalysis());
    await browser.waitUntil(() =>
      browser.execute(() => window.pdfAnalysisReturned),
    );
    await browser.$(".pdf-reading-progress").waitForExist({ reverse: true });
    await browser.pause(250);
    assert.equal((await pasteClipboard(browser)).trimEnd(), "小鳥遊");
    // Reopen so cached native analysis responses and the test hook are clean.
    await browser.$('[aria-label="フォルダの一覧に戻る"]').click();
    await pdf.waitForExist({ reverse: true });
    await browser.$(".tile").doubleClick();
    await pdf.waitForDisplayed();
    await browser.execute(() => (window.resumePdfAnalysis = undefined));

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

    await copyAt(
      1,
      "深淵アビスを覗く",
      "深淵アビスを覗く".length,
      "深淵（しんえん）を覗（のぞ）く",
    );
    await copyAt(1, "深淵", 1, "深");
    await copyAt(1, "アビス", 3, "アビス");

    // Review 4: reducing an existing local reading replaces its registration.
    await hover(1, "深淵");
    await bubble().$("button=範囲を調整").click();
    await editor().$("button=右を縮める").click();
    await fillReading("ふか");
    await editor().$("button=保存").click();
    await editor().waitForExist({ reverse: true });
    await altUp();
    await hover(1, "深淵");
    assert.match(await bubble().getText(), /ふか.*ここだけの修正/s);
    assert.doesNotMatch(await bubble().getText(), /しんえん/);
    await closeBubble();

    // Review 3: an unannotated occurrence on the same page sees both readings.
    await hover(1, "一色です");
    assert.match(await bubble().getText(), /いっしき/);
    assert.match(await bubble().getText(), /ひといろ/);
    await closeBubble();
    await copyAt(1, "一色です", 4, "一色です");
    await hover(1, "生物");
    assert.match(await bubble().getText(), /ナマモノ.*原文のルビ/s);
    await closeBubble();

    async function goPage(number) {
      const pageInput = pdf.$('[aria-label="PDFのページ番号"]');
      await pageInput.click();
      await browser.keys(["Control", "a"]);
      await browser.keys(String(number));
      await browser.keys("Enter");
      await browser.waitUntil(
        async () => (await pageInput.getValue()) === String(number),
      );
    }
    await goPage(2);
    // Review 7: the tagged name is applied before dictionary registration
    // despite the segmenter treating it as two words.
    await copyAt(2, "小鳥遊", 3, "小鳥遊（たかなし）");
    await hover(2, "生物");
    await browser.waitUntil(async () => {
      const text = await bubble().getText();
      return (
        text.includes("せいぶつ") &&
        text.includes("ナマモノ") &&
        text.includes("読みが複数")
      );
    });
    await closeBubble();
    await copyAt(2, "生物", 2, "生物");
    const remoteMs = await hover(2, "深淵");
    assert.match(await bubble().getText(), /アビス.*1ページのルビ/s);
    await closeBubble();
    const panel = pdf.$('button[aria-label="PDFのパネル"]');
    if ((await panel.getAttribute("aria-pressed")) !== "true")
      await panel.click();
    await pdf.$("button=辞書").click();
    let dictionary = pdf.$(".pdf-dictionary");
    await dictionary.waitForDisplayed();
    const scan = dictionary.$("button=全ページのルビを調べる");
    if (await scan.isEnabled()) await scan.click();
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
    assert.doesNotMatch(await copyAt(2, "小鳥湖", 3), /こちょうこ/);
    await hover(2, "小鳥湖");
    await bubble().$("button=範囲を調整").click();
    await editor().waitForDisplayed();
    await browser.waitUntil(async () =>
      (await editor().$(".pdf-reading-range").getText()).includes("範囲を調整"),
    );
    const selected = editor().$(".pdf-reading-range strong");
    assert.equal(await selected.getText(), "小鳥");
    await editor().$("button=右を広げる").click();
    assert.equal(await selected.getText(), "小鳥湖");
    const name = editor().$('input[aria-label="読み"]');
    await name.click();
    await browser.keys(["Control", "a"]);
    await browser.keys("Backspace");
    await name.addValue("こちょうこ");
    await editor().$("label=このPDFの辞書に登録").click();
    await editor().$("button=保存").click();
    await editor().waitForExist({ reverse: true });
    await copyAt(2, "小鳥湖", 3, "小鳥湖（こちょうこ）");
    await goPage(1);
    await copyAt(1, "小鳥湖", 3, "小鳥湖（こちょうこ）");
    await browser.waitUntil(async () =>
      (await dictionary.getText()).includes("こちょうこ"),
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
      (await dictionary.getText()).includes("こちょうこ"),
    );
    await goPage(2);
    await copyAt(2, "小鳥湖", 3, "小鳥湖（こちょうこ）");
    app.check(
      "全ページ調査、横書き・縦書きのタグなしルビ、範囲調整、PDF内の別ページへの辞書適用と再起動後の保持",
    );
    app.check(
      "後のCtrl+Cが優先し、同じサイズと時刻に戻した差し替えは初回保存も拒否",
    );
    app.check(
      "同ページの異読、文脈上の多義語、タグ付きの複合名、個別範囲縮小、Alt解放とEsc",
    );
    app.check("WebViewのリソース取得先はローカル。元PDFの更新日時は不変");
    app.check(
      `元ルビ、個別修正、別ページの読み、RTだけ・部分選択、送り仮名付きコピー。Altから表示まで ${warmup}/${localMs}/${remoteMs} ms (WebDriver含む)`,
    );
  },
);
