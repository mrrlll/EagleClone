import { referenceStudies, withApp } from "./support/app.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";

await withApp(
  "list-view",
  {
    originalsName: "References",
    build: referenceStudies,
  },
  async ({ browser, run, files: originals, check }) => {
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 4,
    );
    await browser.$('[aria-label="表示と並べ替え"]').click();
    await browser.$('[aria-label="リスト"]').click();
    await browser.$('[aria-label="表示と並べ替え"]').click();
    await browser.$(".asset-list-header").waitForDisplayed();
    assert.equal((await browser.$$(".asset-list")).length, 4);
    const dimensions = await browser.execute(() =>
      [...document.querySelectorAll(".asset-list")].map(
        (row) => row.getBoundingClientRect().height,
      ),
    );
    assert.ok(dimensions.every((height) => height === 40));
    assert.equal(await browser.$(".list-extension").getText(), "svg");
    assert.deepEqual(
      await browser.$$(".list-size").map((size) => size.getText()),
      [...originals.values()].map((bytes) => `${bytes.length} バイト`),
    );
    assert.ok((await browser.$(".list-added").getText()).includes("/"));
    await browser.$(".asset-list").click();
    await browser.saveScreenshot(join(run, "list-view.png"));
    await browser.$(".asset-list-header").$("button*=ファイルサイズ").click();
    await browser.waitUntil(async () =>
      (await browser.$(".asset-list-header").getText()).includes("↑"),
    );
    check(
      "40px list rows, aligned metadata columns, real registration dates and sortable headers",
    );
  },
);
