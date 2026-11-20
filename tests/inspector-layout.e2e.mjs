import assert from "node:assert/strict";
import { studies, withApp } from "./support/app.mjs";

await withApp(
  "inspector-layout",
  { port: 4523, build: (folder) => studies(folder, 4) },
  async (app) => {
    const { browser } = app;
    await app.waitTiles(4);
    await browser.$(".tile").click();
    await browser.$('[data-inspector-section="note"] summary').click();
    assert.equal(
      await browser.$('[data-inspector-section="note"]').getProperty("open"),
      false,
    );
    await browser.$('[aria-label="表示する項目"]').click();
    await browser.$('[aria-label="メモを上へ"]').click();
    await browser.$("button=保存").click();
    await browser.$(".inspector-layout-dialog").waitForExist({ reverse: true });
    assert.ok(
      (await app.ipc("get_settings")).inspector.order.indexOf("note") <
        (await app.ipc("get_settings")).inspector.order.indexOf("folders"),
    );
    app.check("inspector section order is saved");
    await browser.waitUntil(
      async () =>
        JSON.parse(
          (await app.ipc("ui_state", { key: "inspector_expanded" })) ?? "{}",
        ).note === false,
    );
    const restarted = await app.restart();
    await restarted.$(".tile").click();
    await restarted.waitUntil(
      async () =>
        !(await restarted
          .$('[data-inspector-section="note"]')
          .getProperty("open")),
    );
    await restarted.keys("m");
    await restarted.waitUntil(() =>
      restarted.execute(
        () => document.activeElement?.getAttribute("aria-label") === "メモ",
      ),
    );
    await restarted.keys("Escape");
    assert.equal(
      await restarted.execute(() =>
        document.activeElement?.classList.contains("canvas"),
      ),
      true,
    );
    await restarted.keys("t");
    await restarted.$('[aria-label="タグを検索"]').waitForDisplayed();
    await restarted.keys("Escape");
    app.check("section disclosure survives restart and keyboard moves focus");
    await restarted.setWindowSize(1000, 850);
    await restarted.waitUntil(() =>
      restarted.execute(() =>
        document.querySelector(".app").hasAttribute("data-inspector-drawer"),
      ),
    );
    const width = () =>
      restarted.execute(
        () =>
          document.querySelector(".app > main").getBoundingClientRect().width,
      );
    const toggle = restarted.$('[aria-label="情報パネルを切り替え"]');
    if ((await toggle.getAttribute("aria-pressed")) === "true")
      await toggle.click();
    const before = await width();
    await toggle.click();
    await restarted.$(".inspector").waitForDisplayed();
    assert.equal(await width(), before);
    await restarted.keys(["Control", "i"]);
    await restarted.$(".inspector").waitForDisplayed({ reverse: true });
    assert.equal(await width(), before);
    app.check("drawer and Ctrl+I leave the narrow library width unchanged");
  },
);
