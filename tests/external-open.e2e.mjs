import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { root, withApp } from "./support/app.mjs";

const run = promisify(execFile);
const exe = join(root, "target/debug/eagleclone.exe");
const request = (kind) => ({
  filter: { kind },
  sort: "used",
  descending: true,
  offset: 0,
  seed: 0,
});
const name = "外部 ファイル.TXT";
const bytes = Buffer.from(
  "Outside the library\nSearch and copy this sentence.\n",
);

await withApp(
  "external-open",
  {
    register: false,
    ready: null,
    build: (folder) => new Map([[join(folder, name), bytes]]),
  },
  async (app) => {
    await app.browser.$("h1").waitForDisplayed();
    const origin = join(app.originals, name);
    const launch = () =>
      run(exe, [origin], {
        cwd: app.originals,
        env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: app.data },
        windowsHide: true,
      });
    const find = (kind) => app.ipc("search_assets", { request: request(kind) });
    const viewer = () => app.browser.$(".external-viewer-dialog");
    async function waitItems(test) {
      await app.browser.waitUntil(async () => test((await find("used")).items));
    }

    await launch();
    await viewer().waitForDisplayed();
    await app.browser.waitUntil(
      async () =>
        (await viewer().$(".cm-content").getAttribute("contenteditable")) ===
        "false",
    );
    assert.match(await viewer().getText(), /未登録/);
    const recent = (await find("used")).items;
    assert.equal(recent.length, 1);
    assert.match(recent[0].id, /^recent-/);
    assert.equal(recent[0].name, name);
    assert.equal((await find("inbox")).total, 0);
    await app.browser.saveScreenshot(join(app.run, "unregistered.png"));
    app.check("日本語と空白を含むパスの多重起動転送、閲覧専用、独立した履歴");

    await viewer().$("button=インポート").click();
    await waitItems(
      (items) => items.length === 1 && !items[0].id.startsWith("recent-"),
    );
    const copy = (await find("used")).items[0];
    assert.notEqual(copy.path, origin);
    assert.deepEqual(await readFile(copy.path), bytes);
    assert.equal((await find("inbox")).items[0].id, copy.id);
    await app.browser.waitUntil(
      async () =>
        (await viewer().$(".cm-content").getAttribute("contenteditable")) ===
        "true",
    );
    await app.browser.saveScreenshot(join(app.run, "imported.png"));
    await viewer().$("button=閉じる").click();
    await viewer().waitForExist({ reverse: true });
    await launch();
    await viewer().waitForDisplayed();
    assert.equal((await find("used")).items[0].id, copy.id);
    await viewer().$("button=閉じる").click();
    await viewer().waitForExist({ reverse: true });
    app.check("コピーの登録、インポート一覧と履歴の切替、同一原本の再オープン");

    try {
      await writeFile(origin, Buffer.from("Revised original.\n"));
      await launch();
      await waitItems(
        (items) => items.length === 2 && items[0].id.startsWith("recent-"),
      );
      assert.equal((await find("used")).items[1].id, copy.id);
      await viewer().waitForDisplayed();
      await viewer().$("button=閉じる").click();
    } finally {
      await writeFile(origin, bytes);
    }
    const external = (await find("used")).items.find(({ id }) =>
      id.startsWith("recent-"),
    );
    await app.ipc("forget_external", { id: external.id });
    assert.equal((await find("used")).total, 1);
    app.check("差し替えた内容では原本を表示、未登録の履歴を削除");

    const settings = await app.ipc("get_settings");
    settings.general.externalSeparateWindow = true;
    await app.ipc("save_settings", { settings });
    const main = await app.browser.getWindowHandle();
    await launch();
    await app.browser.waitUntil(
      async () => (await app.browser.getWindowHandles()).length === 2,
    );
    const separate = (await app.browser.getWindowHandles()).find(
      (handle) => handle !== main,
    );
    await app.browser.switchToWindow(separate);
    await app.browser.$(".viewer-window .cm-content").waitForDisplayed();
    await app.browser.saveScreenshot(join(app.run, "separate-window.png"));
    await launch();
    assert.equal((await app.browser.getWindowHandles()).length, 2);
    await app.browser.switchToWindow(main);
    app.check("別ウインドウの表示と再利用");

    await app.close();
    await app.open([origin]);
    await app.browser.waitUntil(
      async () => (await app.browser.getWindowHandles()).length === 2,
    );
    let found = false;
    for (const handle of await app.browser.getWindowHandles()) {
      await app.browser.switchToWindow(handle);
      if (await app.browser.$(".viewer-window").isExisting()) {
        found = true;
        await app.browser.$(".viewer-window .cm-content").waitForDisplayed();
      } else {
        assert.equal(
          await app.ipc("plugin:window|is_visible", { label: "main" }),
          false,
        );
      }
    }
    assert.ok(found, "cold launch created a separate viewer");
    app.check("未起動時のファイル引数と、本体を表示しない別ウインドウ起動");
  },
);
