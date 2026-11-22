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
    const tree = () => browser.$('[aria-label="参照フォルダ"]');
    const row = (name) => tree().$("button*=" + name);
    const pane = (id) => browser.$(`[data-explorer-pane="${id}"]`);
    const editor = (id = "primary") => pane(id).$(".subfolder-card--editing");
    const nameField = (id = "primary") => editor(id).$('input[aria-label="フォルダ名"]');
    const nameError = () => editor().$('[role="alert"]');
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
      await editor(id).waitForDisplayed();
      assert.equal(await nameField(id).getValue(), name);
      assert.match(await editor(id).getAttribute("class"), /\bselected\b/);
      assert.equal(await browser.$(".context-name-dialog").isExisting(), false);
      assert.deepEqual(
        await browser.execute((input) => [
          document.activeElement === input,
          input.selectionStart,
          input.selectionEnd,
        ], await nameField(id)),
        [true, 0, name.length],
      );
    }

    async function typeName(name, commit = true) {
      const field = await nameField();
      await field.click();
      await browser.keys(["Control", "a"]);
      await browser.keys("Backspace");
      if (name) await field.addValue(name);
      if (commit) await browser.keys("Enter");
    }

    async function expectFolder(name) {
      await card(name).waitForDisplayed();
      assert.equal(await card(name).getAttribute("aria-pressed"), "true");
      assert.ok((await stat(join(originals, name))).isDirectory());
      await row(name).waitForDisplayed();
    }

    const collection = async (name, filter, parentId = null) =>
      ipc("save_collection", {
        collection: { id: "", name, parent_id: parentId, filter },
      });
    const parent = await collection("制作フォルダ", null);
    await collection("既存の子フォルダ", null, parent.id);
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
    await save("disk-inline-editor.png");
    await typeName("");
    await nameError().waitForDisplayed();
    assert.match(await nameError().getText(), /フォルダ名を入力/);
    await typeName("使えない:名前");
    await nameError().waitForDisplayed();
    assert.match(await nameError().getText(), /使えない文字/);
    await save("disk-inline-error.png");
    await typeName("撮影資料");
    await editor().waitForExist({ reverse: true });
    await expectFolder("撮影資料");
    await save("disk-folder-created.png");
    check("空白の右クリックから実フォルダを作り、名前変更後も一覧と参照元ツリーに出る");

    await blankClick("left");
    await shortcut();
    await expectEditor(defaultName);
    await browser.keys("Escape");
    await editor().waitForExist({ reverse: true });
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
    await editor().waitForExist({ reverse: true });
    await expectFolder(`${defaultName} (2)`);
    await save("disk-numbered-folders.png");
    check("Ctrl+Shift+N の連続作成で連番を付け、Esc でも作成済みのフォルダを残す");

    await browser.$(".sidebar").$("button*=制作フォルダ").click();
    await browser.keys(["Control", "k"]);
    await palette().$('input[role="combobox"]').setValue("新しいフォルダ");
    await command().waitForDisplayed();
    assert.match(await command().getText(), /^新しいフォルダ/);
    await command().click();
    await expectEditor(defaultName);
    await save("collection-inline-editor.png");
    await typeName("既存の子フォルダ", false);
    await blankClick("left");
    await nameError().waitForDisplayed();
    assert.match(await nameError().getText(), /同じ名前/);
    await wait(
      async () =>
        browser.execute((field) => field === document.activeElement, await nameField()),
      "入力欄を離れた後のエラーでも編集に戻れる",
    );
    await typeName("子フォルダ", false);
    await blankClick("left");
    await editor().waitForExist({ reverse: true });
    await card("子フォルダ").waitForDisplayed();
    assert.equal(await card("子フォルダ").getAttribute("aria-pressed"), "true");
    assert.ok(
      (await ipc("collections")).some(
        (c) => c.name === "子フォルダ" && c.parent_id === parent.id,
      ),
    );
    await save("collection-child.png");
    check("子コレクションのカードで重複エラーを出し、入力欄の外をクリックして名前を確定する");

    await browser.$(".smart-folders").$("button*=対象外スマートフォルダ").click();
    await blankClick("right");
    await createItem().waitForDisplayed();
    assert.equal(await createItem().isEnabled(), false);
    await save("smart-folder-disabled.png");
    await browser.keys("Escape");
    await blankClick("left");
    await shortcut();
    assert.equal(await editor().isExisting(), false);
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
    assert.equal(await browser.$(".subfolder-card--editing").isExisting(), false);
    await blankClick("left", "secondary");
    await shortcut();
    await expectEditor(defaultName, "secondary");
    await save("split-inline-editor.png");
    await browser.keys("Escape");
    await editor("secondary").waitForExist({ reverse: true });
    assert.ok((await stat(join(originals, second.name, defaultName))).isDirectory());
    await assert.rejects(stat(join(originals, `${defaultName} (3)`)), {
      code: "ENOENT",
    });
    await save("split-focused-folder.png");
    check("分割中は一覧にフォーカスがあるときだけ、その一覧の場所に作る");
  },
);
