import { operationDialog } from "./support/ui.mjs";
import assert from "node:assert/strict";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

await withApp(
  "subfolder-drop",
  {
    build: async (root) => {
      await mkdir(join(root, "Archive"));
      await mkdir(join(root, "Other", "Inbox"), { recursive: true });
      return studies(root, 4);
    },
  },
  async ({ browser, ipc, originals, run, check }) => {
    await browser.setWindowSize(1440, 900);
    const assets = (await ipc("search_assets", { request: {} })).items.sort(
      (a, b) => a.name.localeCompare(b.name),
    );
    const [first, second, third, fourth] = assets;
    const [source] = await ipc("sources");
    const { path: otherPath } = (
      await ipc("list_folders", { path: source.path })
    ).find((folder) => folder.name === "Other");
    const pane = (id) => browser.$(`[data-explorer-pane="${id}"]`);
    const card = (name, id = "primary") =>
      pane(id).$(`.subfolder-card[aria-label="${name}を開く"]`);
    const tile = (asset) =>
      pane("primary").$(`.tile[data-asset-id="${asset.id}"]`);
    const dialog = () => operationDialog(browser);
    const save = (file) => browser.saveScreenshot(join(run, file));
    const wait = (condition, timeoutMsg) =>
      browser.waitUntil(condition, { timeout: 10000, timeoutMsg });

    async function drop(asset, folder, screenshot) {
      const from = await tile(asset);
      await from.waitForDisplayed();
      await folder.waitForDisplayed();
      const pointer = (actions) =>
        browser.performActions([
          {
            type: "pointer",
            id: "subfolder-drag",
            parameters: { pointerType: "mouse" },
            actions,
          },
        ]);
      await pointer([
        { type: "pointerMove", origin: from, x: 0, y: 0 },
        { type: "pointerDown", button: 0 },
        { type: "pause", duration: 150 },
        { type: "pointerMove", origin: "pointer", x: 14, y: 0, duration: 150 },
        { type: "pointerMove", origin: folder, x: 0, y: 0, duration: 600 },
      ]);
      try {
        await wait(
          async () => (await folder.getAttribute("data-drop-target")) === "true",
          "サブフォルダのカードがドロップ先としてハイライトされる",
        );
        if (screenshot) await save(screenshot);
      } finally {
        await pointer([{ type: "pointerUp", button: 0 }]);
        await browser.releaseActions();
      }
    }

    async function selectTogether(a, b) {
      await tile(a).click();
      await browser.performActions([
        {
          type: "key",
          id: "subfolder-control",
          actions: [
            { type: "keyDown", value: "\uE009" },
            { type: "pause" },
            { type: "pause" },
            { type: "keyUp", value: "\uE009" },
          ],
        },
        {
          type: "pointer",
          id: "subfolder-select",
          parameters: { pointerType: "mouse" },
          actions: [
            { type: "pointerMove", origin: await tile(b), x: 0, y: 0 },
            { type: "pointerDown", button: 0 },
            { type: "pointerUp", button: 0 },
            { type: "pause" },
          ],
        },
      ]);
      await browser.releaseActions();
      await wait(
        async () => (await pane("primary").$$(".tile.selected")).length === 2,
        "2 ファイルが選択される",
      );
    }

    async function confirmMove(files, directory, screenshot) {
      await dialog().waitForDisplayed();
      assert.match(await dialog().getText(), /元ファイルの移動/);
      assert.equal(
        (await dialog().$$(".operation-items > div")).length,
        files.length,
      );
      const preview = await dialog().$(".operation-items").getText();
      for (const { name } of files) {
        assert.ok(preview.includes(join(...directory, name)));
        await access(join(originals, name));
      }
      if (screenshot) await save(screenshot);
      await dialog().$("button=確認して実行する").click();
      await dialog().$("button=閉じる").waitForDisplayed();
      for (const { name } of files) {
        await access(join(originals, ...directory, name));
        await assert.rejects(access(join(originals, name)), { code: "ENOENT" });
      }
      await dialog().$("button=閉じる").click();
    }

    const collection = (name, parentId = null, filter = null) =>
      ipc("save_collection", {
        collection: { id: "", name, parent_id: parentId, filter },
      });
    const parent = await collection("制作フォルダ");
    const child = await collection("分類先", parent.id);
    await collection("条件付きの分類先", parent.id, {
      kind: "text",
      value: "unmatched",
    });
    await ipc("assign_collection", {
      id: parent.id,
      assetIds: [first.id, second.id],
      remove: false,
    });
    await browser.refresh();
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Studio Studies")
      .click();

    await drop(first, await card("Archive"), "disk-card-highlight.png");
    await confirmMove([first], ["Archive"], "single-move-confirmation.png");
    check(
      "同じ一覧の参照元カードへ 1 ファイルを落とし、確認後にディスク上で移動する",
    );

    await selectTogether(second, third);
    await drop(second, await card("Archive"));
    await confirmMove(
      [second, third],
      ["Archive"],
      "multiple-move-confirmation.png",
    );
    check("2 ファイルを複数選択して 1 回の操作で移動する");

    await ipc("save_ui_state", {
      key: "explorers",
      value: JSON.stringify({
        panes: [
          {
            id: "primary",
            location: { libraryView: "all", source: source.path },
          },
          {
            id: "secondary",
            location: { libraryView: "all", source: otherPath },
          },
        ],
        split: { direction: "row", share: 50 },
        activePaneId: "primary",
      }),
    });
    await browser.refresh();
    await drop(
      fourth,
      await card("Inbox", "secondary"),
      "split-card-highlight.png",
    );
    await confirmMove([fourth], ["Other", "Inbox"]);
    await assert.rejects(access(join(originals, "Other", fourth.name)), {
      code: "ENOENT",
    });
    check("分割先の一覧全体よりカードを優先し、Inbox に移動する");

    const restore = await ipc("plan_operation", {
      request: {
        kind: "move_selection",
        selection: { kind: "ids", ids: assets.map((asset) => asset.id) },
        directory: originals,
      },
    });
    assert.equal(
      (await ipc("execute_operation", { id: restore.id })).state,
      "completed",
    );

    await browser.$(".sidebar").$("button*=制作フォルダ").click();
    await card("分類先").waitForDisplayed();
    assert.equal(await card("条件付きの分類先").isExisting(), false);
    await drop(first, await card("分類先"), "collection-card-highlight.png");
    await wait(
      async () =>
        (await ipc("asset_collections", { assetId: first.id })).some(
          (entry) => entry.id === child.id,
        ),
      "子コレクションにファイルが追加される",
    );
    await access(join(originals, first.name));
    assert.equal(await dialog().isExisting(), false);
    await card("分類先").doubleClick();
    await tile(first).waitForDisplayed();
    await save("collection-child-added.png");
    check("子コレクションへ追加し、スマートフォルダはドロップ先に出ない");
  },
);
