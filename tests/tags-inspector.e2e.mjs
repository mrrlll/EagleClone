// Inspector edits in the real app: rating, tags through the tag picker and a
// note, repeated and multiple selection, and what survives a restart.
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { studies, withApp } from "./support/app.mjs";

const editors = ".inspector .metadata-editor, .inspector .multi-inspector";

await withApp(
  "tags-inspector",
  { port: 4511, build: (folder) => studies(folder, 12) },
  async (app) => {
    const browser = app.browser;
    const { ipc, run } = app;
    await app.waitTiles(8);
    await browser.$('[aria-label="表示と並べ替え"]').click();
    await browser.$('[aria-label="タイル"]').click();
    await browser.$('[aria-label="表示と並べ替え"]').click();
    await browser.$(".tile").click();
    const selectedId = await browser
      .$(".tile.selected")
      .getAttribute("data-asset-id");
    await browser
      .$('.metadata-editor input[aria-label="表示名"]')
      .waitForDisplayed();
    assert.equal(
      await browser.execute(() => {
        const editor = document.querySelector(".metadata-editor");
        const sections = [
          ".inspector-preview",
          ".inspector-name",
          ".rating-field",
          ".tag-field",
          ".asset-memberships",
          ".inspector-note",
          ".inspector-info",
          ".inspector-path",
        ].map((selector) => editor.querySelector(selector));
        return sections.every(
          (element, index) =>
            element &&
            (index === 0 ||
              sections[index - 1]?.compareDocumentPosition(element) &
                Node.DOCUMENT_POSITION_FOLLOWING),
        );
      }),
      true,
    );
    app.check("inspector sections follow the editing order");
    await browser.$('[aria-label="評価 4"]').click();
    // Tags go through the picker: type, Enter creates; it stays open for more.
    await browser.$('.inspector [aria-label="タグを追加"]').click();
    const picker = () => browser.$(".tag-picker");
    await picker().waitForDisplayed();
    await browser.$('[aria-label="タグを検索"]').setValue("色彩");
    await picker().$(".tag-picker-create*=色彩").waitForDisplayed();
    await browser.keys("Enter");
    await browser.$('[aria-label="タグを検索"]').setValue("スタディ");
    await browser.keys("Enter");
    await browser.$(".inspector").$(".tag-chip*=スタディ").waitForDisplayed();
    await browser.saveScreenshot(join(run, "tag-picker.png"));
    await browser.keys("Escape");
    await picker().waitForExist({ reverse: true });
    await browser.$(".inspector textarea").setValue("配色と形の検討");
    // The inspector saves on its own shortly after the last edit.
    await browser.waitUntil(async () => {
      const saved = await ipc("get_asset", { id: selectedId });
      return (
        saved.rating === 4 &&
        saved.tags === "色彩,スタディ" &&
        saved.note === "配色と形の検討"
      );
    });
    app.check("rating, Japanese tags and note");

    // On another file: recent tags are one click away, kana-insensitive
    // search finds existing tags, and a checked tag clicks off again.
    const other = (await browser.$$(".tile"))[1];
    await other.click();
    const otherId = await other.getAttribute("data-asset-id");
    await browser.$('.inspector [aria-label="タグを追加"]').click();
    await picker().waitForDisplayed();
    assert.match(await picker().getText(), /最近\s*\(2\)/);
    await picker().$("button*=色彩").click();
    await browser.$('[aria-label="タグを検索"]').setValue("すたでぃ");
    await picker().$(".tag-picker-item*=スタディ").waitForDisplayed();
    assert.equal(
      await picker().$(".tag-picker-create").isExisting(),
      false,
      "no create for an existing tag",
    );
    await browser.keys("Enter");
    await browser.waitUntil(
      async () =>
        (await ipc("get_asset", { id: otherId })).tags === "色彩,スタディ",
      { timeoutMsg: "recent click and kana search added the tags" },
    );
    const checked = await picker()
      .$$(".tag-picker-item")
      .find(
        async (item) =>
          (await item.getAttribute("aria-selected")) === "true" &&
          (await item.getText()) === "色彩",
      );
    await checked.click();
    await browser.waitUntil(
      async () => (await ipc("get_asset", { id: otherId })).tags === "スタディ",
      { timeoutMsg: "clicking a checked tag removes it" },
    );
    await browser.$(".library-header").click();
    await picker().waitForExist({ reverse: true });
    app.check(
      "tag picker: recent tags, kana-insensitive search, toggle off, outside click closes",
    );

    // One editor however often the selection changes; a multi-selection gets
    // three thumbnails and its bulk edits reach only the selected files.
    for (let i = 0; i < 8; i++) {
      await (await browser.$$(".tile"))[i].click();
      await browser.waitUntil(
        async () => (await browser.$$(editors)).length === 1,
      );
      assert.equal((await browser.$$(".inspector-content")).length, 1);
    }
    const tiles = await browser.$$(".tile");
    await tiles[1].click();
    await browser.performActions([
      {
        type: "key",
        id: "multi",
        actions: [{ type: "keyDown", value: "" }],
      },
    ]);
    await tiles[2].click();
    await tiles[3].click();
    await browser.releaseActions();
    await browser.$(".multi-inspector").waitForDisplayed();
    await browser.waitUntil(
      async () =>
        (await browser.$$(".selection-contact-sheet img")).length === 3,
    );
    const selectedIds = await browser
      .$$(".tile.selected")
      .map((e) => e.getAttribute("data-asset-id"));
    assert.equal(selectedIds.length, 3);
    const partial = browser.$('[aria-label="スタディを全部に付ける"]');
    await partial.waitForDisplayed();
    await partial.click();
    const matchesAll = async (expected) => {
      const assets = await Promise.all(
        selectedIds.map((id) => ipc("get_asset", { id })),
      );
      return assets.every(
        (asset) => asset.tags.split(",").includes("スタディ") === expected,
      );
    };
    await browser.waitUntil(() => matchesAll(true));
    await browser.$('.multi-inspector [aria-label="スタディを外す"]').click();
    await browser.waitUntil(() => matchesAll(false));
    await browser
      .$(".toast*=3 件のタグを更新しました")
      .$("button=元に戻す")
      .click();
    await browser.waitUntil(() => matchesAll(true));
    await browser.$('.multi-inspector [aria-label="スタディを外す"]').click();
    await browser.waitUntil(() => matchesAll(false));
    await browser.$(".selection-compare summary").click();
    await browser.$(".selection-compare table").waitForDisplayed();
    assert.match(await browser.$(".selection-formats").getText(), /SVG 3/);
    app.check("partial tag can be added to all, removed from all and restored");
    await browser.$('[aria-label="選択ファイルの評価 3"]').click();
    await browser.waitUntil(
      async () => (await ipc("get_asset", { id: selectedIds[0] })).rating === 3,
    );
    await browser.$('.multi-inspector [aria-label="タグを追加"]').click();
    await browser.$('[aria-label="タグを検索"]').setValue("一括検証");
    await browser.keys("Enter");
    await browser.waitUntil(async () =>
      (await ipc("get_asset", { id: selectedIds[0] })).tags.includes(
        "一括検証",
      ),
    );
    await browser.keys("Escape");
    for (const id of selectedIds) {
      const item = await ipc("get_asset", { id });
      assert.equal(item.rating, 3);
      assert.ok(item.tags.includes("一括検証"));
    }
    assert.equal((await ipc("get_asset", { id: selectedId })).rating, 4);
    await tiles[0].click();
    await browser.waitUntil(
      async () => (await browser.$$(".multi-inspector")).length === 0,
    );
    assert.equal((await browser.$$(editors)).length, 1);
    app.check(
      "single inspector after repeated selection; three thumbnails and bulk rating/tags only for selected files",
    );

    // The view and the edits survive a restart; one Japanese character finds
    // the note.
    const restarted = await app.restart();
    assert.equal(
      await restarted.$('[aria-label="タイル"]').getAttribute("aria-pressed"),
      "true",
    );
    const persisted = await ipc("get_asset", { id: selectedId });
    assert.equal(persisted.rating, 4);
    assert.equal(persisted.note, "配色と形の検討");
    await app.search("形");
    await restarted.waitUntil(
      async () => (await restarted.$$(".tile")).length === 1,
    );
    app.check(
      "restart preferences and metadata, Japanese one-character search",
    );

    const path = persisted.path;
    const original = await readFile(path);
    await unlink(path);
    try {
      await ipc("rescan");
      await restarted.waitUntil(
        async () => (await ipc("get_asset", { id: selectedId })).missing,
        {
          timeout: 20000,
          timeoutMsg: "rescan detects the removed test file",
        },
      );
      const missingTile = restarted.$(
        '.tile[data-missing][data-asset-id="' + selectedId + '"]',
      );
      await missingTile.waitForDisplayed();
      await missingTile.click();
      const banner = restarted.$(".inspector-missing");
      await banner.waitForDisplayed();
      assert.match(await banner.getText(), /元ファイルが見つかりません/);
      assert.ok(await banner.$("button*=リンク先を再指定").isDisplayed());
      assert.ok(await banner.$("button*=ライブラリから外す").isDisplayed());
      assert.equal(
        await restarted.$(".original-actions").getProperty("open"),
        true,
      );
      app.check(
        "missing file shows the path and recovery actions above the editor",
      );
    } finally {
      await writeFile(path, original);
    }
  },
);
