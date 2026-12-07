import assert from "node:assert/strict";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";
import { tree } from "./support/ui.mjs";

await withApp(
  "explorer-history",
  {
    build: (root) =>
      new Map([
        ...studies(join(root, "Primary"), 320),
        ...studies(join(root, "Primary", "Child"), 50),
        ...studies(join(root, "Secondary"), 50),
      ]),
  },
  async ({ browser, ipc, run, check }) => {
    await browser.setWindowSize(1440, 860);
    const [source] = await ipc("sources");
    await ipc("save_ui_state", {
      key: "explorers",
      value: JSON.stringify({
        panes: [
          {
            id: "primary",
            location: {
              libraryView: "all",
              source: join(source.path, "Primary"),
            },
          },
          {
            id: "secondary",
            location: {
              libraryView: "all",
              source: join(source.path, "Secondary"),
            },
          },
        ],
        split: { direction: "row", share: 50 },
        activePaneId: "primary",
      }),
    });
    await browser.refresh();
    const canvas = (pane) =>
      browser.$(`[data-explorer-pane="${pane}"] .canvas`);
    const snapshot = (pane) =>
      browser.execute((pane) => {
        const element = document.querySelector(
          `[data-explorer-pane="${pane}"] .canvas`,
        );
        return {
          top: element.scrollTop,
          ids: [...element.querySelectorAll(".tile.selected")].map(
            (tile) => tile.dataset.assetId,
          ),
        };
      }, pane);

    async function selectAtEnd(pane, name) {
      let id;
      await browser.waitUntil(
        async () => {
          id = await browser.execute(
            (pane, name) => {
              const element = document.querySelector(
                `[data-explorer-pane="${pane}"] .canvas`,
              );
              element.scrollTop = element.scrollHeight;
              return [...element.querySelectorAll("[data-asset-id]")].find(
                (tile) => tile.querySelector(".filename")?.textContent === name,
              )?.dataset.assetId;
            },
            pane,
            name,
          );
          return !!id;
        },
        { timeout: 20000, timeoutMsg: `Did not scroll to ${name}` },
      );
      await canvas(pane).$(`[data-asset-id="${id}"]`).click();
      await browser.waitUntil(async () =>
        (await snapshot(pane)).ids.includes(id),
      );
      return snapshot(pane);
    }

    await canvas("secondary").$(".tile").waitForDisplayed();
    const secondary = await selectAtEnd("secondary", "50 Studio 50.svg");
    await canvas("primary").$(".tile").waitForDisplayed();
    const primary = await selectAtEnd("primary", "99 Studio 99.svg");
    assert.ok(
      primary.top > 10_000,
      `expected to reach a later page: ${primary.top}`,
    );
    assert.equal(primary.ids.length, 1);
    await browser.saveScreenshot(join(run, "before-leaving.png"));

    await tree(browser).$("button*=Child").click();
    await browser.waitUntil(
      async () =>
        (await browser.$(".location-title strong").getText()) === "Child",
    );
    const child = await selectAtEnd("primary", "50 Studio 50.svg");
    await browser.keys(["Alt", "ArrowLeft"]);
    await browser.waitUntil(
      async () =>
        (await browser.$(".location-title strong").getText()) === "Primary",
    );
    async function expectVisit(expected) {
      await browser.waitUntil(
        async () => {
          const current = await snapshot("primary");
          return (
            Math.abs(current.top - expected.top) <= 1 &&
            current.ids.join() === expected.ids.join()
          );
        },
        { timeoutMsg: `Did not restore ${JSON.stringify(expected)}` },
      );
      assert.deepEqual(await snapshot("secondary"), secondary);
    }
    await expectVisit(primary);
    await browser.saveScreenshot(join(run, "back.png"));
    await browser.$('[aria-label="次の場所に進む"]').click();
    await expectVisit(child);
    await browser.saveScreenshot(join(run, "forward.png"));
    check(
      "戻る・進むでページをまたいだ選択と位置が戻り、別の一覧はそのままになる",
    );

    await tree(browser).$("button*=Child").click();
    await expectVisit({ top: 0, ids: [] });
    check("同じ場所をサイドバーから開き直すと先頭になる");
  },
);
