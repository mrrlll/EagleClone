import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

await withApp(
  "explorer-layout",
  {
    build: async (root) => {
      const files = studies(root);
      for (let i = 1; i <= 12; i++) await mkdir(join(root, `Child ${i}`));
      return files;
    },
  },
  async ({ browser, run, check }) => {
    await browser.setWindowSize(1050, 680);
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Studio Studies")
      .click();
    const canvas = browser.$(".canvas");
    await canvas.$(".subfolder-card").waitForDisplayed();
    assert.equal((await canvas.$$(".subfolder-card")).length, 12);
    assert.equal(
      await browser.execute(
        () => getComputedStyle(document.querySelector(".subfolder-grid")).overflowY,
      ),
      "visible",
    );
    await browser.saveScreenshot(join(run, "subfolders.png"));
    await browser.execute(() => {
      const canvas = document.querySelector(".canvas");
      canvas.scrollTop = canvas.scrollHeight;
    });
    await browser.waitUntil(() =>
      browser.execute(() => {
        const canvas = document.querySelector(".canvas");
        const tiles = [...canvas.querySelectorAll(".tile")];
        return (
          canvas.scrollTop > 0 && tiles.at(-1)?.textContent.includes("Studio 24")
        );
      }),
    );
    await browser.saveScreenshot(join(run, "files.png"));
    await browser.execute(() => {
      document.querySelector(".canvas").scrollTop = 0;
    });
    await canvas.$(".subfolder-section summary").click();
    await canvas.$(".tile").waitForDisplayed();
    check(
      "サブフォルダーとファイルが同じ領域でスクロールし、折りたたみ後もファイルが見える",
    );

    await browser.$(".sidebar-views .nav-row").click();
    await browser.$('[aria-label="画像を検索"]').setValue("Studio");
    await browser.$(".picture .thumbnail-match").waitForDisplayed();
    assert.equal(await browser.$(".thumbnail-match").getText(), "名前で一致");
    const separation = await browser.execute(() => {
      const [first, second] = document.querySelectorAll(".canvas [aria-rowindex]");
      return (
        second.getBoundingClientRect().top -
        first.querySelector(".asset-dimensions").getBoundingClientRect().bottom
      );
    });
    assert.ok(separation > 0, `row clearance: ${separation}`);
    await browser.saveScreenshot(join(run, "search-badges.png"));
    check("一致バッジを表示しても寸法が次の行に重ならない");
  },
);
