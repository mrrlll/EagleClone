import { operationDialog } from "./support/ui.mjs";
import assert from "node:assert/strict";
import { access, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

await withApp(
  "external-file-drop",
  {
    build: async (root) => {
      await mkdir(join(root, "Archive"));
      await mkdir(join(root, "Other"));
      return studies(root, 1);
    },
  },
  async ({ browser, ipc, originals, run, check }) => {
    await browser.setWindowSize(1440, 900);
    const [source] = await ipc("sources");
    const [original] = (await ipc("search_assets", { request: {} })).items;
    const external = join(run, "Outside");
    await mkdir(join(external, "Incoming Folder"), { recursive: true });
    const file = async (name) => {
      const path = join(external, name);
      await writeFile(path, name);
      return path;
    };
    await file(join("Incoming Folder", "Contents.txt"));
    const direct = await file("Incoming.txt");
    const throughEditor = await file("ThroughEditor.txt");
    const inbox = await file("Inbox.txt");
    const assigned = await file("Collection.txt");
    const collection = await ipc("save_collection", {
      collection: {
        id: "",
        name: "外部ドロップ先",
        parent_id: null,
        filter: null,
      },
    });
    await browser.refresh();

    const sourceRow = () =>
      browser.$('[aria-label="参照フォルダ"]').$("button*=Studio Studies");
    const pane = (id) => browser.$(`[data-explorer-pane="${id}"]`);
    const canvas = (id = "primary") => pane(id).$(".canvas");
    const card = () => pane("primary").$('[aria-label="Archiveを開く"]');
    const dialog = () => operationDialog(browser);
    const save = (name) => browser.saveScreenshot(join(run, name));

    async function emit(type, element, paths) {
      const position = element
        ? await browser.execute((target) => {
            const box = target.getBoundingClientRect();
            return {
              x: Math.round((box.x + box.width / 2) * devicePixelRatio),
              y: Math.round((box.y + box.height / 2) * devicePixelRatio),
            };
          }, element)
        : undefined;
      // Deliver the same events and physical coordinates as Tauri's OS
      // drag listener. WebDriver cannot originate a drag in Explorer.
      await ipc("plugin:event|emit", {
        event: `tauri://drag-${type}`,
        payload: { position, paths },
      });
    }

    async function expectMove(before, after, screenshot) {
      await dialog().waitForDisplayed();
      assert.match(await dialog().getText(), /元ファイルの移動/);
      await access(before);
      await assert.rejects(access(after), { code: "ENOENT" });
      if (screenshot) await save(screenshot);
      await dialog().$("button=確認して実行する").click();
      await dialog().$("button=閉じる").waitForDisplayed();
      await access(after);
      await assert.rejects(access(before), { code: "ENOENT" });
      await dialog().$("button=閉じる").click();
      await dialog().waitForExist({ reverse: true });
    }

    await sourceRow().click();
    await card().waitForDisplayed();
    await emit("enter", await canvas(), [direct]);
    await pane("primary").$(".folder-view[data-external-drop-target]").waitForExist();
    await save("source-hover.png");
    await emit("drop", await canvas(), [direct]);
    await expectMove(direct, join(originals, "Incoming.txt"), "source-confirm.png");
    assert.equal(
      await pane("primary").$(".folder-view[data-external-drop-target]").isExisting(),
      false,
    );
    check("参照元の一覧にドロップすると確認を経て実ファイルを移動する");

    await browser.execute((area) => area.focus(), await canvas());
    await browser.keys(["Control", "Shift", "n"]);
    const editingCard = pane("primary").$(".subfolder-card--editing");
    await editingCard.waitForDisplayed();
    await emit("drop", await editingCard, [throughEditor]);
    await expectMove(
      throughEditor,
      join(originals, "新しいフォルダー", "ThroughEditor.txt"),
    );
    check("名前の編集中も外部ドロップはカードのフォルダを移動先にする");

    const folder = join(external, "Incoming Folder");
    await emit("enter", await canvas(), [folder]);
    await emit("over", await card());
    await pane("primary").$(".subfolder-card[data-external-drop-target]").waitForExist();
    await save("subfolder-hover.png");
    await emit("leave");
    await browser.$("[data-external-drop-target]").waitForExist({ reverse: true });
    await emit("drop", await card(), [folder]);
    const movedFolder = join(originals, "Archive", "Incoming Folder");
    await expectMove(folder, movedFolder, "subfolder-confirm.png");
    await access(join(movedFolder, "Contents.txt"));
    check("カードをハイライトし、確認後に外部フォルダを中身ごと移動する");

    const [other] = (await ipc("list_folders", { path: source.path })).filter(
      (entry) => entry.name === "Other",
    );
    await ipc("save_ui_state", {
      key: "explorers",
      value: JSON.stringify({
        panes: [
          { id: "primary", location: { libraryView: "all", source: source.path } },
          { id: "secondary", location: { libraryView: "all", source: other.path } },
        ],
        split: { direction: "row", share: 50 },
        activePaneId: "primary",
      }),
    });
    await browser.refresh();
    await canvas("secondary").waitForDisplayed();
    const oldPath = join(originals, original.name);
    await emit("drop", await canvas("secondary"), [oldPath]);
    await expectMove(oldPath, join(originals, "Other", original.name));
    assert.match(
      (await ipc("get_asset", { id: original.id })).path,
      /\\Other\\01 Studio 1\.svg$/,
    );
    const restore = await ipc("plan_operation", {
      request: { kind: "move", asset_ids: [original.id], directory: originals },
    });
    assert.equal((await ipc("execute_operation", { id: restore.id })).state, "completed");
    check("分割時はドロップ位置の一覧に移動し、登録済みファイルの ID を保持する");

    await pane("secondary").$('button[title="一覧を閉じる"]').click();
    await browser.$(".sidebar").$("button*=すべて").click();
    await emit("drop", await canvas(), [inbox]);
    const assetByPath = async (path) =>
      (await ipc("search_assets", { request: {} })).items.find((asset) =>
        asset.path.endsWith(path),
      );
    await browser.waitUntil(() => assetByPath(inbox));
    await access(inbox);
    assert.equal(await dialog().isExisting(), false);
    check("すべてへのドロップでは移動せず従来どおり登録する");

    await browser.$(".sidebar").$("button*=外部ドロップ先").click();
    await emit("drop", await canvas(), [assigned]);
    await browser.waitUntil(async () => {
      const asset = await assetByPath(assigned);
      return asset && (await ipc("asset_collections", { assetId: asset.id }))
        .some((entry) => entry.id === collection.id);
    });
    await access(assigned);
    const asset = await assetByPath(assigned);
    await canvas().$('[data-asset-id="' + asset.id + '"]').waitForDisplayed();
    await save("collection-import.png");
    check("通常コレクションへのドロップでは登録と所属の追加を行う");
  },
);
