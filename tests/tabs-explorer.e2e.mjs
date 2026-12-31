import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Key } from "webdriverio";
import { outlinedPdf, withApp } from "./support/app.mjs";
import { clearAndType, menuItem, tree } from "./support/ui.mjs";

const alpha = "Alpha.pdf";
const beta = "Beta.pdf";
const gamma = "Gamma.pdf";
const listSetting = "一覧のタブを有効にする";
const readerSetting = "ファイルビューアーのタブを有効にする（4ペイン）";

await withApp(
  "tabs-explorer",
  {
    build: (folder) =>
      new Map([
        [join(folder, "Drafts", alpha), outlinedPdf()],
        [join(folder, "Drafts", beta), outlinedPdf()],
        [join(folder, "Reference", gamma), outlinedPdf()],
      ]),
  },
  async (app) => {
    let { browser } = app;
    const { check, ipc, originals, run } = app;
    await browser.setWindowSize(1440, 900);
    const pane = (id) => browser.$(`[data-explorer-pane="${id}"]`);
    const primary = () => pane("primary");
    const secondary = () => pane("secondary");
    const strip = (id) => pane(id).$('[aria-label="一覧のタブ"]');
    const listStrips = () => browser.$$('[aria-label="一覧のタブ"]');
    const readerStrip = () =>
      browser.$('[aria-label="ファイルビューアーのタブ"]');
    const activeTab = (id) => strip(id).$('[role="tab"][aria-selected="true"]');
    const tab = (id, name) =>
      strip(id).$(`.//button[@role="tab"][span=${JSON.stringify(name)}]`);
    const dialog = () => browser.$(".settings-dialog");
    const input = (label) =>
      dialog().$(`.//label[span=${JSON.stringify(label)}]/input`);
    const row = (name) => tree(browser).$("button*=" + name);
    const search = () => browser.$('[aria-label="画像を検索"]');
    const wait = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 10000, timeoutMsg });
    async function openSettings() {
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
      await dialog().$("button*=よく使う").click();
    }
    async function applySettings() {
      await dialog().$("button=変更を保存").click();
      await dialog().waitForExist({ reverse: true });
    }
    const assets = (await ipc("search_assets", { request: {} })).items;
    function tile(id, name) {
      const asset = assets.find((asset) => asset.name === name);
      assert.ok(asset, name);
      return pane(id).$(`[data-asset-id="${asset.id}"]`);
    }
    async function drag(source, target, { edge = false, hold = 0, into } = {}) {
      await source.waitForDisplayed();
      await target.waitForDisplayed();
      const { x, y } = await browser.execute(
        (el, edge) => {
          const box = el.getBoundingClientRect();
          return {
            x: Math.round(box.left + box.width * (edge ? 0.93 : 0.5)),
            y: Math.round(box.top + box.height * 0.5),
          };
        },
        await target,
        edge,
      );
      const pointer = browser.action("pointer");
      pointer
        .move({ origin: await source })
        .down()
        .pause(150)
        .move({ origin: "pointer", x: 12, y: 0, duration: 100 })
        .move({ origin: "viewport", x, y, duration: 600 })
        .move({ origin: "viewport", x: x + 4, y: y + 2, duration: 120 })
        .pause(hold);
      if (into)
        pointer.move({ origin: "viewport", ...into, duration: 300 }).pause(350);
      await pointer.up().perform();
    }

    await row("Studio Studies").waitForDisplayed();
    await row("Studio Studies").click();
    await row("Drafts").click();
    await wait(async () => {
      const legacy = JSON.parse(await ipc("ui_state", { key: "explorers" }));
      return legacy?.panes[0]?.location?.source?.endsWith("\\Drafts");
    }, "タブ未使用時の旧形式の場所を保存");
    assert.equal(await ipc("load_tabs", { scope: "explorer" }), null);
    browser = await app.restart();
    await wait(
      async () =>
        (await browser.$(".location-title strong").getText()) === "Drafts",
      "旧形式の場所を復元",
    );
    await tile("primary", alpha).waitForDisplayed();
    await openSettings();
    assert.equal(await input(listSetting).isSelected(), false);
    assert.equal(await input(readerSetting).isSelected(), false);
    await browser.keys("Escape");
    await dialog().waitForExist({ reverse: true });
    assert.equal((await listStrips()).length, 0);
    assert.equal(await readerStrip().isExisting(), false);
    await tile("primary", alpha).click();
    try {
      await browser.action("key").down(Key.Control).perform(true);
      await tile("primary", beta).click();
    } finally {
      await browser.releaseActions();
    }
    for (const name of [alpha, beta])
      assert.equal(
        await tile("primary", name).getAttribute("aria-selected"),
        "true",
      );
    await tile("primary", alpha).doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();
    await browser.keys("Escape");
    await tile("primary", alpha).waitForDisplayed();
    assert.equal(await browser.$(".pdf-reader").isDisplayed(), false);
    check(
      "旧形式の一覧から起動すると両設定がオフで、複数選択・通常のPDF表示・Escが従来どおり",
    );

    await openSettings();
    await input(listSetting).click();
    await applySettings();
    await activeTab("primary").waitForDisplayed();
    assert.equal(await activeTab("primary").getText(), "Drafts");
    assert.equal(await readerStrip().isExisting(), false);
    if (!(await row("Reference").isDisplayed()))
      await row("Studio Studies").click();
    await drag(row("Reference"), primary(), { edge: true, hold: 350 });
    await secondary().waitForDisplayed();
    await activeTab("secondary").waitForDisplayed();
    assert.equal(await activeTab("primary").getText(), "Drafts");
    assert.equal(await activeTab("secondary").getText(), "Reference");
    await tile("primary", alpha).click();
    await clearAndType(browser, search(), "Alpha");
    await wait(
      async () => !(await tile("primary", beta).isExisting()),
      "元タブの検索適用",
    );
    const originalWrapper = await activeTab("primary")
      .$("..")
      .getAttribute("data-explorer-tab-id");
    await activeTab("primary").click({ button: "right" });
    await (await menuItem(browser, "タブを複製")).click();
    await wait(
      async () => (await strip("primary").$$('[role="tab"]')).length === 2,
      "検索タブの複製",
    );
    const original = () =>
      primary().$(`[data-explorer-tab-id="${originalWrapper}"] [role="tab"]`);
    assert.equal(await original().getAttribute("aria-selected"), "false");
    assert.equal(await search().getValue(), "Alpha");
    await clearAndType(browser, search(), "Beta");
    await tile("primary", beta).waitForDisplayed();
    await original().click();
    await wait(
      async () => (await search().getValue()) === "Alpha",
      "元タブの検索条件を復元",
    );
    await tile("primary", alpha).waitForDisplayed();
    await tile("secondary", gamma).waitForDisplayed();
    check("分割した各一覧が独立し、検索を複製して変更しても元の検索を保持");

    await row("Reference").click({ button: "right" });
    await (await menuItem(browser, "新しい一覧タブで開く")).click();
    await tab("primary", "Reference").waitForDisplayed();
    await original().click();
    await tile("primary", alpha).waitForDisplayed();
    await drag(tile("primary", alpha), tab("primary", "Reference"), {
      hold: 750,
    });
    await wait(
      async () => (await activeTab("primary").getText()) === "Reference",
      "一覧の見出しでホバー切替",
    );
    assert.equal(await browser.$(".operation-dialog").isExisting(), false);
    assert.equal((await ipc("pending_operations")).length, 0);
    assert.deepEqual(
      await readFile(join(originals, "Drafts", alpha)),
      outlinedPdf(),
    );
    check(
      "別の一覧タブ見出しにドラッグするとホバー切替し、ドロップしても原本を移動しない",
    );

    await tile("primary", gamma).click();
    await original().click();
    await tile("primary", alpha).click();
    const into = await browser.execute(
      (element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: Math.round(rect.left + 0.7 * rect.width),
          y: Math.round(rect.top + 0.65 * rect.height),
        };
      },
      await primary().$(".folder-view"),
    );
    await drag(tile("primary", alpha), tab("primary", "Reference"), {
      hold: 900,
      into,
    });
    const move = browser.$(".operation-dialog");
    await move.waitForDisplayed();
    assert.match(await move.getText(), /元ファイルの移動/);
    const [proposal] = await ipc("pending_operations");
    assert.equal(proposal.total, 1);
    assert.deepEqual(
      proposal.items.map((item) => item.asset_id),
      [assets.find((asset) => asset.name === alpha).id],
    );
    assert.match(proposal.items[0].target, /Reference[\\/]Alpha\.pdf$/);
    await browser.keys("Escape");
    await move.waitForExist({ reverse: true });
    await wait(
      async () => (await ipc("pending_operations")).length === 0,
      "移動確認を取り消す",
    );
    check(
      "同枠のホバー切替後に内容へ落とすと、ドラッグ元の選択だけを移動確認に含める",
    );

    const listState = () =>
      browser.execute(() =>
        [...document.querySelectorAll("[data-explorer-tab-strip]")].map(
          (strip) =>
            [...strip.querySelectorAll('[role="tab"]')].map((tab) => ({
              name: tab.textContent.trim(),
              active: tab.getAttribute("aria-selected"),
            })),
        ),
      );
    const before = await listState();
    await drag(tab("primary", "Reference"), original());
    await wait(
      async () => JSON.stringify(await listState()) !== JSON.stringify(before),
      "一覧タブの並べ替え",
    );
    await tile("secondary", gamma).click();
    const selected = () =>
      tile("secondary", gamma).getAttribute("aria-selected");
    assert.equal(await selected(), "true");
    const state = await listState();
    const selectedId = assets.find((asset) => asset.name === gamma).id;
    await wait(async () => {
      const saved = await ipc("load_tabs", { scope: "explorer" });
      const activePane = saved?.panes.find((entry) => entry.id === "secondary");
      const active = activePane?.tabs.find(
        (entry) => entry.tabId === activePane.activeTabId,
      );
      return (
        saved?.activePaneId === "secondary" &&
        active?.view?.selectedId === selectedId
      );
    }, "右一覧の選択が保存される");
    browser = await app.restart();
    await secondary().waitForDisplayed();
    await wait(
      async () => JSON.stringify(await listState()) === JSON.stringify(state),
      "再起動後の両一覧の順序とアクティブタブ",
    );
    await tile("secondary", gamma).waitForDisplayed();
    await wait(
      async () => (await selected()) === "true",
      "再起動後のファイル選択",
    );
    check(
      "並べ替えた順序、左右の一覧のアクティブタブとファイル選択を再起動後に復元",
    );

    await openSettings();
    await input(listSetting).click();
    await dialog()
      .$('select[aria-label="ペインの表示"]')
      .selectByAttribute("value", "four");
    await input(readerSetting).click();
    await applySettings();
    await readerStrip().waitForDisplayed();
    assert.equal((await listStrips()).length, 0);
    await openSettings();
    await input(listSetting).click();
    await applySettings();
    await strip("secondary").waitForDisplayed();
    await readerStrip().waitForDisplayed();
    assert.equal((await listStrips()).length, 2);
    await browser.saveScreenshot(join(run, "both-tab-strips.png"));
    await openSettings();
    await dialog()
      .$('select[aria-label="ペインの表示"]')
      .selectByAttribute("value", "three");
    await applySettings();
    await readerStrip().waitForExist({ reverse: true });
    assert.equal((await listStrips()).length, 2);
    check(
      "3ペインでは一覧のみ、4ペインではファイルのみと両方を設定でき、4→3でも分割一覧を保持",
    );
  },
);
