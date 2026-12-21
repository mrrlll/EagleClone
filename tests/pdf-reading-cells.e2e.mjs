import { afterPdfClipboardWrite } from "./support/pdf-clipboard.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";
import { pdfReadingPoint } from "./support/pdf-reading-point.mjs";
import { cellReadingPdf } from "./support/reading-pdf.mjs";

await withApp(
  "pdf-reading-cells",
  {
    build: (folder) =>
      new Map([[join(folder, "表セルの読み.pdf"), cellReadingPdf()]]),
  },
  async (app) => {
    const { browser } = app;
    await app.waitTiles(1);
    await browser.$(".tile").doubleClick();
    const pdf = await browser.$(".pdf-reader");
    await pdf.waitForDisplayed();
    const bubble = () => browser.$('[aria-label="PDFの読み"]');
    const editor = () => browser.$(".pdf-reading-editor");
    await browser.$(".pdf-scroll").click();
    const target = await pdfReadingPoint(browser, 1, "生");
    await browser.action("pointer").move(target).perform();
    await browser.action("key").down("\uE00A").perform(true);
    await bubble().waitForDisplayed();
    assert.equal(await bubble().$("strong").getText(), "生");
    await bubble().$("button=範囲を調整").click();
    await browser.action("key").up("\uE00A").perform();
    await editor().waitForDisplayed();
    assert.equal(await editor().$(".pdf-reading-range strong").getText(), "生");
    assert.equal(await editor().$("button=右を広げる").isEnabled(), false);
    const reading = editor().$('input[aria-label="読み"]');
    await reading.addValue("いきる");
    await editor().$("label=このPDFの辞書に登録").click();
    assert.equal(await editor().$("button=右を広げる").isEnabled(), false);
    await editor().$("button=保存").click();
    await editor().waitForExist({ reverse: true });

    const {
      items: [{ id: assetId }],
    } = await app.ipc("query_assets", { text: "", offset: 0 });
    const source = await app.ipc("pdf_reading_source", { assetId });
    const { entries } = await app.ipc("pdf_reading_dictionary", {
      assetId,
      source,
    });
    assert.deepEqual(
      entries.map(({ surface, reading, position }) => ({
        surface,
        reading,
        position,
      })),
      [{ surface: "生", reading: "いきる", position: null }],
    );

    async function copyAt(text, units, expected) {
      const point = await pdfReadingPoint(browser, 1, text, units);
      await browser
        .action("pointer")
        .move(point)
        .down({ button: 2 })
        .up({ button: 2 })
        .perform();
      const actual = await afterPdfClipboardWrite(app, () =>
        browser
          .$('[aria-label="PDFの操作"]')
          .$("button=ふりがな付きでコピー")
          .click(),
      );
      assert.equal(actual, expected);
    }
    // Copying both cells may keep a reading for an individual cell, but can
    // never treat them as the single word 生物.
    await copyAt("生物", 2, "生（いきる）物");
    await copyAt(
      "生物の授業",
      "生物の授業".length,
      "生物（せいぶつ）の授業（じゅぎょう）",
    );
    app.check(
      "隣接TDではホバー・調整・PDF全体への保存を一つのセルに限定し、外の生物の推定を維持",
    );
  },
);
