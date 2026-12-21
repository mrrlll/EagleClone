import { pasteClipboard } from "./support/pdf-clipboard.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

    async function startCopy(handle, phrase) {
      await browser.switchToWindow(handle);
      await browser.$(".pdf-scroll").click();
      // Pause only the real analyzer response. Both copy commands and paste
      // operations still use the native Windows clipboard.
      await browser.execute(() => {
        const fetch = window.fetch;
        delete window.resumePdfCopy;
        delete window.pdfCopyAccepted;
        delete window.nativePdfRequest;
        window.fetch = async (url, options) => {
          const response = await fetch(url, options);
          if (typeof url === "string" && url.endsWith("/begin_pdf_copy")) {
            window.nativePdfRequest = await response.clone().json();
          } else if (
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
      return browser.execute(() => window.nativePdfRequest);
    }

    async function finishCopy(handle, accepted) {
      await browser.switchToWindow(handle);
      await browser.$(".pdf-scroll").click();
      assert.equal(await browser.execute(() => document.hasFocus()), true);
      await browser.execute(() => window.resumePdfCopy());
      await browser.$(".pdf-reading-progress").waitForExist({ reverse: true });
      assert.equal(
        await browser.execute(() => window.pdfCopyAccepted),
        accepted,
      );
    }

    const readSequence = () => app.ipc("file_clipboard_sequence");
    async function overlappingCopies(
      older,
      newer,
      expected,
      newerFinishesFirst,
    ) {
      const first = await startCopy(main, older);
      const second = await startCopy(separate, newer);
      assert.ok(
        Number.isInteger(first) && Number.isInteger(second) && first < second,
      );
      if (newerFinishesFirst) {
        await finishCopy(separate, true);
        const sequence = await readSequence();
        await finishCopy(main, false);
        assert.equal(await readSequence(), sequence);
      } else {
        const sequence = await readSequence();
        await finishCopy(main, false);
        assert.equal(await readSequence(), sequence);
        await finishCopy(separate, true);
      }
      assert.equal((await pasteClipboard(browser)).trimEnd(), expected);
    }

    await overlappingCopies(
      "深淵アビスを覗く",
      "小鳥遊",
      "小鳥遊（たかなし）",
      false,
    );
    await overlappingCopies("一色です", "生物", "生物（ナマモノ）", true);
    app.check(
      "A→Bに開始し、A→B完了とB→A完了の両方でAの公開を拒否し、実際のCtrl+VはB",
    );

    async function raceWithCtrlC(phrase, newer, pasteBeforeRelease) {
      await startCopy(main, phrase);
      await browser.switchToWindow(separate);
      await browser.$(".pdf-scroll").click();
      await pdfReadingPoint(browser, 1, newer, newer.length);
      await browser.keys(["Control", "c"]);
      if (pasteBeforeRelease)
        assert.equal((await pasteClipboard(browser)).trimEnd(), newer);
      await finishCopy(main, false);
      assert.equal((await pasteClipboard(browser)).trimEnd(), newer);
    }

    await raceWithCtrlC("小鳥遊", "深淵", true);
    await raceWithCtrlC("生物", "一色です", false);

    await startCopy(main, "小鳥湖");
    const beforeExternal = await readSequence();
    const external = "別プロセスで更新したテキスト";
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-STA",
        "-NonInteractive",
        "-Command",
        `Set-Clipboard -Value '${external}'`,
      ],
      { windowsHide: true, timeout: 10000 },
    );
    assert.notEqual(await readSequence(), beforeExternal);
    await finishCopy(main, false);
    assert.equal((await pasteClipboard(browser)).trimEnd(), external);
    app.check(
      "別WebViewの通常Ctrl+Cと別プロセスのOSクリップボード更新を、それぞれ実際のCtrl+Vで保持確認",
    );

    await browser.switchToWindow(separate);
    await browser.$(".pdf-scroll").click();
    await browser.keys("Escape");
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 1,
    );
    await browser.switchToWindow(main);
  },
);
