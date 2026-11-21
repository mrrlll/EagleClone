import assert from "node:assert/strict";
import { join } from "node:path";
import { outlinedPdf, withApp } from "./support/app.mjs";

await withApp(
  "four-pane-layout",
  {
    port: 4573,
    build: (folder) =>
      new Map([
        [join(folder, "01 最初.txt"), Buffer.from("First reader file")],
        [join(folder, "02 次.txt"), Buffer.from("Second reader file")],
        [join(folder, "03 閲覧テスト.pdf"), outlinedPdf(true)],
        [join(folder, "資料", "資料.txt"), Buffer.from("Nested file")],
      ]),
  },
  async (app) => {
    let { browser } = app;
    const first = "01 最初.txt";
    const second = "02 次.txt";
    const list = () => browser.$(".folder-view");
    const tile = (name) => list().$(`.//button[contains(., "${name}")]`);
    const editor = () => browser.$(".document-reader .cm-content");
    const reader = () => browser.$(".document-reader");
    const divider = () => browser.$(".explorer-resizer");
    const layoutButton = (n) =>
      browser.$(`[aria-label="${n}ペインに切り替える"]`);
    const waitText = (text) =>
      browser.waitUntil(async () => (await editor().getText()) === text);
    async function openFirst() {
      await tile(first).waitForDisplayed();
      await tile(first).doubleClick();
      await waitText("First reader file");
    }
    const dialog = () => browser.$(".settings-dialog");
    const layoutSetting = () => dialog().$('select[aria-label="ペインの表示"]');
    async function settings() {
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
    }
    const bounds = () =>
      browser.execute(() => {
        const rect = (selector) =>
          document.querySelector(selector).getBoundingClientRect().toJSON();
        return {
          list: rect(".folder-view"),
          reader: rect(".inline-reader-pane"),
        };
      });

    assert.equal((await app.ipc("get_settings")).paneLayout, "three");
    await openFirst();
    assert.equal(await list().isDisplayed(), false);
    await layoutButton(4).click();
    await list().waitForDisplayed();
    await waitText("First reader file");
    await settings();
    assert.equal(await layoutSetting().getValue(), "four");
    await browser.keys("Escape");
    await dialog().waitForExist({ reverse: true });
    browser = await app.restart();
    await openFirst();
    await list().waitForDisplayed();
    await layoutButton(3).waitForDisplayed();
    app.check(
      "Three panes by default; the toolbar switches to four and saves the setting across restart",
    );

    for (const [position, matches] of [
      ["right", ({ list, reader }) => list.left > reader.right],
      ["top", ({ list, reader }) => list.bottom < reader.top],
      ["left", ({ list, reader }) => list.right < reader.left],
      ["bottom", ({ list, reader }) => list.top > reader.bottom],
    ]) {
      await settings();
      await dialog()
        .$('select[aria-label="一覧の位置（4ペイン）"]')
        .selectByAttribute("value", position);
      await dialog().$("button=変更を保存").click();
      await dialog().waitForExist({ reverse: true });
      await browser.waitUntil(async () => matches(await bounds()));
      await browser.saveScreenshot(join(app.run, `four-pane-${position}.png`));
    }
    app.check(
      "The explorer sits on the chosen side of the reader in all four directions",
    );

    const before = await bounds();
    await browser
      .action("pointer")
      .move({ origin: await divider() })
      .down()
      .move({ origin: "pointer", x: 0, y: -70, duration: 250 })
      .up()
      .perform();
    await browser.waitUntil(
      async () => (await bounds()).list.height > before.list.height + 35,
    );
    const resized = await bounds();
    await browser.waitUntil(
      async () => (await app.ipc("get_preferences")).explorerShare > 40,
    );
    await browser.$('[aria-label="ビューアーを閉じる"]').click();
    await reader().waitForExist({ reverse: true });
    await openFirst();
    assert.ok(Math.abs((await bounds()).list.height - resized.list.height) < 2);
    browser = await app.restart();
    await openFirst();
    assert.ok(Math.abs((await bounds()).list.height - resized.list.height) < 2);
    app.check(
      "The horizontal divider resizes the explorer and remembers its share after reopening and restart",
    );

    await tile(first).click();
    await browser.keys("ArrowRight");
    await browser.waitUntil(
      async () => (await tile(second).getAttribute("aria-selected")) === "true",
    );
    await waitText("First reader file");
    await browser.keys("Enter");
    await waitText("Second reader file");
    await tile(first).doubleClick();
    await waitText("First reader file");
    await tile(second).click();
    await browser.keys("Escape");
    await waitText("First reader file");
    await browser.waitUntil(
      async () =>
        (await tile(second).getAttribute("aria-selected")) === "false",
    );
    await editor().click();
    await browser.keys("Escape");
    await reader().waitForExist({ reverse: true });
    assert.ok(await list().isDisplayed());
    app.check(
      "The explorer owns selection and file opening; Escape closes the reader only when it has focus",
    );

    await settings();
    await dialog()
      .$('select[aria-label="一覧の位置（4ペイン）"]')
      .selectByAttribute("value", "left");
    await dialog().$("button=変更を保存").click();
    await dialog().waitForExist({ reverse: true });
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Studio Studies")
      .click();
    const location = () => browser.$(".location-title strong").getText();
    const at = (name) =>
      browser.waitUntil(async () => (await location()) === name);
    await at("Studio Studies");
    await tile("03 閲覧テスト.pdf").doubleClick();
    const page = () => browser.$('[aria-label="PDFのページ番号"]');
    await page().waitForEnabled();
    await page().click();
    await browser.keys(["Control", "a"]);
    await browser.keys("3");
    await browser.keys("Enter");
    await browser.waitUntil(async () => (await page().getValue()) === "3");
    const pdf = await browser.$(".pdf-reader");
    const readerUnchanged = async () => {
      assert.equal((await browser.$(".pdf-reader")).elementId, pdf.elementId);
      assert.equal(await page().getValue(), "3");
    };
    await browser.$('summary[aria-label="表示と並べ替え"]').waitForDisplayed();
    await browser.$('[aria-label="画像を検索"]').waitForDisplayed();
    const enterFolder = async () => {
      await browser.$(".subfolder-card").doubleClick();
      await at("資料");
      await readerUnchanged();
    };
    await enterFolder();
    await browser.$('[aria-label="前の場所に戻る"]').click();
    await at("Studio Studies");
    await readerUnchanged();
    await browser.saveScreenshot(join(app.run, "pdf-after-explorer-back.png"));
    await browser.$('[aria-label="次の場所に進む"]').click();
    await at("資料");
    await page().click();
    await browser.keys(["Alt", "ArrowLeft"]);
    assert.equal(await location(), "資料");
    await readerUnchanged();
    await tile("資料.txt").click();
    await browser.keys(["Alt", "ArrowLeft"]);
    await at("Studio Studies");
    await readerUnchanged();
    app.check(
      "The normal toolbar and Alt+Left navigate folders while the same PDF stays open at page 3",
    );

    // 「上の階層へ」 (button and Alt+↑ from the list) leaves the viewer alone;
    // Alt+↑ with the viewer focused does nothing.
    const up = () => browser.$('[aria-label="上の階層へ"]');
    assert.ok(!(await up().isEnabled()), "the registered root has no parent");
    await browser.$('[aria-label="次の場所に進む"]').click();
    await at("資料");
    await up().click();
    await at("Studio Studies");
    await readerUnchanged();
    await enterFolder();
    await tile("資料.txt").click();
    await browser.keys(["Alt", "ArrowUp"]);
    await at("Studio Studies");
    await readerUnchanged();
    await enterFolder();
    await page().click();
    await browser.keys(["Alt", "ArrowUp"]);
    assert.equal(await location(), "資料");
    await readerUnchanged();
    await up().click();
    await at("Studio Studies");
    await readerUnchanged();
    app.check(
      "Go up (button, Alt+Up in the list) keeps the same PDF open at page 3; Alt+Up in the viewer does nothing",
    );

    await openFirst();
    await layoutButton(3).click();
    await list().waitForDisplayed({ reverse: true });
    await waitText("First reader file");
    assert.equal((await app.ipc("get_settings")).paneLayout, "three");
    await layoutButton(4).click();
    await list().waitForDisplayed();
    const main = await browser.getWindowHandle();
    const original = await browser.getWindowHandles();
    await browser.$('[aria-label="別ウインドウで開く"]').click();
    await browser.waitUntil(
      async () =>
        (await browser.getWindowHandles()).length === original.length + 1,
    );
    const popup = (await browser.getWindowHandles()).find(
      (handle) => !original.includes(handle),
    );
    await browser.switchToWindow(main);
    await reader().waitForExist({ reverse: true });
    assert.equal(await divider().isExisting(), false);
    assert.ok(await list().isDisplayed());
    await browser.switchToWindow(popup);
    await waitText("First reader file");
    assert.equal(await list().isExisting(), false);
    await browser.$('[aria-label="ウィンドウを閉じる"]').click();
    await browser.switchToWindow(main);
    app.check(
      "Returning to three panes preserves the reader; popping out from four panes expands the explorer",
    );
  },
);
