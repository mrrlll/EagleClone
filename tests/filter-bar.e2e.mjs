import { withApp } from "./support/app.mjs";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Filter bar and continuous scrolling in an isolated real WebView2 app, using
// generated files only.
import { tileNames, waitTileNames } from "./support/ui.mjs";

await withApp(
  "filter-bar",
  { register: false },
  async ({ browser, run, ipc, check }) => {
    const posters = join(run, "Posters");
    const many = join(run, "Many");
    await mkdir(posters);
    await mkdir(many);
    const svg = (width, height) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#7d8f8a"/></svg>`;
    for (const [name, width, height] of [
      ["Poster wide", 400, 200],
      ["Poster tall", 200, 400],
      ["Poster square", 300, 300],
      ["Sketch wide", 400, 200],
      ["Sketch tall", 200, 400],
      ["Sketch square", 300, 300],
    ])
      await writeFile(join(posters, `${name}.svg`), svg(width, height));
    // More than two 256-file pages, named to sort after the posters.
    const manyCount = 600;
    for (let i = 0; i < manyCount; i++)
      await writeFile(
        join(many, `zz ${String(i).padStart(4, "0")}.svg`),
        svg(40, 40),
      );
    const lastName = `zz ${String(manyCount - 1).padStart(4, "0")}.svg`;
    async function pill(label) {
      for (const button of await browser.$$(
        ".filter-pill > button[aria-haspopup]",
      ))
        if ((await button.$("span:last-of-type").getText()) === label)
          return button;
      throw Error(`no filter pill ${label}`);
    }
    await browser.setWindowSize(1440, 900);
    await browser.waitUntil(
      () => browser.execute(() => !!window.__TAURI_INTERNALS__?.invoke),
      { timeout: 15000 },
    );
    await ipc("register_sources", { paths: [posters] });
    await browser.waitUntil(
      async () => (await ipc("search_assets", { request: {} })).total === 6,
      { timeout: 30000 },
    );
    for (const asset of (await ipc("search_assets", { request: {} })).items)
      await ipc("update_metadata", {
        ...asset,
        tags: asset.name.startsWith("Poster") ? "poster,print" : "sketch",
        rating: asset.name === "Poster square.svg" ? 4 : 0,
      });
    await browser.refresh();
    await browser.$(".sidebar-views").waitForDisplayed();
    await waitTileNames(
      browser,
      [
        "Poster square.svg",
        "Poster tall.svg",
        "Poster wide.svg",
        "Sketch square.svg",
        "Sketch tall.svg",
        "Sketch wide.svg",
      ],
      "initial list",
    );

    // Shape pill: opening it applies its default, changing the value refilters.
    await browser.$('[aria-label="絞り込み"]').click();
    await browser.$(".filter-bar").waitForDisplayed();
    for (const label of ["カラー", "評価"]) {
      await (await pill(label)).click();
      await browser.$(".filter-popover").waitForDisplayed();
      assert.equal((await browser.$$(".filter-pill.active")).length, 0);
      assert.equal((await tileNames(browser)).length, 6);
      await browser.saveScreenshot(join(run, `${label}-未選択.png`));
      await browser.keys("Escape");
      await browser.$(".filter-popover").waitForExist({ reverse: true });
      assert.equal((await browser.$$(".filter-pill.active")).length, 0);
    }
    await (await pill("カラー")).click();
    const swatch = browser.$(".color-swatches button");
    await swatch.click();
    assert.equal(await swatch.getAttribute("aria-pressed"), "true");
    await browser.keys("Escape");
    await browser.$('[aria-label="カラーの条件を外す"]').click();
    await (await pill("評価")).click();
    await browser
      .$('.filter-popover [aria-label="評価"]')
      .selectByAttribute("value", "3");
    await waitTileNames(browser, ["Poster square.svg"], "rating chosen");
    await browser.keys("Escape");
    await browser.$('[aria-label="評価の条件を外す"]').click();
    check("カラーと評価は値を選ぶまで一覧を絞り込まず、Esc で取り消せる");

    await (await pill("形")).click();
    await browser.$(".filter-popover").waitForDisplayed();
    await waitTileNames(
      browser,
      ["Poster wide.svg", "Sketch wide.svg"],
      "landscape",
    );
    await browser
      .$('.filter-popover [aria-label="条件の形状"]')
      .selectByAttribute("value", "portrait");
    await waitTileNames(
      browser,
      ["Poster tall.svg", "Sketch tall.svg"],
      "portrait",
    );
    assert.match(await (await pill("形")).getText(), /縦長/);
    await browser.keys("Escape");
    await browser.$(".filter-popover").waitForExist({ reverse: true });

    // Tag pill combines with the shape pill (AND).
    await (await pill("タグ")).click();
    await browser
      .$('.filter-popover [aria-label="条件のタグ"]')
      .setValue("poster");
    await browser.keys("Enter");
    await waitTileNames(browser, ["Poster tall.svg"], "portrait and poster");
    await browser.keys("Escape");
    assert.match(await (await pill("タグ")).getText(), /poster/);
    await browser.$('[aria-label="タグの条件を外す"]').click();
    await waitTileNames(
      browser,
      ["Poster tall.svg", "Sketch tall.svg"],
      "tag removed",
    );

    // Closing an incomplete condition removes it instead of leaving a dead pill.
    await (await pill("タグ")).click();
    await browser.$(".filter-popover").waitForDisplayed();
    await browser.keys("Escape");
    await browser.$(".filter-popover").waitForExist({ reverse: true });
    const activeLabels = await browser
      .$$(".filter-pill.active > button[aria-haspopup] > span")
      .map((e) => e.getText());
    assert.deepEqual(activeLabels, ["形"]);
    check(
      "shape and tag pills filter together, show their value, clear individually; incomplete pills are dropped",
    );

    // Save the bar's conditions as a smart folder.
    await browser.$("button=スマートフォルダとして保存").click();
    const dialog = await browser.$(".smart-dialog");
    await dialog.waitForDisplayed();
    assert.equal((await dialog.$$(".rule-row")).length, 1);
    assert.equal(
      await dialog.$('[aria-label="条件の項目"]').getValue(),
      "shape",
    );
    await dialog.$('[placeholder="スマートフォルダ名"]').setValue("縦長");
    await browser.waitUntil(
      async () =>
        (await dialog.$(".smart-count").getText()) === "一致するファイル 2 件",
    );
    await dialog.$("button=フォルダの作成").click();
    await dialog.waitForExist({ reverse: true });
    await browser.waitUntil(async () =>
      (
        await browser
          .$$(".smart-folders .collection-title")
          .map((e) => e.getText())
      ).includes("縦長"),
    );
    await browser.$("button=すべて解除").click();
    assert.equal((await browser.$$(".filter-pill.active")).length, 0);
    check("save the bar as a smart folder, clear all");

    // Continuous scrolling past the first 256 results.
    await ipc("register_sources", { paths: [many] });
    await browser.waitUntil(
      async () =>
        (await ipc("search_assets", { request: {} })).total === manyCount + 6,
      { timeout: 60000 },
    );
    await browser.$(".sidebar-views .nav-row").click();
    await browser.waitUntil(
      async () =>
        (await browser.$(".location-title small").getText()) ===
        String(manyCount + 6),
      { timeout: 15000 },
    );
    // Paging buttons are gone; more results load as the list scrolls.
    assert.equal(await browser.$$("button=次へ").length, 0);
    await browser.waitUntil(
      async () => {
        await browser.execute(() => {
          const canvas = document.querySelector(".canvas");
          canvas.scrollTop = canvas.scrollHeight;
        });
        return (await tileNames(browser)).includes(lastName);
      },
      {
        timeout: 30000,
        interval: 300,
        timeoutMsg: "scrolling to the bottom never reached the last file",
      },
    );
    check("scrolling loads further pages until the last file");

    // Keyboard: Ctrl+Home then Ctrl+End crosses every page.
    await browser.execute(() => {
      document.querySelector(".canvas").scrollTop = 0;
    });
    await (await browser.$$(".tile"))[0].click();
    await browser.keys(["Control", "End"]);
    await browser.waitUntil(
      () =>
        browser
          .execute(
            () =>
              document.activeElement?.querySelector(".filename")?.textContent,
          )
          .then((name) => name === lastName),
      { timeout: 15000, timeoutMsg: "Ctrl+End did not focus the last file" },
    );
    await browser.keys(["Control", "Home"]);
    await browser.waitUntil(() =>
      browser
        .execute(
          () => document.activeElement?.querySelector(".filename")?.textContent,
        )
        .then((name) => name === "Poster square.svg"),
    );
    check("Ctrl+End and Ctrl+Home move across loaded pages");
    await browser.saveScreenshot(join(run, "filter-bar.png"));
  },
);
