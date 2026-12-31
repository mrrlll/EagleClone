import { root, withApp } from "./support/app.mjs";
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { nativeConfirm } from "./support/native-confirm.mjs";

// Text documents (Markdown live preview, autosave, conflicts, JSON) and the
// CSV・Excel plugin (sheet view, formulas, CSV saving) in the real app.

await withApp(
  "documents",
  { register: false },
  async ({ browser, run, ipc, check }) => {
    const originals = join(run, "Notes");
    await mkdir(originals);
    const memo = join(originals, "memo.md");
    const json = join(originals, "data.json");
    const csv = join(originals, "prices.csv");
    const book = join(originals, "book.xlsx");
    await writeFile(
      memo,
      [
        "# 買い物メモ",
        "",
        "**太字**と*斜体*と`コード`",
        "",
        "- [ ] 牛乳",
        "- りんご",
        "",
        "> 引用",
        "",
        "| 品名 | 数 |",
        "| --- | ---: |",
        "| 卵 | 6 |",
        "",
        "[リンク](https://example.com)",
        "",
      ].join("\n"),
    );
    await writeFile(json, '{"a":1,"b":[1,2]}');
    await writeFile(join(originals, "note.txt"), "ただのメモ\n");
    await writeFile(
      csv,
      "品名,単価,数量,小計\nりんご,120,3,=B2*C2\nみかん,80,10,=B3*C3\n合計,,,=SUM(D2:D3)\n",
    );
    await copyFile(
      join(root, "crates/catalog/tests/fixtures/excel-formulas.xlsx"),
      book,
    );
    await copyFile(
      join(root, "crates/catalog/tests/fixtures/frozen-panes.xlsx"),
      join(originals, "frozen-panes.xlsx"),
    );
    // A note with an image in a subfolder and wikilinks to another note.
    await mkdir(join(originals, "img"));
    await writeFile(join(originals, "img", "photo.png"), png(48, 32));
    await writeFile(
      join(originals, "links.md"),
      "# リンク集\n\n![写真](img/photo.png)\n\n[[other|別のメモ]] と [[ない]]\n",
    );
    await writeFile(join(originals, "other.md"), "# 別のメモ\n\n本文\n");

    /** A solid orange PNG. */
    function png(width, height) {
      const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++)
          c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
      });
      const crc = (bytes) => {
        let c = 0xffffffff;
        for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
      };
      const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type), data]);
        const out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0);
        body.copy(out, 4);
        out.writeUInt32BE(crc(body), body.length + 4);
        return out;
      };
      const header = Buffer.alloc(13);
      header.writeUInt32BE(width, 0);
      header.writeUInt32BE(height, 4);
      header.set([8, 2, 0, 0, 0], 8);
      const row = Buffer.concat([
        Buffer.from([0]),
        Buffer.alloc(width * 3, Buffer.from([240, 140, 40])),
      ]);
      return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(Buffer.concat(Array(height).fill(row)))),
        chunk("IEND", Buffer.alloc(0)),
      ]);
    }
    const bookBytes = await readFile(book);
    async function tile(name) {
      const element = browser.$(
        `//span[@class="filename" and text()=${JSON.stringify(name)}]/ancestor::*[@data-asset-id][1]`,
      );
      await element.waitForDisplayed({
        timeoutMsg: `Tile not displayed: ${name}`,
      });
      return element;
    }
    async function open(name) {
      await (await tile(name)).doubleClick();
    }
    const lines = () =>
      browser.execute(() =>
        [...document.querySelectorAll(".document-editor .cm-line")].map(
          (l) => l.textContent,
        ),
      );
    async function waitFile(path, test, message) {
      await browser.waitUntil(async () => test(await readFile(path, "utf8")), {
        timeout: 10000,
        timeoutMsg: `${message}: ${await readFile(path, "utf8")}`,
      });
    }
    const saveState = () => browser.$(".document-save-state").getText();
    const cellText = (name) =>
      browser.execute(
        (name) =>
          document.querySelector(`.sheet-view [data-cell="${name}"]`)
            ?.textContent ?? null,
        name,
      );
    async function waitCell(name, text) {
      await browser.waitUntil(async () => (await cellText(name)) === text, {
        timeout: 10000,
        timeoutMsg: `${name}: got ${await cellText(name)}`,
      });
    }
    async function backToList() {
      await browser.keys("Escape");
      await browser.$(".folder-view").waitForDisplayed();
    }

    await browser.setWindowSize(1440, 900);
    await browser.waitUntil(
      () => browser.execute(() => !!window.__TAURI_INTERNALS__?.invoke),
      { timeout: 15000 },
    );
    await ipc("register_sources", { paths: [originals] });
    // The sheet plugin starts off, so only the documents and the image are listed.
    await browser.waitUntil(
      async () => (await ipc("search_assets", { request: {} })).total === 6,
      { timeout: 30000 },
    );
    check("txt, md and json are registered; csv and xlsx wait for the plugin");

    await (await tile("memo.md")).click();
    await browser.$(".inspector-format-details summary").click();
    await browser.waitUntil(async () => {
      const info = await browser.$(".inspector-format-details").getText();
      return (
        /文字コード\s+UTF-8/.test(info) &&
        info.includes("改行") &&
        info.includes("見出し数")
      );
    });
    check("inspector lists Markdown encoding, line endings and heading count");

    // Markdown: syntax hidden away from the cursor, checkbox, autosave.
    await open("memo.md");
    const editor = await browser.$(".document-markdown .cm-content");
    await editor.waitForDisplayed();
    await browser.waitUntil(async () => (await lines()).length > 5);
    let shown = await lines();
    assert.equal(shown[2], "太字と斜体とコード", "marks hidden on other lines");
    assert.equal(shown[5], "• りんご");
    assert.ok(await browser.$(".cm-md-h1").isExisting(), "heading styled");
    assert.ok(
      await browser.$("table.cm-md-table").isExisting(),
      "table rendered",
    );
    assert.equal(shown.at(-2), "リンク");
    // Moving onto the bold line shows its marks for editing.
    await (await browser.$$(".document-editor .cm-line"))[2].click();
    await browser.waitUntil(
      async () => (await lines())[2] === "**太字**と*斜体*と`コード`",
      {
        timeoutMsg: "marks shown on the cursor line",
      },
    );
    await browser.$("input.cm-md-task").click();
    await waitFile(memo, (t) => t.includes("- [x] 牛乳"), "checkbox saved");
    await browser.waitUntil(async () => (await saveState()) === "保存済み");
    // Typing at the end is saved about a second later.
    await editor.click();
    await browser.keys(["Control", "End"]);
    await browser.keys("追記した行");
    await waitFile(memo, (t) => t.endsWith("追記した行"), "typed text saved");
    await browser.waitUntil(async () => (await saveState()) === "保存済み");
    check(
      "markdown live preview: marks hidden off the cursor line, checkbox and typing autosave",
    );

    // A change made in another app is not overwritten without asking.
    await writeFile(memo, "外部で書き換えた\n");
    await browser.keys("！");
    await browser.$(".document-conflict").waitForDisplayed({ timeout: 10000 });
    assert.equal(await readFile(memo, "utf8"), "外部で書き換えた\n");
    await browser.$(".document-conflict").$("button=この内容で上書き").click();
    await waitFile(
      memo,
      (t) => t.endsWith("追記した行！"),
      "overwrite after conflict",
    );
    await browser.waitUntil(async () => (await saveState()) === "保存済み");
    assert.equal(
      await browser.$(".document-reader .error").isExisting(),
      false,
      "no save error",
    );
    await browser
      .$(".document-markdown")
      .saveScreenshot(join(run, "markdown.png"));
    await browser.$("button=前の版に戻す").click();
    const history = browser.$(".document-history-panel");
    await browser.waitUntil(async () => (await history.$$("li")).length >= 3);
    const versions = await history.$$("li button");
    assert.ok(
      (await versions.at(-1).getText()).includes("その日の最初の保存前"),
    );
    await versions.at(-1).click();
    await browser.saveScreenshot(join(run, "document-history.png"));
    await history.$("button=選択した版に戻す").click();
    await waitFile(
      memo,
      (text) => text.includes("- [ ] 牛乳") && !text.includes("追記した行"),
      "first daily version restored",
    );
    await browser.waitUntil(async () => !(await history.isExisting()));
    check("document history retains and restores the original daily version");
    await backToList();
    check(
      "conflict notice when the file changed elsewhere; overwrite on request",
    );

    // JSON: format and save.
    await open("data.json");
    await browser.$(".document-json .cm-content").waitForDisplayed();
    await browser.$("button=整形").click();
    await waitFile(
      json,
      (t) => t === '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}\n',
      "json formatted",
    );
    await backToList();
    check("json formats and saves");

    // Images and [[links]] point at library files.
    await (await tile("links.md")).click();
    await browser.$('[data-inspector-section="links"] summary').click();
    await browser
      .$('[data-inspector-section="links"] .inspector-linked-assets img')
      .waitForDisplayed();
    check(
      "inspector lists registered images referenced by a Markdown document",
    );
    await open("links.md");
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const img = document.querySelector(
            ".document-editor .cm-md-image img",
          );
          return !!img && img.complete && img.naturalWidth === 48;
        }),
      { timeout: 10000, timeoutMsg: "image from the library shown" },
    );
    await browser.waitUntil(
      async () =>
        (await browser
          .$(".cm-md-wikilink:not(.cm-md-wikilink-missing)")
          .isExisting()) &&
        (await browser.$(".cm-md-wikilink-missing").isExisting()),
      { timeoutMsg: "wikilinks resolved" },
    );
    assert.equal(
      await browser.$(".cm-md-wikilink:not(.cm-md-wikilink-missing)").getText(),
      "別のメモ",
    );
    assert.equal(await browser.$(".cm-md-wikilink-missing").getText(), "ない");
    await browser
      .$(".document-markdown")
      .saveScreenshot(join(run, "markdown-links.png"));
    // Ctrl+click opens the linked note in the app.
    await browser.execute(() =>
      document
        .querySelector(".cm-md-wikilink:not(.cm-md-wikilink-missing)")
        .dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            ctrlKey: true,
            button: 0,
          }),
        ),
    );
    await browser.waitUntil(
      async () => (await lines()).join("\n").includes("本文"),
      {
        timeoutMsg: "linked note opened",
      },
    );
    await backToList();
    check(
      "markdown: images from the library, [[links]] resolved and opened with Ctrl+click",
    );

    // Plugin on in the plugin center: the sheets are found by a rescan.
    await browser.$('[aria-label="プラグイン"]').click();
    await browser.$("button=プラグインセンター").click();
    const dialog = await browser.$(".plugin-center");
    await dialog.waitForDisplayed();
    await dialog.$('[aria-label="CSV・Excelを有効にする"]').click();
    await browser.waitUntil(
      async () => (await ipc("search_assets", { request: {} })).total === 9,
      {
        timeout: 30000,
        timeoutMsg: "sheets registered after turning the plugin on",
      },
    );
    await browser.keys("Escape");
    await dialog.waitForExist({ reverse: true });
    await tile("prices.csv");
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const images = [...document.querySelectorAll(".tile img")];
          return (
            images.length === 9 &&
            images.every((img) => img.complete && img.naturalWidth > 0)
          );
        }),
      { timeout: 30000, timeoutMsg: "thumbnails for every document and sheet" },
    );
    await browser.saveScreenshot(join(run, "documents-grid.png"));
    check("turning the CSV・Excel plugin on registers the sheets");

    // CSV: formulas calculate, edits recalculate and are saved as written.
    await open("prices.csv");
    await browser.$(".sheet-view .sheet-scroller").waitForDisplayed();
    await waitCell("D2", "360");
    await waitCell("D4", "1160");
    await browser.keys(["ArrowDown", "ArrowRight", "ArrowRight"]);
    assert.equal(await browser.$(".sheet-name-box").getText(), "C2");
    assert.equal(await browser.$(".sheet-formula").getValue(), "3");
    await browser.keys(["1", "0", "Enter"]);
    await waitCell("D2", "1200");
    await waitCell("D4", "2000");
    await browser.keys(["ArrowUp", "ArrowRight"]);
    assert.equal(await browser.$(".sheet-formula").getValue(), "=B2*C2");
    await waitFile(
      csv,
      (t) =>
        t ===
        "品名,単価,数量,小計\nりんご,120,10,=B2*C2\nみかん,80,10,=B3*C3\n合計,,,=SUM(D2:D3)\n",
      "csv saved with formulas",
    );
    await browser.$(".sheet-view").saveScreenshot(join(run, "sheet-csv.png"));
    await backToList();
    check("csv: formulas, edit and recalculation, saved with formulas kept");

    // Excel: calculated values match Excel; edits never touch the file.
    await open("book.xlsx");
    await browser.$(".sheet-view .sheet-scroller").waitForDisplayed();
    await browser.$(".sheet-tabs").$("button=集計").click();
    await waitCell("A1", "3260");
    await waitCell("A3", "900");
    await waitCell("A12", "りんご、みかん、ぶどう、もも");
    assert.match(
      await browser.$(".sheet-view .document-notice").getText(),
      /保存されません/,
    );
    await browser.$(".sheet-tabs").$("button=売上").click();
    await waitCell("A2", "りんご");
    await browser.keys(["ArrowDown", "ArrowRight", "ArrowRight"]);
    await browser.keys(["1", "0", "0", "Enter"]);
    await browser.$(".sheet-tabs").$("button=集計").click();
    await waitCell("A1", "14900");
    await browser.$(".sheet-view").saveScreenshot(join(run, "sheet-xlsx.png"));
    await new Promise((done) => setTimeout(done, 1500));
    assert.deepEqual(await readFile(book), bookBytes, "xlsx unchanged");
    const trialConfirmation = {
      title: "Excel の試算を破棄",
      message: /1\s*冊の Excel ファイルに試算結果があります。試算を破棄しますか/,
    };
    await browser.keys("Escape");
    await nativeConfirm({
      ...trialConfirmation,
      button: /^キャンセル$/,
    });
    await waitCell("A1", "14900");
    assert.deepEqual(
      await readFile(book),
      bookBytes,
      "xlsx unchanged after cancellation",
    );
    check("xlsx trial cancellation keeps the calculated value and original bytes");
    await browser.keys("Escape");
    const acceptedTrial = await nativeConfirm({
      ...trialConfirmation,
      button: /^破棄$/,
    });
    try {
      await browser.$(".folder-view").waitForDisplayed();
    } catch (error) {
      const secondDialog = await nativeConfirm(trialConfirmation);
      if (secondDialog)
        throw Error(
          `試算を破棄すると同じ確認が再表示された: 一度目 ${acceptedTrial}、二度目 ${secondDialog}`,
          { cause: error },
        );
      throw error;
    }
    assert.deepEqual(
      await readFile(book),
      bookBytes,
      "xlsx unchanged after discarding the trial",
    );
    check("one native confirmation discards the xlsx trial and returns to the list");
    check(
      "xlsx: values match Excel, sheet tabs, edits recalculate but the file is untouched",
    );

    // Frozen panes: the selection is drawn over them too, also after scrolling.
    await open("frozen-panes.xlsx");
    await browser.$(".sheet-view .sheet-frozen-rows").waitForDisplayed();
    await waitCell("B2", "101");
    await browser.keys([
      "Shift",
      "ArrowRight",
      "ArrowRight",
      "ArrowRight",
      "ArrowDown",
      "ArrowDown",
      "ArrowDown",
    ]);
    await browser.keys("Shift");
    await browser.waitUntil(
      async () => (await browser.$(".sheet-name-box").getText()) === "A1:D4",
      {
        timeoutMsg: "range selected",
      },
    );
    const panes = () =>
      browser.execute(() =>
        [
          ".sheet-frozen-rows",
          ".sheet-frozen-columns",
          ".sheet-frozen-corner",
        ].map((pane) => {
          const box = document
            .querySelector(`${pane} .sheet-selection`)
            ?.getBoundingClientRect();
          const area = document.querySelector(pane).getBoundingClientRect();
          // The part of the selection the pane shows.
          return box
            ? Math.max(
                0,
                Math.min(box.right, area.right) - Math.max(box.left, area.left),
              ) *
                Math.max(
                  0,
                  Math.min(box.bottom, area.bottom) -
                    Math.max(box.top, area.top),
                )
            : 0;
        }),
      );
    assert.ok(
      (await panes()).every((visible) => visible > 0),
      "selection shown in every pane",
    );
    await browser.execute(() => {
      const scroller = document.querySelector(".sheet-scroller");
      scroller.scrollTop = 40;
      scroller.scrollLeft = 30;
    });
    await new Promise((done) => setTimeout(done, 300));
    const [rowsPane, columnsPane, corner] = await panes();
    assert.ok(
      rowsPane > 0 && columnsPane > 0 && corner > 0,
      "still shown after scrolling",
    );
    await browser
      .$(".sheet-view")
      .saveScreenshot(join(run, "sheet-frozen.png"));
    await backToList();
    check("frozen panes show the selection, also when scrolled");
  },
);
