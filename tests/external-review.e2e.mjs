import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  readFile,
  readdir,
  rename,
  stat,
  writeFile,
  utimes,
} from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { root, withApp } from "./support/app.mjs";
import { launchExternal } from "./support/external-launch.mjs";
import { afterPdfClipboardWrite } from "./support/pdf-clipboard.mjs";

const dialog = ".external-viewer-dialog";
const editor = `${dialog} .cm-content`;
const byUsed = { kind: "used" };
const search = (app, filter = byUsed, offset = 0) =>
  app.ipc("search_assets", {
    request: { filter, sort: "used", descending: true, offset, seed: 0 },
  });
const openEditor = (app) => app.browser.$(editor).waitForDisplayed();
const closeViewer = async (app) => {
  await app.browser.$(dialog).$("button=閉じる").click();
  await app.browser.$(dialog).waitForExist({ reverse: true });
};
const append = async (browser, selector, value) => {
  await browser.$(selector).click();
  await browser.keys(["Control", "End"]);
  await browser.keys(value);
};

const powershell = (command) =>
  promisify(execFile)(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", command],
    {
      windowsHide: true,
      env: {
        ...process.env,
        EAGLECLONE_FIXTURE_EXE: join(root, "target/debug/eagleclone.exe"),
      },
    },
  );

async function replaceKeepingMetadata(path, content) {
  const size = (await stat(path)).size;
  assert.equal(Buffer.byteLength(content), size);
  assert.notEqual(await readFile(path, "utf8"), content);
  const quotedPath = path.replaceAll("'", "''");
  const quotedContent = content.replaceAll("'", "''");
  const { stdout } = await powershell(
    "$p='" +
      quotedPath +
      "'; " +
      "$t=[IO.File]::GetLastWriteTimeUtc($p); " +
      "[IO.File]::WriteAllText($p,'" +
      quotedContent +
      "'); " +
      "[IO.File]::SetLastWriteTimeUtc($p,$t); " +
      "$t.Ticks; [IO.File]::GetLastWriteTimeUtc($p).Ticks",
  );
  const [before, after] = stdout.trim().split(/\s+/);
  assert.match(before, /^\d+$/);
  assert.equal(after, before, "the NTFS timestamp matches to 100 ns");
  assert.equal((await stat(path)).size, size);
}

async function fixtureProcess() {
  const { stdout } = await powershell(`
    Get-Process -Name eagleclone -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -eq $env:EAGLECLONE_FIXTURE_EXE } |
      Select-Object -ExpandProperty Id
  `);
  const ids = stdout.trim().split(/\s+/).filter(Boolean);
  assert.equal(ids.length, 1, "exactly one isolated debug process");
  assert.match(ids[0], /^\d+$/);
  return Number(ids[0]);
}

async function waitForFixtureExit(id) {
  await powershell(`
    $end = [DateTime]::UtcNow.AddSeconds(12)
    while (Get-Process -Id ${id} -ErrorAction SilentlyContinue) {
      if ([DateTime]::UtcNow -ge $end) { exit 1 }
      Start-Sleep -Milliseconds 100
    }
  `);
}

await withApp(
  "external-review",
  {
    runPrefix: "external-review-exit-",
    register: false,
    build: (folder) =>
      new Map([[join(folder, "edit.txt"), Buffer.from("before")]]),
  },
  async (app) => {
    const browser = app.browser;
    const [original] = app.files.keys();
    const settings = await app.ipc("get_settings");
    settings.general.closeToTray = false;
    await app.ipc("save_settings", { settings });
    await launchExternal(app, original);
    await openEditor(app);
    await browser.$(dialog).$("button=インポート").click();
    await browser.$(`${editor}[contenteditable="true"]`).waitForDisplayed();
    const [copy] = (await search(app)).items;
    assert.notEqual(copy.path, original);
    const pid = await fixtureProcess();
    await replaceKeepingMetadata(copy.path, "OTHER!");
    await append(browser, editor, "UPDATED");
    assert.equal(
      await browser
        .$(dialog)
        .$(".document-save-state")
        .getAttribute("data-state"),
      "dirty",
    );
    await app.ipc("quit_app");
    await browser.$(dialog).$(".document-conflict").waitForDisplayed();
    assert.equal(await fixtureProcess(), pid);
    assert.equal(await browser.$(editor).getText(), "beforeUPDATED");
    assert.equal(await readFile(copy.path, "utf8"), "OTHER!");
    assert.equal(await readFile(original, "utf8"), "before");
    await browser.saveScreenshot(join(app.run, "conflict-before-exit.png"));

    await browser.$(dialog).$("button=ファイルの内容を読み込む").click();
    await browser.waitUntil(
      async () => (await browser.$(editor).getText()) === "OTHER!",
    );
    await append(browser, editor, "SAVED");
    await browser.waitUntil(
      async () => (await readFile(copy.path, "utf8")) === "OTHER!SAVED",
    );

    await replaceKeepingMetadata(copy.path, "OUTSIDE1234");
    await append(browser, editor, "DRAFT");
    await browser.$(dialog).$(".document-conflict").waitForDisplayed();
    assert.equal(await browser.$(editor).getText(), "OTHER!SAVEDDRAFT");
    assert.equal(await readFile(copy.path, "utf8"), "OUTSIDE1234");
    await browser.$(dialog).$("button=この内容で上書き").click();
    await browser.waitUntil(
      async () => (await readFile(copy.path, "utf8")) === "OTHER!SAVEDDRAFT",
    );
    await append(browser, editor, "NOW");
    assert.equal(
      await browser
        .$(`${dialog} .document-save-state`)
        .getAttribute("data-state"),
      "dirty",
    );
    await app.ipc("plugin:window|close", { label: "main" }).catch(() => {});
    await waitForFixtureExit(pid);
    assert.equal(await readFile(copy.path, "utf8"), "OTHER!SAVEDDRAFTNOW");
    assert.equal(await readFile(original, "utf8"), "before");
    await app.close().catch(() => {});
    app.check(
      "同サイズ・同時刻の変更で終了と自動保存を中止。再読込、明示上書き、実終了後の追記と原本不変を確認",
    );
  },
);

await withApp(
  "external-review-windows",
  {
    runPrefix: "external-review-windows-",
    build: (folder) =>
      new Map([
        [join(folder, "main.txt"), Buffer.from("main")],
        [join(folder, "viewer.txt"), Buffer.from("viewer")],
      ]),
  },
  async (app) => {
    const browser = app.browser;
    const [mainFile, viewerFile] = app.files.keys();
    await launchExternal(app, mainFile);
    await openEditor(app);
    await app.ipc("plugin:window|close", { label: "main" });
    assert.equal(
      await app.ipc("plugin:window|is_visible", { label: "main" }),
      false,
    );
    await launchExternal(app, mainFile);
    await openEditor(app);
    const viewerAsset = (
      await search(app, { kind: "name", op: "equals", value: "viewer.txt" })
    ).items[0];
    const main = await browser.getWindowHandle();
    await app.ipc("open_viewer_window", { assetId: viewerAsset.id });
    await browser.waitUntil(
      async () => (await browser.getWindowHandles()).length === 2,
    );
    const viewer = (await browser.getWindowHandles()).find(
      (handle) => handle !== main,
    );
    await browser.switchToWindow(viewer);
    await browser.$(".viewer-window .cm-content").waitForDisplayed();
    const pid = await fixtureProcess();
    await append(browser, ".viewer-window .cm-content", " UPDATED");
    await browser.switchToWindow(main);
    await append(browser, editor, " UPDATED");
    assert.equal(
      await browser
        .$(`${dialog} .document-save-state`)
        .getAttribute("data-state"),
      "dirty",
    );
    await app.ipc("quit_app").catch(() => {});
    await waitForFixtureExit(pid);
    assert.equal(await readFile(mainFile, "utf8"), "main UPDATED");
    assert.equal(await readFile(viewerFile, "utf8"), "viewer UPDATED");
    await app.close().catch(() => {});
    // These are ordinary registered synthetic files, so the edits are intentional.
    app.files.set(mainFile, Buffer.from("main UPDATED"));
    app.files.set(viewerFile, Buffer.from("viewer UPDATED"));
    app.check("トレイ格納では実終了せず、終了要求は本体と別窓の編集を保存");
  },
);

await withApp(
  "external-review-operations",
  {
    runPrefix: "external-review-operations-",
    register: false,
    build: (folder) =>
      new Map([
        [
          join(folder, "tasks.md"),
          Buffer.from(`# Tasks

- [ ] buy milk
`),
        ],
        [join(folder, "fresh.txt"), Buffer.from("1111")],
      ]),
  },
  async (app) => {
    const browser = app.browser;
    const [markdown, original] = app.files.keys();
    const stamp = new Date("2026-12-20T12:00:00Z");
    await utimes(original, stamp, stamp);
    await launchExternal(app, markdown, original);
    await openEditor(app);
    const task = browser.$(`${dialog} input.cm-md-task`);
    await task.waitForDisplayed();
    assert.equal(await task.isEnabled(), false);
    await task.click();
    assert.equal(await task.isSelected(), false);
    await browser.$(editor).click();
    await browser.keys(["Control", "b"]);
    await browser.keys(["Control", "i"]);
    await browser.keys(["Control", "f"]);
    await browser
      .$(`${dialog} .cm-search input[name="search"]`)
      .waitForDisplayed();
    await browser
      .$(`${dialog} .cm-search input[name="search"]`)
      .setValue("milk");
    await browser.keys("Escape");
    await browser.$(`${dialog} .cm-search`).waitForExist({ reverse: true });
    assert.match(await browser.$(editor).getText(), /buy milk/);
    await browser.$(editor).click();
    await browser.keys(["Control", "a"]);
    const copied = await afterPdfClipboardWrite(app, () =>
      browser.keys(["Control", "c"]),
    );
    assert.match(copied, /buy milk/);
    await browser.keys("Escape");
    await browser.waitUntil(
      async () => (await browser.$(editor).getText()) === "1111",
    );
    app.check(
      "読み取り専用 Markdown のタスクと書式は変更できず、検索・選択コピー・Esc から次の文書へ進める",
    );

    try {
      await writeFile(original, "2222");
      await utimes(original, stamp, stamp);
      await browser.$(dialog).$("button=インポート").click();
      await browser.waitUntil(async () =>
        (await browser.$("body").getText()).includes("原本が変更されました"),
      );
      assert.equal((await search(app, { kind: "inbox" })).total, 0);
      await launchExternal(app, original);
      await browser.waitUntil(
        async () => (await browser.$(editor).getText()) === "2222",
      );
      await closeViewer(app);
      const request = {
        kind: "all",
        rules: [
          byUsed,
          { kind: "text", value: "fresh.txt" },
          { kind: "format", value: "txt" },
        ],
      };
      assert.equal((await search(app, request)).total, 1);
      assert.equal(
        (await search(app, { kind: "text", value: "fresh.txt" })).total,
        0,
      );
      for (const row of await browser.$$(".sidebar-views .nav-row")) {
        if ((await row.$("span").getText()) === "最近使用") {
          await row.click();
          break;
        }
      }
      const item = (await search(app, request)).items[0];
      const tile = browser.$(`.tile[data-asset-id="${item.id}"]`);
      await tile.waitForDisplayed();
      await app.search("fresh.txt");
      await browser.waitUntil(
        async () => (await browser.$$(".tile")).length === 1,
      );
      assert.equal(await browser.$(".tile .filename").getText(), "fresh.txt");
      await app.clearSearch();
      await browser.waitUntil(
        async () => (await browser.$$(".tile")).length === 2,
      );
      await tile.click();
      await browser.keys("ArrowRight");
      await browser.waitUntil(() =>
        browser.execute((id) => {
          const focused = document.activeElement?.dataset.assetId;
          return focused?.startsWith("recent-") && focused !== id;
        }, item.id),
      );
      const focused = await browser.execute(
        () => document.activeElement.dataset.assetId,
      );
      assert.ok(focused?.startsWith("recent-") && focused !== item.id);
      await browser.keys("ArrowLeft");
      await browser.keys("Space");
      await browser
        .$(`${dialog} button.external-viewer-action`)
        .waitForDisplayed();
      assert.equal(await browser.$(editor).getText(), "2222");
      assert.ok((await search(app, request)).items[0].used_ms > item.used_ms);
      await closeViewer(app);
      app.check(
        "同サイズ同時刻で再表示、旧版からの取り込みを拒否、名前・形式の履歴検索、矢印・Space と使用日時",
      );
    } finally {
      await writeFile(original, "1111");
    }
  },
);

await withApp(
  "external-review-watch",
  {
    runPrefix: "external-review-watch-",
    register: false,
    build: (folder) =>
      new Map([
        [join(folder, "single.txt"), Buffer.from("single")],
        [join(folder, "watch", "watched.txt"), Buffer.from("watched")],
        [join(folder, "cells.csv"), Buffer.from("name,count\nfixture,42\n")],
      ]),
  },
  async (app) => {
    const browser = app.browser;
    const [single, watched, csv] = app.files.keys();
    const waitJob = (id) =>
      browser.waitUntil(
        async () =>
          (await app.ipc("list_jobs")).some(
            (job) => job.id === id && job.state === "completed",
          ),
        { timeout: 30000 },
      );
    await launchExternal(app, single, watched);
    await openEditor(app);
    await browser.$(dialog).$("button=閉じる").click();
    await browser.waitUntil(
      async () => (await browser.$(editor).getText()) === "watched",
    );
    await closeViewer(app);
    const before = (await search(app)).items;
    const after = (name) =>
      search(app).then(({ items }) =>
        items.filter((asset) => asset.name === name),
      );
    await waitJob(await app.ipc("register_sources", { paths: [single] }));
    const manual = await after("single.txt");
    assert.equal(manual.length, 1);
    assert.ok(!manual[0].id.startsWith("recent-"));
    assert.equal(
      manual[0].used_ms,
      before.find((asset) => asset.name === "single.txt").used_ms,
    );

    const holding = join(app.originals, "holding.txt");
    await rename(watched, holding);
    try {
      await waitJob(
        await app.ipc("register_sources", {
          paths: [join(app.originals, "watch")],
        }),
      );
    } finally {
      await rename(holding, watched);
    }
    await browser.waitUntil(
      async () => {
        const rows = await after("watched.txt");
        return rows.length === 1 && !rows[0].id.startsWith("recent-");
      },
      { timeout: 20000 },
    );
    assert.equal(
      (await after("watched.txt"))[0].used_ms,
      before.find((asset) => asset.name === "watched.txt").used_ms,
    );
    app.check("通常追加とファイル監視で同じ原本の履歴と使用日時を統合");

    await app.ipc("set_plugin_enabled", { id: "sheets", enabled: true });
    await launchExternal(app, csv);
    const sheet = browser.$(`${dialog} .sheet-scroller`);
    await sheet.waitForDisplayed();
    const at = await browser.execute(() => {
      const r = document
        .querySelector(".external-viewer-dialog .sheet-scroller")
        .getBoundingClientRect();
      return { x: Math.round(r.left + 75), y: Math.round(r.top + 34) };
    });
    await browser
      .action("pointer")
      .move(at)
      .down({ button: 2 })
      .up({ button: 2 })
      .perform();
    const menu = browser.$(`${dialog} .catalog-context-menu`);
    await menu.waitForDisplayed();
    assert.equal(await menu.$("button*=内容を消去").isExisting(), false);
    const copied = await afterPdfClipboardWrite(app, () =>
      menu.$("button*=コピー").click(),
    );
    assert.equal(copied, "name");

    await browser.$(dialog).$("button=インポート").click();
    await browser
      .$(`${dialog} .sheet-formula:not([readonly])`)
      .waitForDisplayed();
    await browser
      .action("pointer")
      .move(at)
      .down({ button: 2 })
      .up({ button: 2 })
      .perform();
    await menu.$("button*=内容を消去").waitForDisplayed();
    await browser.keys("Escape");
    await menu.waitForExist({ reverse: true });
    assert.equal(await sheet.isDisplayed(), true);
    await browser.$(dialog).$("button=閉じる").click();
    await sheet.waitForExist({ reverse: true });
    app.check(
      "本体の表の右クリックコピーと、取り込み後の編集メニューおよび Esc を確認",
    );
  },
);

await withApp(
  "external-review-queue",
  {
    runPrefix: "external-review-queue-",
    register: false,
    build: (folder) =>
      new Map([
        [join(folder, "first.csv"), Buffer.from("item,count\nA,4\n")],
        [join(folder, "second.txt"), Buffer.from("SECOND")],
        [join(folder, "third.txt"), Buffer.from("THIRD")],
      ]),
  },
  async (app) => {
    const b = app.browser;
    const [first, second, third] = app.files.keys();
    const viewer = b.$(dialog);
    const sheet = viewer.$(".sheet-scroller");
    const activateCell = async () => {
      await sheet.waitForDisplayed();
      await sheet.click();
      await b.waitUntil(() =>
        b.execute(() => document.activeElement?.matches(".sheet-input")),
      );
    };
    const expectText = async (name, content) => {
      await b.waitUntil(async () => (await viewer.$("h2").getText()) === name);
      await openEditor(app);
      assert.equal(await b.$(editor).getText(), content);
    };
    await app.ipc("set_plugin_enabled", { id: "sheets", enabled: true });
    await launchExternal(app, first, second, third);
    await activateCell();
    assert.equal(await viewer.$("h2").getText(), "first.csv");
    await b.keys("Escape");
    await expectText("second.txt", "SECOND");
    await b.saveScreenshot(join(app.run, "second-after-escape.png"));
    await viewer.$("button=閉じる").click();
    await expectText("third.txt", "THIRD");
    await closeViewer(app);

    await launchExternal(app, first, second, third);
    await activateCell();
    await viewer.$("button=インポート").click();
    await viewer.$(".sheet-formula:not([readonly])").waitForDisplayed();
    await activateCell();
    await b.keys("F2");
    await viewer.$(".sheet-input.editing").waitForDisplayed();
    await b.keys("CANCELLED");
    await b.keys("Escape");
    await viewer.$(".sheet-input.editing").waitForExist({ reverse: true });
    assert.equal(await viewer.$("h2").getText(), "first.csv");
    const registered = (await search(app)).items.find(
      (asset) => asset.name === "first.csv",
    );
    assert.equal(await readFile(registered.path, "utf8"), "item,count\nA,4\n");
    await viewer.$("button=閉じる").click();
    await expectText("second.txt", "SECOND");
    await b.keys("Escape");
    await expectText("third.txt", "THIRD");
    await closeViewer(app);
    app.check(
      "1回の Esc で実際に2件目を表示し、セル編集の取消と閉じるボタンの優先順位も維持",
    );
  },
);

await withApp(
  "external-review-pending",
  { runPrefix: "external-review-pending-", register: false },
  async (app) => {
    const original = join(app.originals, "中断.txt");
    const target = join(app.run, "Imported");
    const db = new DatabaseSync(join(app.data, "catalog.sqlite"));
    const legacy = "external_copy_pending";
    const pending = () =>
      db
        .prepare("SELECT path FROM external_copy_pending ORDER BY path")
        .all()
        .map((row) => row.path);
    const refreshOriginal = async (version) => {
      await writeFile(original, version);
      await launchExternal(app, original);
      await openEditor(app);
      assert.equal(await app.browser.$(editor).getText(), version);
      await closeViewer(app);
    };
    const importCurrent = async () => {
      const history = await search(app);
      assert.equal(history.total, 1);
      assert.match(history.items[0].id, /^recent-/);
      return app.ipc("import_external", { id: history.items[0].id });
    };
    const installFailure = () =>
      db.exec(
        "CREATE TRIGGER fail_external_copy BEFORE INSERT ON external_copies " +
          "BEGIN SELECT RAISE(ABORT,'intentional import failure'); END;",
      );
    const checkHidden = async () => {
      assert.equal((await search(app, { kind: "all", rules: [] })).total, 0);
      assert.equal((await search(app, { kind: "inbox" })).total, 0);
      const recent = await search(app);
      assert.equal(recent.total, 1);
      assert.match(recent.items[0].id, /^recent-/);
    };
    try {
      db.exec("PRAGMA busy_timeout=5000;");
      await refreshOriginal("Version1");
      installFailure();
      await assert.rejects(importCurrent, /intentional import failure/);
      const [version1] = pending();
      assert.equal(await readFile(version1, "utf8"), "Version1");
      await assert.rejects(importCurrent, /intentional import failure/);
      assert.deepEqual(pending(), [version1]);
      assert.equal((await readdir(target)).length, 1);
      await checkHidden();

      // Recreate the released single-row format with its existing pending copy.
      db.exec(
        "BEGIN; ALTER TABLE external_copy_pending RENAME TO pending_test_backup; " +
          "CREATE TABLE external_copy_pending(original TEXT PRIMARY KEY COLLATE NOCASE, " +
          "path TEXT NOT NULL, identity TEXT NOT NULL); " +
          "INSERT INTO external_copy_pending SELECT * FROM pending_test_backup; " +
          "DROP TABLE pending_test_backup; COMMIT;",
      );
      await app.restart();
      assert.deepEqual(pending(), [version1]);
      assert.equal(
        db
          .prepare("SELECT pk FROM pragma_table_info(?) WHERE name='path'")
          .get(legacy).pk,
        2,
      );
      await checkHidden();

      await refreshOriginal("Version2");
      await assert.rejects(importCurrent, /intentional import failure/);
      assert.equal(pending().length, 2);
      const version2 = pending().find((path) => path !== version1);
      assert.equal(await readFile(version2, "utf8"), "Version2");
      await app.restart();
      assert.equal(pending().length, 2);
      await assert.rejects(importCurrent, /intentional import failure/);
      assert.equal((await readdir(target)).length, 2);
      await checkHidden();

      db.exec("DROP TRIGGER fail_external_copy;");
      const imported = await importCurrent();
      assert.equal(imported.path, version2);
      assert.deepEqual(pending(), [version1]);
      await app.restart();
      for (const filter of [
        { kind: "all", rules: [] },
        { kind: "inbox" },
        byUsed,
      ]) {
        const result = await search(app, filter);
        assert.equal(result.total, 1);
        assert.deepEqual(
          result.items.map((item) => item.id),
          [imported.id],
        );
      }
      await launchExternal(app, original);
      await openEditor(app);
      assert.equal(await app.browser.$(editor).getText(), "Version2");
      assert.equal(
        await app.browser.$(dialog).$("button=インポート").isExisting(),
        false,
      );
      await closeViewer(app);
      assert.equal((await search(app)).total, 1);
      assert.deepEqual(pending(), [version1]);
      assert.equal((await readdir(target)).length, 2);
      assert.equal(await readFile(original, "utf8"), "Version2");
      assert.equal(await readFile(version1, "utf8"), "Version1");
      assert.equal(await readFile(version2, "utf8"), "Version2");
      app.check(
        "旧DB移行、異なる版の複数失敗・再起動・再利用、成功版だけの一覧と履歴を確認",
      );
    } finally {
      db.close();
    }
  },
);

await withApp(
  "external-review-concurrent-edit",
  {
    runPrefix: "external-review-concurrent-edit-",
    build: (folder) =>
      new Map([[join(folder, "registered.txt"), Buffer.from("before")]]),
  },
  async (app) => {
    const b = app.browser;
    const [path] = app.files.keys();
    await launchExternal(app, path);
    await openEditor(app);
    const [item] = (await search(app)).items;
    const main = await b.getWindowHandle();
    await app.ipc("open_viewer_window", { assetId: item.id });
    await b.waitUntil(async () => (await b.getWindowHandles()).length === 2);
    const viewer = (await b.getWindowHandles()).find(
      (handle) => handle !== main,
    );
    await b.switchToWindow(viewer);
    const viewerEditor = ".viewer-window .cm-content";
    await b.$(viewerEditor).waitForDisplayed();
    try {
      // A clean reader refreshes on focus. Both drafts must start before
      // either saves to exercise concurrent editing of the same revision.
      await b.switchToWindow(main);
      assert.equal(await b.$(editor).getText(), "before");
      await append(b, editor, "MAIN");
      assert.equal(
        await b.$(dialog).$(".document-save-state").getAttribute("data-state"),
        "dirty",
      );
      await b.switchToWindow(viewer);
      assert.equal(await b.$(viewerEditor).getText(), "before");
      await append(b, viewerEditor, "VIEWER");
      await b.keys(["Control", "s"]);
      await b.waitUntil(
        async () => (await readFile(path, "utf8")) === "beforeVIEWER",
      );
      await b.switchToWindow(main);
      await b.keys(["Control", "s"]);
      await b.$(dialog).$(".document-conflict").waitForDisplayed();
      assert.equal(await b.$(editor).getText(), "beforeMAIN");
      assert.equal(await readFile(path, "utf8"), "beforeVIEWER");
      await b.$(dialog).$("button=ファイルの内容を読み込む").click();
      await b.waitUntil(
        async () => (await b.$(editor).getText()) === "beforeVIEWER",
      );
      await closeViewer(app);
      app.check(
        "登録済み同一文書の別窓で通常保存し、本体の古い下書きの書き込みを競合で拒否",
      );
    } finally {
      // withApp verifies its fixture originals after the app has finished.
      await writeFile(path, app.files.get(path));
    }
  },
);
