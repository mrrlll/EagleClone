// Moving around the library in the real app: folder cards, the sidebar tree,
// back/forward, the toolbar and pane layout, collections, 「インポート」, and
// duplicates.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

const title = ".location-title strong";

await withApp(
  "navigation",
  {
    port: 4515,
    build: (folder) => {
      const files = studies(folder, 12);
      // One exact copy for the duplicate check, one file in a subfolder.
      files.set(
        join(folder, "13 Studio copy.svg"),
        files.get(join(folder, "01 Studio 1.svg")),
      );
      files.set(
        join(folder, "Subfolder", "Nested.svg"),
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#749198"/></svg>',
        ),
      );
      return files;
    },
  },
  async (app) => {
    let { browser } = app;
    const { ipc, run } = app;
    await app.waitTiles(8);
    assert.equal(await browser.$(".tile .format-label").getText(), "SVG");
    // The source tree reaches down to the sidebar footer: no empty band.
    const gap = await browser.execute(
      () =>
        document.querySelector(".sidebar .foot").getBoundingClientRect().top -
        document.querySelector(".navigation-scroll").getBoundingClientRect()
          .bottom,
    );
    assert.ok(
      gap >= 0 && gap < 24,
      `source tree ends ${gap}px above the footer`,
    );

    // The fixed rows at the top turn on and off from their right-click menu;
    // すべて stays, and the choice survives a restart.
    const views = () => browser.$('nav[aria-label="ライブラリ"]');
    const rowLabels = () =>
      browser.execute(() =>
        [
          ...document.querySelectorAll(
            'nav[aria-label="ライブラリ"] .nav-row span',
          ),
        ].map((s) => s.textContent),
      );
    await views().$("button*=最近使用").click({ button: "right" });
    const viewsMenu = () =>
      browser.$('[role="menu"][aria-label="表示する項目"]');
    await viewsMenu().waitForDisplayed();
    assert.equal(
      await viewsMenu().$('[role="menuitemcheckbox"]*=すべて').isEnabled(),
      false,
      "すべて cannot be turned off",
    );
    await viewsMenu().$('[role="menuitemcheckbox"]*=ランダム').click();
    await viewsMenu().$('[role="menuitemcheckbox"]*=リンク切れ').click();
    assert.equal(
      await viewsMenu()
        .$('[role="menuitemcheckbox"]*=ランダム')
        .getAttribute("aria-checked"),
      "false",
      "the menu stays open and shows the row unchecked",
    );
    await browser.waitUntil(async () => {
      const labels = await rowLabels();
      return (
        !labels.includes("ランダム") &&
        !labels.includes("リンク切れ") &&
        labels.includes("ゴミ箱")
      );
    });
    await browser.saveScreenshot(join(run, "sidebar-views-menu.png"));
    await browser.keys("Escape");
    await viewsMenu().waitForExist({ reverse: true });
    browser = await app.restart();
    await app.waitTiles(8);
    assert.ok(
      !(await rowLabels()).includes("ランダム"),
      "hidden rows stay hidden after restart",
    );
    await views().$("button*=すべて").click({ button: "right" });
    await viewsMenu().$('[role="menuitemcheckbox"]*=ランダム').click();
    await browser.keys("Escape");
    await browser.waitUntil(async () =>
      (await rowLabels()).includes("ランダム"),
    );
    app.check(
      "sidebar fixed rows: right-click menu turns them on and off, kept after restart",
    );

    // A registered folder shows its subfolders as cards and only its own
    // files; opening a card follows in the sidebar tree, and back returns.
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Studio Studies")
      .click();
    await browser.$(".subfolder-card").waitForDisplayed();
    await browser.waitUntil(async () =>
      (await browser.$(".folder-content-heading").getText()).includes("(13)"),
    );
    await browser.saveScreenshot(join(run, "folder-browser.png"));
    await browser.$(".subfolder-card").doubleClick();
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    assert.ok((await browser.$(".tile").getText()).includes("Nested.svg"));
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Subfolder")
      .waitForDisplayed();
    await browser.$('[aria-label="前の場所に戻る"]').click();
    await browser.$(".subfolder-card").waitForDisplayed();
    // 「上の階層へ」: disabled at the registered root; from a subfolder it goes
    // to the parent with the folder just left picked, and back returns.
    const goUp = () => browser.$('[aria-label="上の階層へ"]');
    assert.ok(!(await goUp().isEnabled()), "a registered root has no parent");
    await browser.$(".subfolder-card").doubleClick();
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    await goUp().waitForEnabled();
    await goUp().click();
    await browser.waitUntil(
      async () => (await browser.$(title).getText()) === "Studio Studies",
    );
    await browser.waitUntil(
      async () =>
        (await browser.$(".subfolder-card").getAttribute("aria-pressed")) ===
        "true",
    );
    await browser.saveScreenshot(join(run, "go-up.png"));
    await browser.$('[aria-label="前の場所に戻る"]').click();
    await browser.waitUntil(
      async () => (await browser.$(title).getText()) === "Subfolder",
    );
    await browser.$(".canvas").click();
    await browser.keys(["Alt", "ArrowUp"]);
    await browser.waitUntil(
      async () => (await browser.$(title).getText()) === "Studio Studies",
    );
    app.check(
      "go up from a subfolder (button and Alt+Up): picks the folder just left, back returns, disabled at a root",
    );
    await browser.$(".sidebar-views .nav-row").click();
    await app.waitTiles(8);
    app.check(
      "Explorer folder cards, direct children only, sidebar tree sync and location return",
    );

    // Collections nest, and back/forward walk through them.
    async function createCollection(name, parent = "") {
      const details = await browser.$(".collection-create");
      if (!(await details.getAttribute("open")))
        await details.$("summary").click();
      await details.$('[aria-label="フォルダ名"]').setValue(name);
      await details
        .$('[aria-label="親フォルダ"]')
        .selectByAttribute("value", parent);
      await details.$("button=作成").click();
      await browser.waitUntil(async () =>
        (await ipc("collections")).some((c) => c.name === name),
      );
      return (await ipc("collections")).find((c) => c.name === name);
    }
    const parent = await createCollection("制作ノート");
    const child = await createCollection("色と形", parent.id);
    const at = (name) =>
      browser.waitUntil(
        async () => (await browser.$(title).getText()) === name,
      );
    await at("色と形");
    await browser.$('[aria-label="前の場所に戻る"]').click();
    await at("制作ノート");
    await browser.$('[aria-label="次の場所に進む"]').click();
    await at("色と形");
    // Alt+←→ do the same from the keyboard, as in Explorer (also with the
    // list focused, where plain arrows move the selection).
    await browser.$(".canvas").click();
    await browser.keys(["Alt", "ArrowLeft"]);
    await at("制作ノート");
    await browser.keys(["Alt", "ArrowRight"]);
    await at("色と形");
    // The mouse's back and forward buttons too.
    const mouseButton = (button) =>
      browser.execute((button) => {
        for (const type of ["mousedown", "mouseup"])
          document
            .querySelector(".canvas")
            .dispatchEvent(new MouseEvent(type, { button, bubbles: true }));
      }, button);
    await mouseButton(3);
    await at("制作ノート");
    await mouseButton(4);
    await at("色と形");
    assert.ok(
      !(await browser.$('[aria-label="次の場所に進む"]').isEnabled()),
      "at the newest place again",
    );
    // Collections go up to their parent too; a top-level one cannot.
    await browser.$('[aria-label="上の階層へ"]').click();
    await at("制作ノート");
    assert.ok(
      !(await browser.$('[aria-label="上の階層へ"]').isEnabled()),
      "a top-level collection has no parent",
    );
    await browser.$('[aria-label="前の場所に戻る"]').click();
    await at("色と形");

    // The toolbar is one row, and the panes meet without a gutter.
    await browser.$('[aria-label="絞り込み"]').click();
    await browser.$(".filter-bar").waitForDisplayed();
    await browser.$('[aria-label="絞り込み"]').click();
    const layout = await browser.execute(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      const header = box(".library-header");
      return {
        height: header.height,
        fits: [...document.querySelectorAll(".library-header > *")].every(
          (e) => {
            const r = e.getBoundingClientRect();
            return r.left >= header.left && r.right <= header.right + 1;
          },
        ),
        gaps: [
          box("main").left - box(".sidebar").right,
          box(".inspector").left - box("main").right,
        ],
      };
    });
    assert.equal(layout.height, 50);
    assert.ok(layout.fits);
    assert.ok(
      layout.gaps.every((gap) => Math.abs(gap) < 1),
      "Panes must meet without a gutter",
    );
    // In a wide window the buttons stay next to the search box.
    const size = await browser.getWindowSize();
    await browser.setWindowSize(2400, size.height);
    await browser.waitUntil(
      async () => (await browser.getWindowSize()).width >= 2000,
    );
    const spacing = await browser.execute(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      return box(".library-search").left - box('[aria-label="絞り込み"]').right;
    });
    await browser.setWindowSize(size.width, size.height);
    assert.ok(
      spacing < 16,
      `the buttons sit next to the search box (${spacing}px apart)`,
    );
    app.check(
      "single-row toolbar, filter bar, back/forward through collections (buttons, Alt+←→, mouse buttons), no gaps between panes, buttons next to the search box in a wide window",
    );

    // A file joins a collection from the inspector, and renaming the
    // collection updates the inspector.
    await browser.$(".sidebar-views .nav-row").click();
    await app.waitTiles(8);
    await browser.$(".tile").click();
    const selectedId = await browser
      .$(".tile.selected")
      .getAttribute("data-asset-id");
    await browser.$('[aria-label="フォルダに追加"]').click();
    assert.equal(
      (
        await browser.$$(
          ".inspector .metadata-editor, .inspector .multi-inspector form",
        )
      ).length,
      1,
      "Inspector must not retain a previous editor after collection navigation",
    );
    const membership = browser
      .$(".membership-options")
      .$('[title="制作ノート / 色と形"]');
    await membership.waitForClickable();
    await browser.saveScreenshot(join(run, "membership-menu.png"));
    await membership.click();
    await browser.waitUntil(async () =>
      (await ipc("asset_collections", { assetId: selectedId })).some(
        (c) => c.id === child.id,
      ),
    );
    await browser.$('[aria-label="色と形を編集"]').click();
    const editor = await browser.$(".collection-editor");
    await editor.waitForDisplayed();
    await editor.$("input").setValue("配色の参考");
    await editor.$("button=変更を保存").click();
    await editor.waitForDisplayed({ reverse: true });
    await browser
      .$(".membership-chip")
      .$("button*=配色の参考")
      .waitForDisplayed();
    app.check(
      "collection create, hierarchy, membership, rename and inspector refresh",
    );

    // Single files added without a folder wait in 「インポート」, newest
    // first, until they are put in a folder or taken out by hand.
    const loose = ["取り込み 1.svg", "取り込み 2.svg"].map((name) =>
      join(app.run, name),
    );
    for (const [i, path] of loose.entries()) {
      const fill = i ? "#c86" : "#6a8";
      await writeFile(
        path,
        '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="' +
          fill +
          '"/></svg>',
      );
    }
    for (const path of loose) await ipc("register_sources", { paths: [path] });
    const importsRow = () => views().$("button*=インポート");
    await browser.waitUntil(
      async () => (await importsRow().$(".nav-count").getText()) === "2",
      { timeout: 20000 },
    );
    await importsRow().click();
    await at("インポート");
    await app.waitTiles(2);
    const importNames = () =>
      browser.execute(() =>
        [...document.querySelectorAll(".tile")].map((t) => t.textContent),
      );
    assert.ok(
      (await importNames())[0].includes("取り込み 2"),
      "the newest arrival comes first",
    );
    await browser.saveScreenshot(join(run, "imports-view.png"));
    const contextMenu = () => browser.$(".catalog-context-menu");
    await browser.$$(".tile")[0].click({ button: "right" });
    await contextMenu().$("button*=フォルダに追加").click();
    await contextMenu().$("button*=配色の参考").click();
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    await browser.$(".tile").click({ button: "right" });
    await contextMenu().$("button*=インポートから外す").click();
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 0,
    );
    await browser.waitUntil(
      async () => (await importsRow().$(".nav-count").getText()) === "",
    );
    app.check(
      "インポート: single files arrive newest first, leave when put in a folder or taken out",
    );

    // Duplicates: the pair is found, an item previews, and the results reopen
    // from the jobs list without scanning again.
    await browser.$(".library-menu summary").click();
    await browser.$("button=重複を調べる").click();
    const duplicates = await browser.$(".duplicate-results");
    await duplicates.waitForDisplayed({ timeout: 30000 });
    await browser.waitUntil(async () =>
      (await duplicates.getText()).includes("1 組 · 2 件"),
    );
    await duplicates.$(".duplicate-item").click();
    const preview = await browser.$(".image-popup");
    await preview.waitForDisplayed();
    await preview.$(".image-popup-stage").click();
    await preview.waitForExist({ reverse: true });
    const jobs = await browser.$(".jobs");
    if (!(await jobs.getAttribute("open"))) await jobs.$("summary").click();
    await jobs.$("button=結果を開く").click();
    await duplicates.waitForDisplayed();
    await duplicates.$('[aria-label="重複一覧を閉じる"]').click();
    await jobs.$("summary").click();
    app.check(
      "duplicate results, current item preview and reopen without rescanning",
    );
  },
);
