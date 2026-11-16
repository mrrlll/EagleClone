// Explorer-like renaming in the real app: picking a subfolder card with a
// click (highlighted), F2 / 「名前を変更…」 for files and real folders, the
// library following the new names with IDs and tags kept, and the refusals
// (another extension, a name already taken). Everything is renamed back at
// the end, so the generated originals are checked unchanged as usual.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

await withApp(
  "rename",
  {
    port: 4551,
    build: (folder) =>
      new Map([
        ...studies(folder, 2),
        ...studies(join(folder, "Sub A"), 3),
        ...studies(join(folder, "Sub B", "Deep"), 2),
      ]),
  },
  async (app) => {
    const { browser, ipc, run, originals } = app;
    await app.waitTiles(7);
    const all = async () =>
      (await ipc("query_assets", { text: "", offset: 0 })).items;
    const before = await all();
    const inSubA = before.filter((a) => a.path.includes("\\Sub A\\"));
    assert.equal(inSubA.length, 3);
    // A tag that has to survive the folder rename.
    await ipc("update_metadata", {
      id: inSubA[0].id,
      name: inSubA[0].name,
      tags: "残る",
      note: "",
      rating: 0,
    });
    const dialog = () => browser.$(".context-name-dialog");
    const nameField = () => dialog().$('input[aria-label="名前"]');
    /** Replaces the whole field (setValue does not empty React's input). */
    const typeName = async (text) => {
      await nameField().click();
      await browser.keys(["Control", "a"]);
      await browser.keys("Backspace");
      await nameField().addValue(text);
    };
    const tree = () => browser.$('[aria-label="参照フォルダ"]');
    const card = (name) =>
      browser.$(`.subfolder-card[aria-label="${name}を開く"]`);

    // Open the registered folder: its subfolders are shown as cards.
    await tree().$("button*=Studio Studies").click();
    await card("Sub A").waitForDisplayed();
    await card("Sub A").click();
    assert.equal(await card("Sub A").getAttribute("aria-pressed"), "true");
    assert.ok((await card("Sub A").getAttribute("class")).includes("selected"));
    assert.equal(await card("Sub B").getAttribute("aria-pressed"), "false");
    await browser.saveScreenshot(join(run, "rename-picked-card.png"));
    // Picking a file drops the card's pick; picking the card drops the file.
    await browser.$(".tile").click();
    await browser.waitUntil(
      async () =>
        (await card("Sub A").getAttribute("aria-pressed")) === "false",
    );
    await card("Sub A").click();
    await browser.waitUntil(
      async () => (await browser.$$(".tile.selected")).length === 0,
    );
    app.check(
      "a click picks a subfolder card (highlighted); picking a file or card drops the other",
    );

    // F2 on the picked card renames the folder on disk.
    await browser.keys("F2");
    await dialog().waitForDisplayed();
    assert.equal(await nameField().getValue(), "Sub A");
    await typeName("Renamed A");
    await browser.saveScreenshot(join(run, "rename-folder-dialog.png"));
    await browser.keys("Enter");
    await dialog().waitForExist({ reverse: true });
    await card("Renamed A").waitForDisplayed();
    assert.ok(existsSync(join(originals, "Renamed A")));
    assert.ok(!existsSync(join(originals, "Sub A")));
    await browser.waitUntil(async () =>
      (await all())
        .filter((a) => inSubA.some((b) => b.id === a.id))
        .every((a) => a.path.includes("\\Renamed A\\") && !a.missing),
    );
    assert.equal((await ipc("get_asset", { id: inSubA[0].id })).tags, "残る");
    assert.equal((await all()).length, before.length, "no file added or lost");
    app.check(
      "F2 on the card renames the folder; files keep their IDs and tags",
    );

    // A name already taken is refused and nothing changes.
    await card("Sub B").click();
    await browser.keys("F2");
    await dialog().waitForDisplayed();
    await typeName("Renamed A");
    await browser.keys("Enter");
    await dialog().$("[role=alert]").waitForDisplayed();
    assert.match(await dialog().$("[role=alert]").getText(), /同じ名前/);
    await dialog().$("button=キャンセル").click();
    await dialog().waitForExist({ reverse: true });
    assert.ok(existsSync(join(originals, "Sub B")));
    app.check("renaming onto an existing folder is refused");

    // A file: F2 offers the name with only the part before the extension
    // selected, and the shown name follows the new file name.
    const first = before.find((a) =>
      a.path.endsWith(String.raw`\Studio Studies\01 Studio 1.svg`),
    );
    await browser.$(`[data-asset-id="${first.id}"]`).click();
    await browser.keys("F2");
    await dialog().waitForDisplayed();
    assert.equal(await nameField().getValue(), "01 Studio 1.svg");
    assert.deepEqual(
      await browser.execute(() => {
        const field = document.querySelector(
          '.context-name-dialog input[aria-label="名前"]',
        );
        return [field.selectionStart, field.selectionEnd];
      }),
      [0, "01 Studio 1".length],
    );
    // Typing replaces the selected part only.
    await browser.keys(["C", "o", "v", "e", "r"]);
    assert.equal(await nameField().getValue(), "Cover.svg");
    await browser.keys("Enter");
    await dialog().waitForExist({ reverse: true });
    await browser.waitUntil(
      async () =>
        (await ipc("get_asset", { id: first.id })).name === "Cover.svg",
    );
    assert.ok(
      (await ipc("get_asset", { id: first.id })).path.endsWith(
        String.raw`\Studio Studies\Cover.svg`,
      ),
    );
    assert.ok(existsSync(join(originals, "Cover.svg")));
    await browser.waitUntil(
      async () =>
        (await browser
          .$(`[data-asset-id="${first.id}"] .filename`)
          .getText()) === "Cover.svg",
      { timeoutMsg: "the tile shows the new name" },
    );
    // Another extension is refused.
    await browser.keys("F2");
    await dialog().waitForDisplayed();
    await typeName("Cover.png");
    await browser.keys("Enter");
    await dialog().$("[role=alert]").waitForDisplayed();
    assert.match(await dialog().$("[role=alert]").getText(), /拡張子/);
    await browser.keys("Escape");
    await dialog().waitForExist({ reverse: true });
    assert.deepEqual(
      await ipc("pending_operations"),
      [],
      "no unfinished operation left",
    );
    app.check(
      "F2 on a file: stem selected, renamed on disk, shown name follows; extension change refused",
    );

    // The open folder renamed from the sidebar menu: the view follows it.
    await tree().$("button*=Renamed A").click();
    await app.waitTiles(3);
    await tree().$("button*=Renamed A").click({ button: "right" });
    await browser.$(".catalog-context-menu").$("button*=名前を変更").click();
    await dialog().waitForDisplayed();
    await typeName("Final A");
    const started = Date.now();
    await browser.keys("Enter");
    await dialog().waitForExist({ reverse: true });
    assert.ok(Date.now() - started < 3000, "the dialog closes promptly");
    await tree().$("button*=Final A").waitForDisplayed();
    await browser.waitUntil(async () =>
      (await tree().$("button*=Final A").getAttribute("class")).includes(
        "active",
      ),
    );
    await browser.waitUntil(
      async () => (await browser.$$(".tile img")).length === 3,
    );
    assert.equal(await browser.$$("[role=alert]").length, 0);
    await browser.saveScreenshot(join(run, "rename-open-folder.png"));
    app.check(
      "renaming the open folder from the sidebar menu keeps showing it",
    );

    // Back to the original names (also through the commands).
    await ipc("rename_folder", {
      path: join(originals, "Final A"),
      name: "Sub A",
    });
    const plan = await ipc("plan_operation", {
      request: {
        kind: "rename",
        asset_id: first.id,
        filename: "01 Studio 1.svg",
      },
    });
    assert.equal(
      (await ipc("execute_operation", { id: plan.id })).state,
      "completed",
    );
    assert.equal(
      (await ipc("get_asset", { id: first.id })).name,
      "01 Studio 1.svg",
    );
    await browser.waitUntil(async () =>
      (await all()).every((a) =>
        before.some((b) => b.id === a.id && b.path === a.path),
      ),
    );
    app.check("renamed back: every file at its first path with its first ID");
  },
);
