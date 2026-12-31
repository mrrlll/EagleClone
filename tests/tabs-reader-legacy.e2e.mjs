import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { outlinedPdf, withApp } from "./support/app.mjs";

const memo = "Legacy draft.txt";
const pdf = "Other reader.pdf";
const original = "Legacy original";
const outsideEdit = "External edit";

await withApp(
  "tabs-reader-legacy",
  {
    build: (folder) =>
      new Map([
        [join(folder, memo), Buffer.from(original)],
        [join(folder, pdf), outlinedPdf()],
      ]),
  },
  async ({ browser, check, ipc, originals }) => {
    const settings = await ipc("get_settings");
    await ipc("save_settings", {
      settings: { ...settings, paneLayout: "four" },
    });
    await browser.setWindowSize(1440, 900);
    await browser.refresh();

    const assets = (await ipc("search_assets", { request: {} })).items;
    const tile = (name) =>
      browser.$(
        `[data-asset-id="${assets.find((asset) => asset.name === name).id}"]`,
      );
    const editor = () => browser.$(".document-reader .cm-content");
    const conflict = () => browser.$(".document-conflict");
    const dialog = () => browser.$(".settings-dialog");
    const path = join(originals, memo);
    const bar = () => browser.$('[aria-label="ファイルビューアーのタブ"]');

    await tile(memo).waitForDisplayed();
    assert.equal(await bar().isExisting(), false);
    await tile(memo).doubleClick();
    await editor().waitForDisplayed();
    await editor().click();
    await browser.keys(["Control", "End"]);
    await writeFile(path, outsideEdit);
    await browser.keys("Unsaved");
    await conflict().waitForDisplayed({ timeout: 10000 });
    assert.equal(await editor().getText(), original + "Unsaved");
    assert.equal(await readFile(path, "utf8"), outsideEdit);
    check("従来の4ペインビューアーで外部変更と未保存編集の競合を再現");

    await browser.keys(["Control", ","]);
    await dialog().waitForDisplayed();
    await dialog().$("button*=よく使う").click();
    await dialog()
      .$('.//label[contains(., "ファイルビューアーのタブを有効にする")]/input')
      .click();
    await dialog().$("button=変更を保存").click();
    await browser.waitUntil(
      async () => {
        if (!(await dialog().isExisting())) return true;
        return await dialog().$('[role="alert"]').isDisplayed();
      },
      { timeout: 10000, timeoutMsg: "ファイルタブ有効化の結果" },
    );
    const enabled = (await ipc("get_settings")).general.readerTabs;
    if (await dialog().isExisting()) {
      await browser.keys("Escape");
      await dialog().waitForExist({ reverse: true });
    }
    if (enabled) {
      await tile(pdf).click({ button: "middle" });
      await bar()
        .$('[role="tab"][title="Other reader.pdf"]')
        .waitForDisplayed();
    }
    assert.equal(await readFile(path, "utf8"), outsideEdit);
    const retained = await conflict().isDisplayed();
    assert.deepEqual(
      { enabled, retained },
      { enabled: false, retained: true },
      "保存競合がある場合は設定変更を中止して従来の編集画面を保持する",
    );
    assert.equal(await editor().getText(), original + "Unsaved");

    await writeFile(path, original);
    await conflict().$("button=ファイルの内容を読み込む").click();
    await browser.waitUntil(
      async () => (await editor().getText()) === original,
    );
    check(
      "競合時はファイルタブを有効化せず、旧ビューアーの未保存編集と外部変更を保持",
    );
  },
);
