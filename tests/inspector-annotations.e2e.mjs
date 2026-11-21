import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { studies, withApp } from "./support/app.mjs";

await withApp(
  "inspector-annotations",
  { port: 4524, build: (folder) => studies(folder, 3) },
  async (app) => {
    const { browser, ipc } = app;
    await app.waitTiles(3);
    const assetId = await browser.$(".tile").getAttribute("data-asset-id");
    const page = await ipc("annotation_layers", { assetId, offset: 0 });
    const info = await ipc("preview_info", { id: assetId, animate: false });
    await ipc("save_annotation_layer", {
      acceptSourceChange: false,
      layer: {
        id: randomUUID(),
        asset_id: assetId,
        name: "インスペクタ試験",
        revision: 0,
        source_token: page.current_token,
        current_token: page.current_token,
        width: info.width,
        height: info.height,
        stale: false,
        shapes: [
          {
            id: randomUUID(),
            color: "#E5484D",
            thickness: 3,
            geometry: { kind: "label", x: 0.25, y: 0.3, text: "春の配色" },
          },
        ],
      },
    });
    await app.search("春の配色");
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    await browser.$(".tile").click();
    const item = browser.$(
      '[data-inspector-section="annotations"] button.inspector-match',
    );
    await item.waitForDisplayed();
    assert.match(await item.getText(), /春の配色/);
    await item.click();
    const focused = browser.$('.annotation-items button[aria-pressed="true"]');
    await focused.waitForDisplayed();
    assert.match(await focused.getText(), /春の配色/);
    app.check(
      "matching annotation label opens the annotation layer and selects the shape",
    );
  },
);
