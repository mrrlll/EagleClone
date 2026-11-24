import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

await withApp(
  "subfolder-size-after",
  {
    port: 4591,
    build: async (root) => {
      await mkdir(join(root, "Long folder name"));
      await mkdir(join(root, "Empty"));
      return studies(root, 4);
    },
  },
  async ({ browser, ipc, run, check }) => {
    await browser.setWindowSize(1440, 900);
    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Studio Studies")
      .click();
    const pane = (id) => browser.$(`[data-explorer-pane="${id}"]`);
    const card = (id = "primary") => pane(id).$(".subfolder-card");
    const slider = () => browser.$('[aria-label="サムネイルサイズ"]');
    await card().waitForDisplayed();
    await pane("primary").$(".tile").waitForDisplayed();
    async function setSize(size) {
      await browser.execute((size) => {
        const input = document.querySelector('[aria-label="サムネイルサイズ"]');
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set.call(input, String(size));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, size);
      await browser.waitUntil(
        async () => Number(await slider().getValue()) === size,
      );
    }
    const widths = [];
    for (const size of [100, 170, 280]) {
      await setSize(size);
      widths.push([
        await card().getSize("width"),
        await pane("primary").$(".tile").getSize("width"),
      ]);
      await browser.saveScreenshot(join(run, `${size}.png`));
    }
    for (let i = 1; i < widths.length; i++) {
      assert.ok(widths[i][0] > widths[i - 1][0], `folder widths: ${widths}`);
      assert.ok(widths[i][1] > widths[i - 1][1], `tile widths: ${widths}`);
    }
    await setSize(100);
    await pane("primary").$(".canvas").click();
    await browser.keys(["Control", "Shift", "n"]);
    const input = pane("primary").$(".subfolder-card--editing input");
    await input.waitForDisplayed();
    assert.ok((await input.getSize("width")) > 50);
    await browser.keys("Escape");
    check(
      "サイズ変更でカードとタイルの幅が同じ向きに変わり、最小サイズでも名前を編集できる",
    );

    const [source] = await ipc("sources");
    await ipc("save_ui_state", {
      key: "explorers",
      value: JSON.stringify({
        panes: [
          {
            id: "primary",
            location: { libraryView: "all", source: source.path },
            display: { view: "grid", size: 100 },
          },
          {
            id: "secondary",
            location: { libraryView: "all", source: source.path },
            display: { view: "grid", size: 280 },
          },
        ],
        split: { direction: "row", share: 50 },
        activePaneId: "primary",
      }),
    });
    await browser.refresh();
    await card("secondary").waitForDisplayed();
    const primaryWidth = await card().getSize("width");
    const secondaryWidth = await card("secondary").getSize("width");
    assert.ok(
      secondaryWidth > primaryWidth,
      `${primaryWidth} vs ${secondaryWidth}`,
    );
    await pane("primary").$(".canvas").click();
    await setSize(170);
    assert.equal(await card("secondary").getSize("width"), secondaryWidth);
    assert.ok((await card().getSize("width")) > primaryWidth);
    await browser.execute(() => {
      document
        .querySelector('[data-explorer-pane="primary"] .canvas')
        .dispatchEvent(
          new WheelEvent("wheel", {
            ctrlKey: true,
            deltaY: -100,
            bubbles: true,
            cancelable: true,
          }),
        );
    });
    await browser.waitUntil(
      async () => Number(await slider().getValue()) > 170,
    );
    assert.equal(await card("secondary").getSize("width"), secondaryWidth);
    check("分割した一覧ごとにサイズが独立する");
  },
);
