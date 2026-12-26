// "段落を保ってコピー" in the PDF reader: drag across several paragraphs with
// the real mouse; the copy keeps the paragraph breaks and joins the wrapped
// lines. The plain "コピー" keeps every line break as before.
//
// The fixture (tests/support/paragraph-pdf.mjs) has a heading, indented
// paragraphs and dialogue, two columns, English, a tagged page and vertical
// text, and a page with proportional punctuation, a push-out before 「ー」
// and emphasis in another font that wraps, one per page.
import { afterPdfClipboardWrite } from "./support/pdf-clipboard.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";
import { paragraphPages, paragraphPdf } from "./support/paragraph-pdf.mjs";

import { launchExternal } from "./support/external-launch.mjs";

const external = process.argv.includes("--external");
const pages = paragraphPages();
const labels = [
  "見出しと字下げ",
  "2段組み",
  "英語",
  "タグ付き",
  "縦書き",
  "約物と強調",
];

await withApp(
  "pdf-paragraph-copy",
  {
    register: !external,
    runPrefix: external ? "external-pdf-paragraph-" : undefined,
    build: (folder) =>
      new Map([
        ...studies(folder, 1),
        [join(folder, "段落.pdf"), paragraphPdf(pages)],
      ]),
  },
  async (app) => {
    const { browser, run } = app;
    if (external) {
      await launchExternal(app, [...app.files.keys()].at(-1));
    } else {
      await app.waitTiles(2);
      await app.search("段落");
      await browser.waitUntil(
        async () => (await browser.$$(".tile")).length === 1,
      );
      await browser.$(".tile").doubleClick();
    }
    await browser.$(".pdf-reader").waitForDisplayed();
    await browser
      .$('[aria-label="PDFの次のページ"]')
      .waitForEnabled({ timeout: 30000 });
    await browser
      .$('[aria-label="PDFの倍率"]')
      .selectByAttribute("value", "page-fit");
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
    const pageInput = () => browser.$('[aria-label="PDFのページ番号"]');
    const context = () => browser.$('[aria-label="PDFの操作"]');

    /** Screen box of the first or last printed character of the page. */
    const edgeCharacter = (number, last) =>
      browser.execute(
        (number, last) => {
          const layer = document.querySelector(
            `.pdfViewer [data-page-number="${number}"] .textLayer`,
          );
          if (!layer) return null;
          const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
          const nodes = [];
          for (let node = walker.nextNode(); node; node = walker.nextNode())
            if (node.data.trim()) nodes.push(node);
          if (!nodes.length) return null;
          const node = last ? nodes.at(-1) : nodes[0];
          const text = node.data;
          let index = last ? text.trimEnd().length - 1 : 0;
          while (!last && !text[index].trim()) index++;
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const r = range.getBoundingClientRect();
          return { l: r.left, t: r.top, r: r.right, b: r.bottom };
        },
        number,
        last,
      );

    for (const [index, expected] of pages.entries()) {
      const number = index + 1;
      const label = labels[index];
      await pageInput().click();
      await browser.keys(["Control", "a"]);
      await browser.keys(String(number));
      await browser.keys("Enter");
      await browser.waitUntil(
        async () => (await pageInput().getValue()) === String(number),
      );
      await browser.waitUntil(async () => !!(await edgeCharacter(number)), {
        timeoutMsg: `${label}: text layer`,
      });
      await browser.pause(300);
      await browser.execute(() => window.getSelection().removeAllRanges());
      const first = await edgeCharacter(number, false);
      const last = await edgeCharacter(number, true);
      const vertical = !!expected.vertical;
      // Start just inside the first character, end just inside the last.
      const start = vertical
        ? { x: (first.l + first.r) / 2, y: first.t + 3 }
        : { x: first.l + 1, y: (first.t + first.b) / 2 };
      const end = vertical
        ? { x: (last.l + last.r) / 2, y: last.b - 3 }
        : { x: last.r - 1, y: (last.t + last.b) / 2 };
      await browser
        .action("pointer")
        .move({ x: Math.round(start.x), y: Math.round(start.y) })
        .down()
        .move({ x: Math.round(end.x), y: Math.round(end.y), duration: 300 })
        .up()
        .perform();
      const raw = await browser.execute(() => window.getSelection().toString());
      const lineCount = expected.lines.length;
      assert.ok(
        raw.trim().startsWith(expected.paragraphs[0].slice(0, 2)),
        `${label}: the drag starts at the first character: ${raw.slice(0, 10)} ${JSON.stringify([first, start])}`,
      );
      assert.ok(
        raw.split("\n").length >= lineCount,
        `${label}: the drag selects every line (${raw.split("\n").length}/${lineCount})`,
      );
      const rightClick = () =>
        browser
          .action("pointer")
          .move({
            x: Math.round((last.l + last.r) / 2),
            y: Math.round((last.t + last.b) / 2),
          })
          .down({ button: 2 })
          .up({ button: 2 })
          .perform();

      // The plain copy keeps every line break.
      await rightClick();
      await context().waitForDisplayed();
      await context().$("button=コピー").click();
      await browser.waitUntil(
        async () => (await browser.execute(() => window.pdfCopied)) === raw,
        { timeoutMsg: `${label}: plain copy` },
      );
      await context().waitForExist({ reverse: true });
      await browser.waitUntil(
        async () =>
          (await browser.execute(() => window.getSelection().toString())) ===
          raw,
      );

      await rightClick();
      await context().waitForDisplayed();
      if (number === 1)
        await browser.saveScreenshot(join(run, "pdf-paragraph-copy-menu.png"));
      const copied = await afterPdfClipboardWrite(app, () =>
        context().$("button=段落を保ってコピー").click(),
      );
      assert.equal(
        copied,
        expected.paragraphs.join("\n"),
        `${label}: paragraphs kept`,
      );
      await context().waitForExist({ reverse: true });
      app.check(
        `${label}: ${expected.paragraphs.length} paragraphs from ${lineCount} lines; plain copy keeps the lines`,
      );
    }
  },
);
