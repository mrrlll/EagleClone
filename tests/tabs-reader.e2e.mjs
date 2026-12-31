import assert from "node:assert/strict";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Key } from "webdriverio";
import { outlinedPdf, studies, withApp } from "./support/app.mjs";
import { clearAndType, contextMenu, menuItem, tree } from "./support/ui.mjs";

const image = "01 Studio 1.svg";
const memo = "Draft.txt";
const pdf = "Reference.pdf";
const outside = "Unregistered.txt";
const originalText = "Tab draft";
const outsideText = "Read-only external file";

await withApp(
  "tabs-reader",
  {
    build: (folder) =>
      new Map([
        ...studies(join(folder, "Drafts"), 1),
        [join(folder, "Drafts", memo), Buffer.from(originalText)],
        [join(folder, "Reference", pdf), outlinedPdf(true)],
      ]),
  },
  async (app) => {
    let { browser } = app;
    const { check, ipc, originals, run } = app;
    const memoPath = join(originals, "Drafts", memo);
    const externalPath = join(run, outside);
    await writeFile(externalPath, outsideText);
    const inventory = async () =>
      (await ipc("search_assets", { request: {} })).items;
    const assets = await inventory();
    const settings = await ipc("get_settings");
    await ipc("save_settings", {
      settings: {
        ...settings,
        paneLayout: "four",
        explorerPosition: "top",
        general: { ...settings.general, explorerTabs: true, readerTabs: true },
      },
    });
    await browser.setWindowSize(1440, 1000);
    await browser.refresh();

    const pane = (id) => browser.$(`[data-explorer-pane="${id}"]`);
    const list = (id) => pane(id).$('[aria-label="一覧のタブ"]');
    const activeListTab = (id) =>
      list(id).$('[role="tab"][aria-selected="true"]');
    const bar = () => browser.$('[aria-label="ファイルビューアーのタブ"]');
    const tab = (name) =>
      bar().$(`.//button[@role="tab" and @title=${JSON.stringify(name)}]`);
    const tabNames = () =>
      bar()
        .$$('[role="tab"]')
        .map((button) => button.getAttribute("title"));
    const active = () =>
      bar().$('[aria-selected="true"]').getAttribute("title");
    const panelSelector = ".reader-tab-panels [role=tabpanel]:not([inert])";
    const shown = (selector) => browser.$(`${panelSelector} ${selector}`);
    const editor = () => shown(".document-reader .cm-content");
    const search = () => browser.$('[aria-label="画像を検索"]');
    const wait = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 10000, timeoutMsg });
    const waitActive = (name) =>
      wait(
        async () => (await active()) === name,
        `前面のファイルタブ: ${name}`,
      );
    function tile(id, name) {
      const asset = assets.find((asset) => asset.name === name);
      assert.ok(asset, name);
      return pane(id).$(`[data-asset-id="${asset.id}"]`);
    }
    async function openInTab(id, name) {
      const element = tile(id, name);
      await element.waitForDisplayed();
      await element.click({ button: "right" });
      const item = await menuItem(browser, "新しいタブで開く");
      await wait(() => item.isEnabled(), `タブで開ける: ${name}`);
      await item.click();
      await tab(name).waitForDisplayed();
      await waitActive(name);
    }
    async function drag(source, target, x = 0, cancel = false) {
      await source.waitForDisplayed();
      await target.waitForDisplayed();
      const pointer = browser
        .action("pointer")
        .move({ origin: await source })
        .down()
        .pause(150)
        .move({ origin: "pointer", x: 12, y: 0, duration: 100 })
        .move({ origin: await target, x, duration: 500 })
        .pause(350);
      if (cancel) {
        try {
          await pointer.perform(true);
          await browser
            .action("key")
            .down(Key.Escape)
            .up(Key.Escape)
            .perform(true);
        } finally {
          await browser.releaseActions();
        }
      } else {
        await pointer.up().perform();
      }
    }
    async function externalDrop(target, path) {
      // WebDriver cannot drag from Explorer. Deliver Tauri's client-pixel event
      // to the actual production drop listener, using the real test file.
      await target.waitForDisplayed();
      const position = await browser.execute(
        (element) => {
          const box = element.getBoundingClientRect();
          return {
            x: Math.round((box.left + box.width / 2) * devicePixelRatio),
            y: Math.round((box.top + box.height / 2) * devicePixelRatio),
          };
        },
        await target,
      );
      await ipc("plugin:event|emit", {
        event: "tauri://drag-drop",
        payload: { position, paths: [path] },
      });
    }

    await bar().waitForDisplayed();
    assert.deepEqual(await tabNames(), []);
    const row = (name) => tree(browser).$("button*=" + name);
    await row("Studio Studies").waitForDisplayed();
    await row("Studio Studies").click();
    await row("Drafts").click();
    const width = await pane("primary").getSize("width");
    await drag(row("Reference"), pane("primary"), Math.floor(width * 0.42));
    await pane("secondary").waitForDisplayed();
    await openInTab("primary", image);
    await shown("img").waitForDisplayed();
    await tile("primary", memo).click({ button: "middle" });
    await tab(memo).waitForDisplayed();
    await waitActive(memo);
    await editor().waitForDisplayed();
    await openInTab("secondary", pdf);
    await shown(".pdf-reader .textLayer span").waitForExist({ timeout: 15000 });
    await openInTab("primary", image);
    assert.deepEqual(await tabNames(), [image, memo, pdf]);
    await browser.saveScreenshot(join(run, "both-tab-strips.png"));
    check(
      "画像とPDFの右クリック、文書の中クリックで前面に開き、同じファイルを再び開いてもタブは増えない",
    );

    await tab(image).click();
    await browser.keys("Escape");
    await browser
      .$(".reader-tab-dock[data-expanded]")
      .waitForExist({ reverse: true });
    assert.deepEqual(await tabNames(), [image, memo, pdf]);
    await drag(tile("secondary", pdf), bar());
    await waitActive(pdf);
    await shown(".pdf-reader").waitForDisplayed();
    assert.deepEqual(await tabNames(), [image, memo, pdf]);
    assert.equal((await ipc("pending_operations")).length, 0);
    check(
      "Escでタブを残して一覧に戻り、畳んだファイル列に一覧からドロップすると、重複せず前面に復帰",
    );

    await tab(pdf).click();
    await browser.keys(["Control", "Tab"]);
    await waitActive(image);
    await browser.keys(["Control", "Shift", "Tab"]);
    await waitActive(pdf);
    await activeListTab("secondary").click({ button: "right" });
    await (await menuItem(browser, "タブを複製")).click();
    await wait(
      async () => (await list("secondary").$$('[role="tab"]')).length === 2,
      "右一覧の複製",
    );
    const selectedRight = () =>
      activeListTab("secondary").$("..").getAttribute("data-explorer-tab-id");
    const duplicate = await selectedRight();
    await browser.keys(["Control", "Tab"]);
    await wait(
      async () => (await selectedRight()) !== duplicate,
      "Ctrl+Tabが右一覧に届く",
    );
    await browser.keys(["Control", "w"]);
    await wait(
      async () => (await list("secondary").$$('[role="tab"]')).length === 1,
      "Ctrl+Wが右一覧だけを閉じる",
    );
    assert.deepEqual(await tabNames(), [image, memo, pdf]);
    assert.equal(await active(), pdf);
    check("Ctrl+Tab・逆順とCtrl+Wは最後に操作した列だけに適用");

    await tab(memo).click();
    await editor().waitForDisplayed();
    await editor().click();
    await browser.keys(["Control", "End"]);
    await browser.keys("Edited");
    await tab(pdf).click();
    await wait(
      async () =>
        (await readFile(memoPath, "utf8")) === originalText + "Edited",
      "非表示に切り替えた文書が保存される",
    );
    const memoPanelId = await tab(memo).getAttribute("aria-controls");
    const hiddenMemo = browser.$(
      `[id="${memoPanelId}"][inert] .document-reader`,
    );
    assert.equal(await hiddenMemo.isExisting(), true);
    assert.equal(await hiddenMemo.isDisplayed(), false);
    await tab(memo).click();
    await editor().waitForDisplayed();
    assert.equal(await editor().getText(), originalText + "Edited");
    await editor().click();
    await browser.keys(["Control", "z"]);
    await wait(
      async () => (await editor().getText()) === originalText,
      "タブ切替前のUndo履歴",
    );
    await wait(
      async () => (await readFile(memoPath, "utf8")) === originalText,
      "Undo後の保存",
    );
    check(
      "非表示の文書を操作対象にせず、切替前の編集を保存し、再表示後にUndoできる",
    );

    await tab(pdf).click();
    await tile("secondary", pdf).click();
    await clearAndType(browser, search(), "Reference");
    await tab(memo).click({ button: "right" });
    const revealLabel = "ファイルの場所を新しい一覧タブで開く";
    const reveal = await menuItem(browser, revealLabel);
    await wait(() => reveal.isEnabled(), "文書の場所を確認");
    await browser.saveScreenshot(join(run, "reveal-file-tab.png"));
    await reveal.click();
    await wait(
      async () => (await activeListTab("secondary").getText()) === "Drafts",
      "最後に操作した右一覧で親フォルダ表示",
    );
    await wait(
      async () =>
        (await tile("secondary", memo).getAttribute("aria-selected")) ===
        "true",
      "右一覧で対象IDを選択",
    );
    assert.equal(await search().getValue(), "");
    assert.equal(await active(), pdf);
    assert.equal((await list("primary").$$('[role="tab"]')).length, 1);
    await tab(memo).click();
    await tab(pdf).click({ button: "right" });
    const revealCurrent = await menuItem(browser, "ファイルの場所を一覧で開く");
    await wait(() => revealCurrent.isEnabled(), "PDFの場所を確認");
    assert.equal(
      await active(),
      memo,
      "非アクティブなPDFタブの右クリックで表示を切り替えない",
    );
    await revealCurrent.click();
    await wait(
      async () =>
        (await tile("secondary", pdf).getAttribute("aria-selected")) === "true",
      "右一覧の現在タブでPDFを選択",
    );
    assert.equal((await list("secondary").$$('[role="tab"]')).length, 2);
    assert.equal(await active(), memo);
    check(
      "右クリック対象を固定し、最後に触れた一覧の現在/新規タブで親フォルダと対象ファイルを表示",
    );

    await externalDrop(activeListTab("secondary"), externalPath);
    await externalDrop(bar(), externalPath);
    await tab(outside).waitForDisplayed();
    await waitActive(outside);
    await shown('[data-state="read-only"]').waitForDisplayed();
    assert.equal(await editor().getAttribute("contenteditable"), "false");
    await externalDrop(bar(), externalPath);
    const identities = (entries) =>
      entries.map(({ id, path }) => JSON.stringify([id, path])).sort();
    assert.deepEqual(identities(await inventory()), identities(assets));
    assert.equal(await readFile(externalPath, "utf8"), outsideText);
    assert.equal((await ipc("pending_operations")).length, 0);
    await tab(outside).click({ button: "right" });
    const outsideReveal = await menuItem(browser, "ファイルの場所を一覧で開く");
    await wait(
      async () =>
        (await outsideReveal.getText()).includes(
          "参照元の中にファイルの場所がありません",
        ),
      "参照元外の無効理由",
    );
    assert.equal(await outsideReveal.isEnabled(), false);
    await browser.keys("Escape");
    await contextMenu(browser).waitForExist({ reverse: true });
    check(
      "Tauriドロップイベントで参照元外の原本を移動・登録せず、専用列で読み取り専用表示",
    );

    const expectedOrder = [image, memo, pdf, outside];
    await wait(async () => {
      const saved = await ipc("load_tabs", { scope: "reader" });
      return (
        JSON.stringify(saved?.tabs.map((tab) => tab.name)) ===
        JSON.stringify(expectedOrder)
      );
    }, "ファイルタブの順序が保存される");
    browser = await app.restart();
    await bar().waitForDisplayed();
    await tab(outside).waitForDisplayed();
    await waitActive(outside);
    assert.deepEqual(await tabNames(), expectedOrder);
    await shown('[data-state="read-only"]').waitForDisplayed();
    check(
      "ファイルタブの順序、アクティブタブ、登録済み・未登録のファイルを再起動後に復元",
    );

    await tab(memo).click();
    await editor().waitForDisplayed();
    await editor().click();
    await browser.keys(["Control", "End"]);
    await writeFile(memoPath, "External revision");
    await browser.keys("Conflict");
    await tab(pdf).click();
    await tab(pdf).click({ button: "right" });
    await (await menuItem(browser, "他のタブを閉じる")).click();
    await tab(pdf).$("..").$(".reader-tab-close").waitForEnabled();
    assert.deepEqual(
      await tabNames(),
      expectedOrder,
      "保存競合があれば他のタブをまとめて閉じない",
    );
    assert.equal(await readFile(memoPath, "utf8"), "External revision");
    await tab(memo).click();
    await shown(".document-conflict").waitForDisplayed();
    assert.equal(await editor().getText(), originalText + "Conflict");
    await writeFile(memoPath, originalText);
    await shown(".document-conflict")
      .$("button=ファイルの内容を読み込む")
      .click();
    await wait(
      async () => (await editor().getText()) === originalText,
      "競合を解消して原本を再読込",
    );
    check("保存競合で一括閉じる操作を中断し、元のタブと未保存の編集を保持");

    await tab(outside).click();
    await shown('[data-state="read-only"]').waitForDisplayed();
    await browser.execute(() => {
      const bar = document.querySelector(".reader-tab-bar");
      const trace = [];
      window.readerTabDragTrace = trace;
      for (const type of [
        "pointerdown",
        "dragstart",
        "dragover",
        "drop",
        "dragend",
        "pointerup",
      ]) {
        bar.addEventListener(
          type,
          (event) => {
            const label = event.target
              .closest(".reader-tab")
              ?.querySelector('[role="tab"]')?.textContent;
            const entry = [type, label ?? ""];
            if (String(trace.at(-1)) !== String(entry)) trace.push(entry);
          },
          { capture: true },
        );
      }
    });
    await drag(tab(outside), tab(image));
    const reordered = [outside, image, memo, pdf];
    const trace = await browser.execute(() => window.readerTabDragTrace);
    await writeFile(
      join(run, "reader-drag-trace.json"),
      JSON.stringify(trace, null, 2),
    );
    assert.deepEqual(
      await tabNames(),
      reordered,
      "ファイルタブをドラッグして並べ替え",
    );
    await drag(tab(image), tab(pdf), 0, true);
    assert.deepEqual(await tabNames(), reordered, "Escで並べ替えを取り消す");
    await drag(tab(image), tab(pdf));
    assert.deepEqual(
      await tabNames(),
      [outside, memo, pdf, image],
      "非アクティブなファイルタブを右に移動",
    );
    assert.equal(await active(), outside);
    await drag(tab(image), tab(memo));
    assert.deepEqual(await tabNames(), reordered);
    await wait(async () => {
      const saved = await ipc("load_tabs", { scope: "reader" });
      return (
        JSON.stringify(saved?.tabs.map((tab) => tab.name)) ===
        JSON.stringify(reordered)
      );
    }, "並べ替えたファイルタブの順序が保存される");
    browser = await app.restart();
    await tab(outside).waitForDisplayed();
    await waitActive(outside);
    assert.deepEqual(await tabNames(), reordered);
    check("ファイルタブをドラッグで並べ替え、再起動後も順序を保持");

    const missing = "Missing.txt";
    const missingPath = join(run, missing);
    await writeFile(missingPath, "File to remove");
    await externalDrop(bar(), missingPath);
    await tab(missing).waitForDisplayed();
    await waitActive(missing);
    await shown('[data-state="read-only"]').waitForDisplayed();
    await tab(pdf).click();
    await shown(".pdf-reader").waitForDisplayed();
    const selectedKey = await tab(pdf).getAttribute("data-tab-key");
    await wait(
      async () =>
        (await ipc("load_tabs", { scope: "reader" }))?.active === selectedKey,
      "外部ファイルの遅延検証に備えてPDFを前面に保存",
    );
    await app.close();
    const archived = join(run, "Original external file.txt");
    await rename(externalPath, archived);
    await writeFile(externalPath, "Same name, different file");
    await unlink(missingPath);
    browser = await app.open();
    await tab(pdf).waitForDisplayed();
    await waitActive(pdf);
    await shown(".pdf-reader").waitForDisplayed();
    for (const name of [outside, missing]) {
      await tab(name).click();
      const error = browser.$('.reader-tab-status[role="alert"]');
      await error.waitForDisplayed();
      assert.ok((await error.getText()).trim(), `${name}の復元エラー`);
      assert.equal(await editor().isExisting(), false);
      await bar().$(`[aria-label="${name} を閉じる"]`).click();
      await tab(name).waitForExist({ reverse: true });
    }
    assert.equal(await readFile(archived, "utf8"), outsideText);
    assert.equal(
      await readFile(externalPath, "utf8"),
      "Same name, different file",
    );
    await tab(pdf).click();
    await shown(".pdf-reader").waitForDisplayed();
    check(
      "未登録ファイルの欠落と同名差し替えは各タブ内で通知し、正常なPDFや差し替え原本に影響しない",
    );
  },
);
