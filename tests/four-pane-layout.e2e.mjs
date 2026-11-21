import assert from "node:assert/strict";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";

await withApp(
  "four-pane-layout",
  {
    port: 4573,
    build: (folder) =>
      new Map([
        [join(folder, "01 最初.txt"), Buffer.from("First reader file")],
        [join(folder, "02 次.txt"), Buffer.from("Second reader file")],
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
        return { list: rect(".folder-view"), reader: rect(".document-reader") };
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
    await browser.$('[aria-label="フォルダの一覧に戻る"]').click();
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
    await reader().waitForExist({ reverse: true });
    assert.ok(await list().isDisplayed());
    app.check(
      "Arrow keys move the focused list selection, Enter and double-click switch readers, and Escape closes only the reader",
    );

    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Studio Studies")
      .click();
    await browser.waitUntil(async () =>
      (await browser.$(".location-title").getText()).includes("Studio Studies"),
    );
    await openFirst();
    await editor().click();
    await browser.keys(["Alt", "ArrowLeft"]);
    await waitText("First reader file");
    await tile(first).click();
    assert.equal(
      await browser.execute(
        () => !!document.activeElement.closest(".folder-view"),
      ),
      true,
    );
    await browser.keys(["Alt", "ArrowLeft"]);
    await reader().waitForExist({ reverse: true });
    await browser.waitUntil(async () =>
      (await browser.$(".location-title").getText()).includes("すべて"),
    );
    app.check(
      "Alt+Left follows library history only with focus in the explorer",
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
