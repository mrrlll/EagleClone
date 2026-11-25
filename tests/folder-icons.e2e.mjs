import { referenceStudies, withApp } from "./support/app.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { contextMenu, tree } from "./support/ui.mjs";

await withApp(
  "folder-icons",
  {
    originalsName: "References",
    build: referenceStudies,
  },
  async ({ browser, run, ipc, check }) => {
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 4,
    );
    const create = await browser.$(".collection-create");
    await create.$("summary").click();
    await create.$('[aria-label="フォルダ名"]').setValue("References board");
    await create.$("button=作成").click();
    await browser.$(".sidebar-views .nav-row").click();
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 4,
    );
    const assets = (
        await ipc("query_assets", { text: "", offset: 0, source: null })
      ).items,
      board = (await ipc("collections")).find(
        (c) => c.name === "References board",
      );
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=References")
      .click({ button: "right" });
    await contextMenu(browser).waitForDisplayed();
    await contextMenu(browser).$("button*=フォルダアイコン・カラー").click();
    await browser.$(".appearance-picker").waitForDisplayed();
    await browser.$('[aria-label="アイコン star"]').click();
    await browser.$('[aria-label="色 #f06d6d"]').click();
    await browser.$(".appearance-picker").$("button=適用").click();
    await browser.waitUntil(async () =>
      (
        await browser
          .$('[aria-label="参照フォルダ"]')
          .$("button*=References")
          .$("svg")
          .getAttribute("style")
      ).includes("rgb(240, 109, 109)"),
    );
    // Subfolders: the checkbox (on by default) makes them look the same, and
    // their own appearances give way; off, the folder alone changes.
    const color = async (name) =>
      (await tree(browser)
        .$(`button*=${name}`)
        .$("svg")
        .getAttribute("style")) ?? "";
    const picker = async (name) => {
      await tree(browser).$(`button*=${name}`).click({ button: "right" });
      await contextMenu(browser).waitForDisplayed();
      await contextMenu(browser).$("button*=フォルダアイコン・カラー").click();
      await browser.$(".appearance-picker").waitForDisplayed();
    };
    const subfolders = () =>
      browser.$(".appearance-picker").$(".appearance-subfolders input");
    const applyPicker = async () => {
      await browser.$(".appearance-picker").$("button=適用").click();
      await browser.$(".appearance-picker").waitForExist({ reverse: true });
    };
    await tree(browser).$("button*=References").click();
    await tree(browser).$("button*=Child").waitForDisplayed();
    assert.match(
      await color("Child"),
      /rgb\(240, 109, 109\)/,
      "the subfolder follows",
    );
    // A subfolder set on its own only.
    await picker("Child");
    assert.equal(await subfolders().isSelected(), true, "on by default");
    await browser.$('[aria-label="色 #6baee8"]').click();
    await subfolders().click();
    await applyPicker();
    await browser.waitUntil(async () =>
      /rgb\(107, 174, 232\)/.test(await color("Child")),
    );
    // The parent again with subfolders on: the subfolder's own goes.
    await picker("References");
    await applyPicker();
    await browser.waitUntil(async () =>
      /rgb\(240, 109, 109\)/.test(await color("Child")),
    );
    // The parent for itself only: the subfolder is plain again.
    await picker("References");
    await subfolders().click();
    await applyPicker();
    await browser.waitUntil(
      async () => !(await color("Child")).includes("rgb"),
    );
    assert.match(await color("References"), /rgb\(240, 109, 109\)/);
    check(
      "parent folder icon/color: subfolders follow with the checkbox (on by default), their own settings give way; off, the parent alone",
    );
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=References")
      .click({ button: "right" });
    await contextMenu(browser).waitForDisplayed();
    await contextMenu(browser).$("button*=フォルダアイコン・カラー").click();
    await browser.$(".appearance-picker").$("button=絵文字").click();
    await browser.$(".EmojiPickerReact").waitForDisplayed();
    await browser.saveScreenshot(join(run, "icon-picker.png"));
    check("folder SVG icon/color apply and emoji-library picker opens");
    await browser.$(".appearance-picker").$("button=キャンセル").click();
  },
);
