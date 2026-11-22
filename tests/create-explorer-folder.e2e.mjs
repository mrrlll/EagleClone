import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

const defaultName = "新しいフォルダー";

await withApp(
  "create-explorer-folder",
  {
    port: 4583,
    build: (folder) => studies(join(folder, "Second source folder"), 1),
  },
  async ({ browser, check, ipc, originals, run }) => {
    await browser.setWindowSize(1440, 900);
    const context = () => browser.$(".catalog-context-menu");
    const createItem = () => context().$('button[role="menuitem"]');
    const dialog = () => browser.$(".context-name-dialog");
    const nameField = () => dialog().$('input[aria-label="名前"]');
    const nameError = () => dialog().$('[role="alert"]');
    const tree = () => browser.$('[aria-label="参照フォルダ"]');
    const row = (name) => tree().$("button*=" + name);
    const pane = (id) => browser.$(`[data-explorer-pane="${id}"]`);
    const canvas = (id = "primary") => pane(id).$(".canvas");
    const card = (name, id = "primary") =>
      pane(id).$(`.subfolder-card[aria-label="${name}を開く"]`);
    const palette = () => browser.$(".command-palette");
    const command = () => palette().$('[role="option"]');
    const shortcut = () => browser.keys(["Control", "Shift", "n"]);
    const save = (file) => browser.saveScreenshot(join(run, file));
    const wait = (condition, timeoutMsg) =>
      browser.waitUntil(condition, { timeout: 10000, timeoutMsg });

    async function blankClick(button, id = "primary") {
      const element = await canvas(id);
      await element.waitForDisplayed();
      const { width, height } = await element.getSize();
      await element.click({
        button,
        x: Math.round(width * 0.35),
        y: Math.round(height * 0.35),
      });
    }

    async function expectEditor(name, id = "primary") {
      await dialog().waitForDisplayed();
      assert.equal(await nameField().getValue(), name);
      await card(name, id).waitForDisplayed();
      assert.equal(await card(name, id).getAttribute("aria-pressed"), "true");
      assert.deepEqual(
        await browser.execute(() => {
          const field = document.activeElement;
          return [field.selectionStart, field.selectionEnd];
        }),
        [0, name.length],
      );
    }

    async function typeName(name) {
      const field = await nameField();
      await field.click();
      await browser.keys(["Control", "a"]);
      await browser.keys("Backspace");
      await field.addValue(name);
      await browser.keys("Enter");
    }

    async function expectFolder(name) {
      await card(name).waitForDisplayed();
      assert.equal(await card(name).getAttribute("aria-pressed"), "true");
      assert.ok((await stat(join(originals, name))).isDirectory());
      await row(name).waitForDisplayed();
    }

    const collection = async (name, filter) =>
      ipc("save_collection", {
        collection: { id: "", name, parent_id: null, filter },
      });
    const parent = await collection("制作フォルダ", null);
    await collection("対象外スマートフォルダ", {
      kind: "text",
      value: "unmatched",
    });
    await browser.refresh();

    await row("Studio Studies").click();
    await blankClick("right");
    await createItem().waitForDisplayed();
    assert.match(await createItem().getText(), /^新しいフォルダ/);
    await createItem().click();
    await expectEditor(defaultName);
    await save("disk-folder-editor.png");
    await typeName("使えない:名前");
    await nameError().waitForDisplayed();
    assert.match(await nameError().getText(), /使えない文字/);
    await browser.$(".toast[data-kind=error]").waitForDisplayed();
    await typeName("撮影資料");
    await dialog().waitForExist({ reverse: true });
    await expectFolder("撮影資料");
    await browser.$(".toast button").click();
    await save("disk-folder-created.png");
    check("空白の右クリックから実フォルダを作り、名前変更後も一覧と参照元ツリーに出る");

    await blankClick("left");
    await shortcut();
    await expectEditor(defaultName);
    await browser.keys("Escape");
    await dialog().waitForExist({ reverse: true });
    await expectFolder(defaultName);
    await wait(
      () =>
        browser.execute(() =>
          Boolean(document.activeElement?.closest("[data-explorer-pane]")),
        ),
      "名前の編集を閉じたあと一覧にフォーカスが戻る",
    );
    await shortcut();
    await expectEditor(`${defaultName} (2)`);
    await typeName("撮影資料");
    await nameError().waitForDisplayed();
    assert.match(await nameError().getText(), /同じ名前/);
    await browser.keys("Escape");
    await dialog().waitForExist({ reverse: true });
    await expectFolder(`${defaultName} (2)`);
    await browser.$(".toast button").click();
    await save("disk-numbered-folders.png");
    check("Ctrl+Shift+N の連続作成で連番を付け、Esc でも作成済みのフォルダを残す");

    await browser.$(".sidebar").$("button*=制作フォルダ").click();
    await browser.keys(["Control", "k"]);
    await palette().$('input[role="combobox"]').setValue("新しいフォルダ");
    await command().waitForDisplayed();
    assert.match(await command().getText(), /^新しいフォルダ/);
    await command().click();
    await expectEditor(defaultName);
    await typeName("子フォルダ");
    await dialog().waitForExist({ reverse: true });
    await card("子フォルダ").waitForDisplayed();
    assert.equal(await card("子フォルダ").getAttribute("aria-pressed"), "true");
    assert.ok(
      (await ipc("collections")).some(
        (c) => c.name === "子フォルダ" && c.parent_id === parent.id,
      ),
    );
    await save("collection-child.png");
    check("コマンドパレットでコレクションの子フォルダを作り、一覧に表示する");

    await browser.$(".smart-folders").$("button*=対象外スマートフォルダ").click();
    await blankClick("right");
    await createItem().waitForDisplayed();
    assert.equal(await createItem().isEnabled(), false);
    await save("smart-folder-disabled.png");
    await browser.keys("Escape");
    await blankClick("left");
    await shortcut();
    assert.equal(await dialog().isExisting(), false);
    await browser.keys(["Control", "k"]);
    await palette().$('input[role="combobox"]').setValue("新しいフォルダ");
    await palette().$('[role="listbox"][aria-busy="false"]').waitForDisplayed();
    assert.ok(
      !(await palette().$$('[role="option"] > span').map((item) => item.getText()))
        .includes("新しいフォルダ"),
    );
    await browser.keys("Escape");
    check("スマートフォルダでは右クリック、ショートカット、パレットのいずれからも作成できない");

    const [source] = await ipc("sources");
    const second = (await ipc("list_folders", { path: source.path })).find(
      (folder) => folder.name === "Second source folder",
    );
    await ipc("save_ui_state", {
      key: "explorers",
      value: JSON.stringify({
        panes: [
          { id: "primary", location: { libraryView: "all", source: source.path } },
          { id: "secondary", location: { libraryView: "all", source: second.path } },
        ],
        split: { direction: "row", share: 50 },
        activePaneId: "primary",
      }),
    });
    await browser.refresh();
    await canvas("secondary").waitForDisplayed();
    await row("Studio Studies").waitForDisplayed();
    await browser.execute((button) => button.focus(), await row("Studio Studies"));
    await shortcut();
    assert.equal(await dialog().isExisting(), false);
    await blankClick("left", "secondary");
    await shortcut();
    await expectEditor(defaultName, "secondary");
    await browser.keys("Escape");
    await dialog().waitForExist({ reverse: true });
    assert.ok((await stat(join(originals, second.name, defaultName))).isDirectory());
    await assert.rejects(stat(join(originals, `${defaultName} (3)`)), {
      code: "ENOENT",
    });
    await save("split-focused-folder.png");
    check("分割中は一覧にフォーカスがあるときだけ、その一覧の場所に作る");
  },
);
