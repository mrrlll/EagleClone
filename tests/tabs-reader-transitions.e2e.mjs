import assert from "node:assert/strict";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { outlinedPdf, withApp } from "./support/app.mjs";
import { nativeConfirm } from "./support/native-confirm.mjs";
import { menuItem } from "./support/ui.mjs";

const memo = "Draft.txt";
const pdf = "Reference.pdf";
const initial = "Initial draft";
const outsideEdit = "External revision";

await withApp(
  "tabs-reader-transitions",
  {
    build: (folder) =>
      new Map([
        [join(folder, memo), Buffer.from(initial)],
        [join(folder, pdf), outlinedPdf(true)],
      ]),
  },
  async ({ browser, check, ipc, originals, run }) => {
    const settings = await ipc("get_settings");
    await ipc("save_settings", {
      settings: {
        ...settings,
        paneLayout: "four",
        explorerPosition: "top",
        general: { ...settings.general, explorerTabs: true, readerTabs: true },
      },
    });
    await browser.setWindowSize(1440, 1000);
    await browser.refresh();

    const assets = (await ipc("search_assets", { request: {} })).items;
    const tile = (name) =>
      browser.$(
        `[data-asset-id="${assets.find((asset) => asset.name === name).id}"]`,
      );
    const bar = () => browser.$('[aria-label="ファイルビューアーのタブ"]');
    const tab = (name) =>
      bar().$(`.//button[@role="tab" and @title=${JSON.stringify(name)}]`);
    const shown = (selector) =>
      browser.$(`.reader-tab-panels [role=tabpanel]:not([inert]) ${selector}`);
    const editor = () => shown(".document-reader .cm-content");
    const conflict = () => shown(".document-conflict");
    const dialog = () => browser.$(".settings-dialog");
    const path = join(originals, memo);
    const wait = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 12000, timeoutMsg });
    async function openInTab(name) {
      await tile(name).waitForDisplayed();
      await tile(name).click({ button: "right" });
      const open = await menuItem(browser, "新しいタブで開く");
      await open.waitForEnabled();
      await open.click();
      await tab(name).waitForDisplayed();
    }
    async function setThreePanes() {
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
      await dialog().$("button*=よく使う").click();
      await dialog()
        .$('select[aria-label="ペインの表示"]')
        .selectByAttribute("value", "three");
      await dialog().$("button=変更を保存").click();
      await wait(
        async () =>
          !(await dialog().isExisting()) ||
          (await browser.$('.settings-dialog [role="alert"]').isDisplayed()),
        "4→3の処理完了",
      );
    }

    await openInTab(memo);
    await editor().waitForDisplayed();
    assert.equal(await editor().getText(), initial);
    await openInTab(pdf);
    await shown(".pdf-reader").waitForDisplayed();
    await writeFile(path, outsideEdit);
    await tab(memo).click();
    await wait(
      async () => (await editor().getText()) === outsideEdit,
      "非表示中に更新された文書を再表示で読み込む",
    );
    check(
      "保存済み文書の非表示中に原本を書き換え、タブ再表示だけで最新版を読む",
    );

    await editor().click();
    await browser.keys(["Control", "End"]);
    await writeFile(path, "Conflicting revision");
    await browser.keys("Unsaved");
    await conflict().waitForDisplayed({ timeout: 10000 });
    await tab(pdf).click();
    await setThreePanes();
    assert.equal((await ipc("get_settings")).paneLayout, "four");
    await browser.keys("Escape");
    await dialog().waitForExist({ reverse: true });
    await tab(memo).click();
    await conflict().waitForDisplayed();
    assert.equal(await editor().getText(), outsideEdit + "Unsaved");
    assert.equal(await readFile(path, "utf8"), "Conflicting revision");
    await browser.saveScreenshot(join(run, "layout-conflict-retained.png"));
    check(
      "裏側の文書に保存競合があれば4→3を中断し、両方のタブと未保存の編集を保持",
    );

    await writeFile(path, initial);
    await conflict().$("button=ファイルの内容を読み込む").click();
    await wait(
      async () => (await editor().getText()) === initial,
      "競合後に元の原本を再読み込み",
    );
    await editor().click();
    await browser.keys(["Control", "End"]);
    await browser.keys("Saved");
    await tab(pdf).click();
    await setThreePanes();
    assert.equal((await ipc("get_settings")).paneLayout, "three");
    await bar().waitForExist({ reverse: true });
    await browser.$(".pdf-reader").waitForDisplayed();
    assert.equal(await readFile(path, "utf8"), initial + "Saved");
    // Restore the fixture after verifying the real save.
    await writeFile(path, initial);
    check(
      "保存できる裏側の文書は4→3で内容を保存し、前面のPDFだけを表示し続ける",
    );

    await browser.$('[aria-label="4ペインに切り替える"]').click();
    await tab(pdf).waitForDisplayed();
    const main = await browser.getWindowHandle();
    await tab(pdf).click({ button: "right" });
    await (await menuItem(browser, "別ウインドウに移す")).click();
    await wait(
      async () => (await browser.getWindowHandles()).length === 2,
      "PDFの移動先ウインドウ",
    );
    const popup = (await browser.getWindowHandles()).find(
      (handle) => handle !== main,
    );
    try {
      await browser.switchToWindow(popup);
      await browser
        .$(".viewer-window .pdf-reader .textLayer span")
        .waitForExist({ timeout: 15000 });
      await browser.keys("Escape");
    } finally {
      await browser.switchToWindow(main);
    }
    await tab(pdf).waitForExist({ reverse: true });
    await wait(
      async () => (await browser.getWindowHandles()).length === 1,
      "試験用の別ウインドウを閉じる",
    );
    check("別ウインドウでPDFを実際に読み込めた後、移動元のタブが消える");

    await openInTab(memo);
    await editor().waitForDisplayed();
    assert.equal(await editor().getText(), initial);
    await editor().click();
    await browser.keys(["Control", "End"]);
    const incoming = join(run, "Replacement draft.txt");
    const retired = join(run, "Retired draft.txt");
    const replacement = "Different original with the same filename";
    await writeFile(incoming, replacement);
    await rename(path, retired);
    await rename(incoming, path);
    await unlink(retired);
    await browser.keys("Draft");
    await browser.keys(["Control", "s"]);
    const discard = () => conflict().$("button=下書きを破棄");
    await discard().waitForEnabled();
    const rejection = browser.$(
      '//div[contains(@class,"toast") and @role="alert"][.//p[contains(.,"原本が別のファイルに差し替えられています")]]',
    );
    await rejection.waitForDisplayed();
    assert.equal((await browser.$$('.toast[role="alert"]')).length, 1);
    assert.match(await rejection.getText(), /文書を保存できませんでした/);
    await rejection.$('[aria-label="通知を閉じる"]').click();
    assert.equal(await editor().getText(), initial + "Draft");
    assert.equal(await editor().getAttribute("contenteditable"), "false");
    assert.equal(await conflict().$("button=本文をコピー").isDisplayed(), true);
    assert.equal(await readFile(path, "utf8"), replacement);

    const discardConfirm = {
      title: "下書きを破棄",
      message: /「Draft\.txt」の未保存の下書きを破棄しますか/,
    };
    await discard().click();
    await nativeConfirm({ ...discardConfirm, button: /^キャンセル$/ });
    await discard().waitForEnabled();
    assert.equal(await editor().getText(), initial + "Draft");
    await discard().click();
    await nativeConfirm({ ...discardConfirm, button: /^破棄$/ });
    await discard().waitForExist({ reverse: true });
    await bar().$('[aria-label="Draft.txt を閉じる"]').click();
    await tab(memo).waitForExist({ reverse: true });
    assert.equal(await readFile(path, "utf8"), replacement);
    await writeFile(path, initial);
    check(
      "同名の別原本へ書き込まず、旧編集を読み取り専用で保持。下書きの取消で保持し、明示破棄後はタブを閉じられる",
    );
  },
);
