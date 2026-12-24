import assert from "node:assert/strict";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";
import { htmlPlacement } from "./support/html-placement.mjs";
import { afterPdfClipboardWrite } from "./support/pdf-clipboard.mjs";

const fixtures = process.env.EAGLECLONE_TEST_HTML_PDF_FIXTURES;
assert.ok(
  fixtures,
  "Set EAGLECLONE_TEST_HTML_PDF_FIXTURES to the synthetic old export directory",
);
const names = [
  "v0.9.0.html",
  "v0.10.0.html",
  "v0.10.0-fast.html",
  "v0.10.0-mixed.html",
];
await withApp(
  "html-pdf-compat",
  {
    binary: process.env.EAGLECLONE_TEST_HTML_BINARY,
    build: async (folder) =>
      new Map(
        await Promise.all(
          names.map(async (name) => [
            join(folder, name),
            await readFile(join(fixtures, name)),
          ]),
        ),
      ),
  },
  async (app) => {
    const { browser } = app;
    for (const name of names) {
      const page = await app.ipc("query_assets", { text: name, offset: 0 });
      const asset = page.items.find((item) => item.name === name);
      assert.ok(asset);
      await browser.$(`.tile[data-asset-id="${asset.id}"]`).doubleClick();
      await browser.$("button=HTML を実行").click();
      await browser
        .$(".html-reader-surface")
        .waitForDisplayed({ timeout: 60_000 });
      await htmlPlacement(app, asset.id);
      const snapshot = await app.ipc("html_preview", {
        assetId: asset.id,
        operation: "snapshot",
        options: null,
      });
      await copyFile(
        snapshot.path,
        join(app.run, name.replace(".html", ".png")),
      );
      const pasted = await afterPdfClipboardWrite(app, () =>
        app.ipc("html_preview", {
          assetId: asset.id,
          operation: "test-copy",
          options: null,
        }),
      );
      const version = name.startsWith("v0.9") ? "v0.9.0" : "v0.10.0";
      const expected = await readFile(
        join(fixtures, `expected-${version}.txt`),
        "utf8",
      );
      assert.equal(pasted.replaceAll("\r\n", "\n"), expected);
      await htmlPlacement(app, asset.id);
      const paragraph = await afterPdfClipboardWrite(app, () =>
        app.ipc("html_preview", {
          assetId: asset.id,
          operation: "test-copy",
          options: { text: "paragraph" },
        }),
      );
      assert.equal(
        paragraph.replaceAll("\r\n", "\n").trim(),
        expected.split("\n")[1],
      );
      await browser.$('[aria-label="HTML を閉じる"]').click();
      app.check(
        `${name}: original export renders and the OS clipboard preserves the expected paragraphs`,
      );
    }
  },
);
