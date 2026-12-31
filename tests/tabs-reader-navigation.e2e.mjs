import assert from "node:assert/strict";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";
import { menuItem, tree } from "./support/ui.mjs";

const [a, b, c, d] = [
  "01 Alpha.svg",
  "02 Beta.svg",
  "03 Gamma.svg",
  "04 Delta.svg",
];
const alternate = "Alternate route";

await withApp(
  "tabs-reader-navigation",
  {
    build: (root) =>
      new Map(
        [...studies(root, 4).values()].map((bytes, index) => [
          join(root, index === 3 ? "Outside" : "Sequence", [a, b, c, d][index]),
          bytes,
        ]),
      ),
  },
  async ({ browser, ipc, check }) => {
    await ipc("save_collection", {
      collection: {
        id: "",
        name: alternate,
        parent_id: null,
        filter: {
          kind: "any",
          rules: [
            { kind: "text", value: "Beta" },
            { kind: "text", value: "Delta" },
          ],
        },
      },
    });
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
    const assets = (await ipc("search_assets", { request: {} })).items;
    const tile = (name) =>
      browser.$(
        `[data-asset-id="${assets.find((asset) => asset.name === name).id}"]`,
      );
    const bar = () => browser.$('[aria-label="ファイルビューアーのタブ"]');
    const selected = () =>
      bar().$('[role="tab"][aria-selected="true"]').getAttribute("title");
    const wait = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 10000, timeoutMsg });
    const waitActive = (name) =>
      wait(
        async () => (await selected()) === name,
        `送り先のファイル: ${name}`,
      );
    const names = () =>
      bar()
        .$$('[role="tab"]')
        .map((tab) => tab.getAttribute("title"));
    const stage = () =>
      browser.$(
        ".reader-tab-panels > [role=tabpanel]:not([inert]) .image-popup-stage",
      );
    async function navigate(direction) {
      await stage().waitForDisplayed();
      await stage().click({ button: "right" });
      const item = browser.$(".image-context-menu").$("button*=" + direction);
      await item.waitForEnabled();
      await item.click();
    }
    async function openInTab(name) {
      await tile(name).waitForDisplayed();
      await tile(name).click({ button: "right" });
      const open = await menuItem(browser, "新しいタブで開く");
      await open.waitForEnabled();
      await open.click();
      await waitActive(name);
    }

    const alternateRow = browser.$(".smart-folders").$("button*=" + alternate);
    await alternateRow.waitForDisplayed();
    await alternateRow.click();
    await tile(d).waitForDisplayed();
    await openInTab(b);
    await stage().waitForDisplayed();

    const source = tree(browser).$("button*=Studio Studies");
    await source.click();
    const sequence = tree(browser).$("button*=Sequence");
    await sequence.click({ button: "right" });
    await (await menuItem(browser, "新しい一覧タブで開く")).click();
    await openInTab(a);
    assert.equal(await tile(d).isExisting(), false);
    await navigate("次の画像");
    await waitActive(b);
    assert.equal((await names()).filter((name) => name === b).length, 1);
    await navigate("次の画像");
    await waitActive(c);
    assert.ok(!(await names()).includes(d));
    await navigate("前の画像");
    await waitActive(b);
    assert.equal((await names()).filter((name) => name === b).length, 1);
    check(
      "送り先Bの既存タブを再利用しても、開始元の一覧でA→B→C→Bと送り、旧一覧のDに進まない",
    );
  },
);
