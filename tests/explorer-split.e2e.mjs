import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { outlinedPdf, withApp } from "./support/app.mjs";

const left = "撮影素材";
const right = "参考資料";
const other = "納品";
const smart = "関連資料";
const collection = "確認用";
const leftImage = "Left selection.svg";
const rightImage = "Right selection.svg";
const leftPdf = "Left reader.pdf";
const rightPdf = "Right reader.pdf";
const svg = (fill) =>
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="180"><rect width="160" height="180" fill="' +
      fill +
      '"/></svg>',
  );

await withApp(
  "explorer-split",
  {
    port: 4581,
    build: (root) =>
      new Map([
        [join(root, left, leftImage), svg("#c58b71")],
        [join(root, right, rightImage), svg("#587c8d")],
        [join(root, other, "Delivery.svg"), svg("#85a173")],
        [join(root, left, leftPdf), outlinedPdf()],
        [join(root, right, rightPdf), outlinedPdf(true)],
      ]),
  },
  async (app) => {
    let { browser } = app;
    await browser.setWindowSize(1440, 900);
    const smartFolder = await app.ipc("save_collection", {
      collection: {
        id: "",
        name: smart,
        parent_id: null,
        filter: { kind: "text", value: "Right" },
      },
    });
    const normalFolder = await app.ipc("save_collection", {
      collection: { id: "", name: collection, parent_id: null, filter: null },
    });
    await app.ipc("save_ui_state", { key: "explorers", value: "null" });
    await app.ipc("save_ui_state", {
      key: "location",
      value: JSON.stringify({ libraryView: "all", collection: normalFolder }),
    });
    await browser.refresh();
    const assets = (
      await app.ipc("query_assets", { text: "", source: null, offset: 0 })
    ).items;
    const assetId = (name) => assets.find((asset) => asset.name === name).id;
    const tree = () => browser.$('[aria-label="参照フォルダ"]');
    const row = (name) => tree().$("button*=" + name);
    const smartRow = () => browser.$(".smart-folders").$("button*=" + smart);
    const collectionRow = () =>
      browser.$(".sidebar").$("button*=" + collection);
    const pane = (id) => browser.$('[data-explorer-pane="' + id + '"]');
    const header = (id) => pane(id).$(".explorer-pane-header span").getText();
    const tile = (id, name) =>
      pane(id).$('[data-asset-id="' + assetId(name) + '"]');
    const toolbarTitle = () => browser.$(".location-title strong").getText();
    const back = () => browser.$('[aria-label="前の場所に戻る"]');
    const divider = () => browser.$(".explorer-split-resizer");
    const resizeBy = async (x, y) => {
      await browser
        .action("pointer")
        .move({ origin: await divider() })
        .down()
        .move({ origin: "pointer", x, y, duration: 250 })
        .up()
        .perform();
    };
    const viewMenu = () => browser.$('summary[aria-label="表示と並べ替え"]');
    const sort = () => browser.$('select[aria-label="並べ替え"]');
    const size = () => browser.$('input[aria-label="サムネイルサイズ"]');
    const dialog = () => browser.$(".operation-dialog");
    const waitUntil = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 10000, timeoutMsg });
    async function expectPane(id, name) {
      await pane(id).$(".explorer-pane-header").waitForDisplayed();
      await waitUntil(async () => (await header(id)) === name, name);
    }
    async function expectInspector(name) {
      const input = browser.$('.inspector input[aria-label="表示名"]');
      await input.waitForDisplayed();
      await waitUntil(async () => (await input.getValue()) === name, name);
    }
    async function closePane(id) {
      await pane(id).$(".explorer-pane-header button").click();
      await waitUntil(
        async () => (await browser.$$(".explorer-slot")).length === 1,
      );
    }
    async function bounds(id) {
      return browser.execute(
        (id) =>
          document
            .querySelector('[data-explorer-pane="' + id + '"]')
            .getBoundingClientRect()
            .toJSON(),
        id,
      );
    }
    async function dragTo(source, id, edge = "center", screenshot) {
      source = await source;
      await source.waitForDisplayed();
      await source.scrollIntoView({ block: "nearest" });
      const { left, top, width, height } = await bounds(id);
      const x = Math.round(
        left + width * (edge === "left" ? 0.08 : edge === "right" ? 0.92 : 0.5),
      );
      const y = Math.round(
        top + height * (edge === "top" ? 0.08 : edge === "bottom" ? 0.92 : 0.5),
      );
      const pointer = (actions) =>
        browser.performActions([
          {
            type: "pointer",
            id: "explorer-drag",
            parameters: { pointerType: "mouse" },
            actions,
          },
        ]);
      await pointer([
        { type: "pointerMove", origin: source, x: 0, y: 0 },
        { type: "pointerDown", button: 0 },
        { type: "pause", duration: 150 },
        { type: "pointerMove", origin: "pointer", x: 12, y: 0, duration: 150 },
        { type: "pointerMove", origin: "viewport", x, y, duration: 600 },
        {
          type: "pointerMove",
          origin: "viewport",
          x: x + 4,
          y: y + 2,
          duration: 120,
        },
        { type: "pause", duration: 350 },
      ]);
      try {
        if (screenshot) {
          await browser.saveScreenshot(join(app.run, screenshot));
          await pane(id)
            .$('[data-edge="' + edge + '"][data-drop-target]')
            .waitForExist();
        }
      } finally {
        await pointer([{ type: "pointerUp", button: 0 }]);
        await browser.releaseActions();
      }
    }
    const save = (file) => browser.saveScreenshot(join(app.run, file));
    const state = async () =>
      JSON.parse(await app.ipc("ui_state", { key: "explorers" }));
    const focus = async (id, name) => {
      const element = tile(id, name);
      await element.waitForDisplayed();
      await element.click();
      await waitUntil(
        async () => (await pane(id).getAttribute("data-active")) !== null,
      );
    };

    await waitUntil(async () => (await toolbarTitle()) === collection);
    await waitUntil(
      async () =>
        (await state())?.panes[0].location.collection.id === normalFolder.id,
    );
    app.check("以前の location を最初の一覧に引き継ぐ");
    await row("Studio Studies").waitForDisplayed();
    await row("Studio Studies").click();
    await row(left).click();
    await waitUntil(async () => (await toolbarTitle()) === left);
    await dragTo(row(right), "primary", "right", "right-drop-preview.png");
    await expectPane("primary", left);
    await expectPane("secondary", right);
    assert.ok(
      (await bounds("secondary")).left > (await bounds("primary")).right,
    );
    await save("split-right.png");
    app.check("参照元を右端にドロップすると、元の一覧を残して右側が開く");

    await dragTo(smartRow(), "secondary");
    await expectPane("secondary", smart);
    await dragTo(row(other), "secondary", "right", "replace-right-preview.png");
    await expectPane("secondary", other);
    assert.equal((await browser.$$(".explorer-slot")).length, 2);
    await back().click();
    await expectPane("secondary", smart);
    await expectPane("primary", left);
    app.check(
      "分割済みの一覧ではスマートフォルダや参照元で置き換え、履歴で戻れる",
    );

    await dragTo(row(other), "primary");
    await expectPane("primary", other);
    await back().click();
    await expectPane("primary", left);
    await dragTo(row(right), "secondary");
    await expectPane("secondary", right);
    await focus("secondary", rightImage);
    await browser.keys(["Alt", "ArrowLeft"]);
    await expectPane("secondary", smart);
    await expectPane("primary", left);
    app.check("戻るボタンと Alt+← はフォーカスのある一覧だけを移動する");

    await dragTo(tile("primary", leftImage), "secondary");
    assert.equal(await dialog().isExisting(), false);
    assert.equal((await app.ipc("pending_operations")).length, 0);
    await access(join(app.originals, left, leftImage));
    await dragTo(row(right), "secondary");
    await expectPane("secondary", right);

    await focus("primary", leftImage);
    await viewMenu().click();
    await browser.$('button[aria-label="リスト"]').click();
    await sort().selectByAttribute("value", "size");
    await viewMenu().click();
    await browser.$('[aria-label="サムネイルを大きく"]').click();
    await pane("primary").$(".list-canvas").waitForDisplayed();
    assert.equal(await pane("secondary").$(".list-canvas").isExisting(), false);
    await focus("secondary", rightImage);
    await expectInspector(rightImage);
    assert.equal(
      await tile("primary", leftImage).getAttribute("aria-selected"),
      "false",
    );
    assert.equal(await size().getValue(), "170");
    await viewMenu().click();
    assert.equal(await sort().getValue(), "name");
    await viewMenu().click();
    await focus("primary", leftImage);
    await expectInspector(leftImage);
    assert.equal(
      await tile("secondary", rightImage).getAttribute("aria-selected"),
      "true",
    );
    await focus("secondary", rightImage);
    await expectInspector(rightImage);
    assert.equal(
      await tile("primary", leftImage).getAttribute("aria-selected"),
      "true",
    );
    await save("independent-selection.png");
    app.check(
      "表示形式・並べ替え・サイズ・選択が独立し、インスペクタは最後に触れた一覧を表示する",
    );

    await dragTo(tile("primary", leftImage), "primary");
    assert.equal(await dialog().isExisting(), false);
    await dragTo(tile("primary", leftImage), "secondary");
    await dialog().waitForDisplayed();
    assert.match(await dialog().getText(), /元ファイルの移動/);
    await save("move-review.png");
    await dialog().$("button=確認して実行する").click();
    await dialog().$("button=閉じる").waitForDisplayed();
    await dialog().$("button=閉じる").click();
    await tile("secondary", leftImage).waitForDisplayed();
    await access(join(app.originals, right, leftImage));
    await assert.rejects(access(join(app.originals, left, leftImage)), {
      code: "ENOENT",
    });
    const plan = await app.ipc("plan_operation", {
      request: {
        kind: "move_selection",
        selection: { kind: "ids", ids: [assetId(leftImage)] },
        directory: join(app.originals, left),
      },
    });
    await app.ipc("execute_operation", { id: plan.id });
    await access(join(app.originals, left, leftImage));
    app.check(
      "別の参照元へは確認後に移動し、同じ一覧とスマートフォルダへのドロップは移動しない",
    );

    await dragTo(collectionRow(), "secondary");
    await expectPane("secondary", collection);
    const beforeWidth = (await bounds("primary")).width;
    await resizeBy(70, 0);
    await waitUntil(
      async () => (await bounds("primary")).width > beforeWidth + 40,
    );
    await waitUntil(async () => (await state()).split.share > 50);
    const resizedWidth = (await bounds("primary")).width;
    await browser.refresh();
    await expectPane("secondary", collection);
    assert.equal((await state()).split.direction, "row");
    assert.ok(Math.abs((await bounds("primary")).width - resizedWidth) < 3);
    await dragTo(tile("primary", leftImage), "secondary");
    await tile("secondary", leftImage).waitForDisplayed();
    assert.equal(
      (await state()).panes[1].location.collection.id,
      normalFolder.id,
    );
    await access(join(app.originals, left, leftImage));
    app.check("通常フォルダへは原本を移動せずに追加する");

    await closePane("secondary");
    assert.equal(await toolbarTitle(), left);
    assert.equal(await divider().isExisting(), false);
    await dragTo(row(right), "primary", "top", "top-drop-preview.png");
    await expectPane("secondary", right);
    assert.ok(
      (await bounds("secondary")).bottom < (await bounds("primary")).top,
    );
    await closePane("secondary");
    await dragTo(smartRow(), "primary", "top");
    await expectPane("secondary", smart);
    assert.ok(
      (await bounds("secondary")).bottom < (await bounds("primary")).top,
    );
    app.check("参照元とスマートフォルダは上端に開け、× で残った一覧に戻れる");

    const before = (await bounds("secondary")).height;
    await resizeBy(0, 70);
    await waitUntil(
      async () => (await bounds("secondary")).height > before + 40,
    );
    await waitUntil(async () => (await state()).split.share > 50);
    const savedShare = (await state()).split.share;
    const resized = (await bounds("secondary")).height;
    browser = await app.restart();
    await expectPane("secondary", smart);
    await expectPane("primary", left);
    assert.equal(
      (await state()).panes[0].location.collection.id,
      smartFolder.id,
    );
    assert.equal((await state()).split.direction, "column");
    assert.equal((await state()).split.share, savedShare);
    assert.ok(Math.abs((await bounds("secondary")).height - resized) < 3);
    assert.equal(await pane("primary").$(".list-canvas").isDisplayed(), true);
    await save("split-top-restored.png");
    app.check("再起動しても分割の向き・順序・境界・場所・表示設定を復元する");

    const readerName = () =>
      browser.$(".inline-reader-header .pdf-location-title").getText();
    await tile("primary", leftPdf).doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();
    assert.equal(await pane("primary").isDisplayed(), false);
    assert.equal(await pane("secondary").isDisplayed(), false);
    await browser.$('[aria-label="4ペインに切り替える"]').click();
    await pane("primary").waitForDisplayed();
    await waitUntil(async () => (await readerName()) === leftPdf);
    await tile("secondary", rightPdf).doubleClick();
    await waitUntil(async () => (await readerName()) === rightPdf);
    await browser
      .$(".pdf-reader .textLayer span")
      .waitForExist({ timeout: 15000 });
    assert.equal((await browser.$$(".inline-reader-pane")).length, 1);
    await save("split-with-viewer.png");
    await closePane("primary");
    assert.equal(await toolbarTitle(), smart);
    assert.equal(await readerName(), rightPdf);
    assert.equal(await divider().isExisting(), false);
    app.check(
      "どちらの一覧からも同じビューアーに開き、片方を閉じてもビューアーが残る",
    );
    await dragTo(row(right), "secondary");
    await waitUntil(async () => (await toolbarTitle()) === right);
    assert.equal((await browser.$$(".explorer-slot")).length, 1);
    assert.equal(await readerName(), rightPdf);
    app.check("一覧が一つのときに中央に落とすと、分割せずに移動する");
  },
);
