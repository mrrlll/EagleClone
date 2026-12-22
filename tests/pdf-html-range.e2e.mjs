import assert from "node:assert/strict";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";
import { paragraphPages, paragraphPdf } from "./support/paragraph-pdf.mjs";

async function temporaryExports(data) {
  return (await readdir(data)).filter((name) => name.startsWith(".tmp"));
}

const [page] = paragraphPages();
const rangePages = Array.from({ length: 22 }, (_, index) => ({
  ...page,
  graphics: index === 16 ? " ".repeat(2 * 1024 * 1024) : undefined,
}));

await withApp(
  "pdf-html",
  {
    runPrefix: "pdf-html-range-",
    env: { EAGLECLONE_TEST_PDF_HTML: "1", EAGLECLONE_TEST_PDF_HTML_JOBS: "1" },
    build: (folder) =>
      new Map([[join(folder, "遅延読み込み.pdf"), paragraphPdf(rangePages)]]),
  },
  async ({ browser, waitTiles, data, check, ipc }) => {
    await waitTiles(1);
    const tile = browser.$(".tile");
    const assetId = await tile.getAttribute("data-asset-id");
    await tile.doubleClick();
    const path = join(data, "export.html");
    await writeFile(path, "original");
    const start = async (hold = false) => {
      await browser.$('[aria-label="PDFの表示と操作"]').click();
      const button = browser.$("button=HTMLでエクスポート");
      await button.waitForEnabled({ timeout: 20000 });
      if (hold) await holdRange();
      await button.click();
    };
    const holdRange = async () => {
      await browser.execute(() => {
        const fetch = window.fetch;
        window.fetch = async (url, options) => {
          if (
            typeof url === "string" &&
            url.endsWith("?pdf=1") &&
            options?.headers?.Range === "bytes=65536-1114111"
          ) {
            window.fetch = fetch;
            const fail = await new Promise((resolve) => {
              window.releasePdfRange = resolve;
            });
            delete window.releasePdfRange;
            if (fail) return new Response(null, { status: 500 });
          }
          return fetch(url, options);
        };
      });
    };
    const pendingRange = async () => {
      await browser.waitUntil(
        () => browser.execute(() => !!window.releasePdfRange),
        { timeout: 30000 },
      );
    };
    const expectOnly = async (files) => {
      await browser.waitUntil(
        async () =>
          JSON.stringify(await temporaryExports(data)) ===
          JSON.stringify(files),
        { timeout: 10000 },
      );
    };

    // Keep an independent export active while the first one fails.
    const other = await ipc("begin_pdf_html_export", { assetId });
    await ipc("append_pdf_html", { id: other, chunk: "another export" });
    const otherPath = join(data, other);
    await start(true);
    await pendingRange();
    const partial = (await temporaryExports(data)).find(
      (name) => name !== other,
    );
    assert.ok(partial);
    assert.ok((await stat(join(data, partial))).size > 100_000);
    await browser.execute(() => window.releasePdfRange(true));
    await browser.$("button=再読み込み").waitForDisplayed();
    await expectOnly([other]);
    assert.equal(await readFile(path, "utf8"), "original");
    assert.equal(await readFile(otherPath, "utf8"), "another export");
    await browser.$("button=再読み込み").click();
    await browser.$(".pdf-scroll .textLayer span").waitForExist();
    await start(true);
    await pendingRange();
    await browser.$(".pdf-export-progress button").click();
    await expectOnly([other]);
    assert.equal(await readFile(path, "utf8"), "original");
    await browser.execute(() => window.releasePdfRange(false));
    await start();
    await browser.waitUntil(
      async () => (await readFile(path, "utf8")).endsWith("</html>"),
      { timeout: 60000 },
    );
    await expectOnly([other]);
    assert.equal(await readFile(otherPath, "utf8"), "another export");
    await ipc("finish_pdf_html_export", { id: other, save: false });
    await expectOnly([]);
    check(
      "Range失敗・待機中の取消・再読み込み・再出力で一時ファイルだけを破棄",
    );
  },
);
