import assert from "node:assert/strict";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";
import { contextMenu, menuItem, tree } from "./support/ui.mjs";

/** A mono 16-bit WAV of silence. */
function wav(seconds) {
  const rate = 8000;
  const samples = Math.round(seconds * rate);
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}

await withApp(
  "list-columns",
  {
    build: (root) =>
      new Map([
        [join(root, "Audio", "Short.wav"), wav(2)],
        [join(root, "Audio", "Long.wav"), wav(5)],
        ...studies(join(root, "Pictures"), 3),
      ]),
  },
  async ({ browser, ipc, run, check }) => {
    await browser.setWindowSize(1440, 860);
    const header = () => browser.$(".asset-list-header");
    const headers = () =>
      browser.execute(() =>
        [
          ...document.querySelectorAll(
            ".asset-list-header [role=columnheader]",
          ),
        ].map((cell) => cell.textContent.replace(/[↑↓]/g, "").trim()),
      );
    async function waitHeaders(expected) {
      await browser.waitUntil(
        async () => (await headers()).join() === expected.join(),
        { timeoutMsg: `headers: ${(await headers()).join()}` },
      );
    }
    async function open(folder, count) {
      await tree(browser).$(`button*=${folder}`).click();
      await browser.waitUntil(
        async () =>
          (await browser.$(".location-title strong").getText()) === folder &&
          (await browser.$$(".tile.asset-list")).length === count,
        { timeout: 20000, timeoutMsg: `Did not open ${folder}` },
      );
    }
    async function toggle(label) {
      await header().click({ button: "right" });
      await (await menuItem(browser, label)).click();
      await contextMenu(browser).waitForDisplayed({ reverse: true });
    }

    await browser.$(".tile").waitForDisplayed({ timeout: 20000 });
    for (const asset of (await ipc("search_assets", { request: {} })).items)
      if (asset.name === "02 Studio 2.svg")
        await ipc("update_metadata", {
          ...asset,
          tags: "sketch,blue",
          rating: 4,
        });
    await browser.refresh();
    await browser.$(".tile").waitForDisplayed({ timeout: 20000 });
    await browser.$('[aria-label="表示と並べ替え"]').click();
    await browser.$('[aria-label="リスト"]').click();
    await browser.$('[aria-label="表示と並べ替え"]').click();
    await header().waitForDisplayed();
    await browser.waitUntil(async () => (await headers()).includes("長さ"), {
      timeoutMsg: "No 長さ beside 解像度 for pictures and sound together",
    });
    await browser.saveScreenshot(join(run, "mixed.png"));
    await tree(browser).$("button*=Studio Studies").click();
    await tree(browser).$("button*=Audio").waitForDisplayed();

    await open("Audio", 2);
    await waitHeaders(["名前", "長さ", "拡張子", "ファイルサイズ", "追加日"]);
    await browser.waitUntil(
      async () =>
        (await browser.$$(".list-duration").map((cell) => cell.getText()))
          .sort()
          .join() === "0:02,0:05",
      { timeout: 20000, timeoutMsg: "No durations in the list" },
    );
    await browser.saveScreenshot(join(run, "audio.png"));
    await open("Pictures", 3);
    await waitHeaders(["名前", "解像度", "拡張子", "ファイルサイズ", "追加日"]);
    assert.equal(await browser.$(".list-dimensions").getText(), "320 × 440");
    check("音声のフォルダは「長さ」、画像のフォルダは「解像度」を出す");

    await header().click({ button: "right" });
    await contextMenu(browser).waitForDisplayed();
    const items = await browser.execute(() =>
      [
        ...document.querySelectorAll(
          ".catalog-context-menu button[role=menuitemcheckbox]",
        ),
      ].map((item) => [
        item.querySelector(".context-label").textContent,
        item.getAttribute("aria-checked"),
      ]),
    );
    assert.deepEqual(items, [
      ["解像度", "true"],
      ["長さ", "false"],
      ["種類", "false"],
      ["拡張子", "true"],
      ["ファイルサイズ", "true"],
      ["評価", "false"],
      ["タグ", "false"],
      ["フォルダ", "false"],
      ["更新日時", "false"],
      ["追加日", "true"],
    ]);
    await browser.keys("Escape");
    await toggle("評価");
    await toggle("フォルダ");
    await toggle("更新日時");
    await toggle("拡張子");
    await waitHeaders([
      "名前",
      "解像度",
      "ファイルサイズ",
      "評価",
      "フォルダ",
      "更新日時",
      "追加日",
    ]);
    assert.equal(await browser.$(".list-folder").getText(), "Pictures");
    assert.deepEqual(
      await browser.execute(() =>
        [...document.querySelectorAll(".tile.asset-list")].map((row) => [
          row.querySelector(".filename").textContent,
          row.querySelector(".list-rating").textContent,
        ]),
      ),
      [
        ["01 Studio 1.svg", "—"],
        ["02 Studio 2.svg", "★★★★"],
        ["03 Studio 3.svg", "—"],
      ],
    );
    assert.ok((await browser.$(".list-modified").getText()).includes("/"));
    await toggle("タグ");
    await browser.waitUntil(async () =>
      (await browser.$$(".list-tags").map((cell) => cell.getText())).includes(
        "sketch、blue",
      ),
    );
    await toggle("タグ");
    await header().$("button*=評価").click();
    await browser.waitUntil(async () =>
      (await header().$('[data-column="rating"]').getText()).includes("↑"),
    );
    check("見出しの右クリックで列を選び、評価で並べ替えられる");

    const width = () =>
      browser.execute(
        () =>
          document
            .querySelector('.asset-list-header [data-column="size"]')
            .getBoundingClientRect().width,
      );
    const cellWidth = () =>
      browser.execute(
        () =>
          document
            .querySelector(".tile.asset-list .list-size")
            .getBoundingClientRect().width,
      );
    const before = await width();
    const handle = await header().$('[data-column="size"] .column-resize');
    await browser
      .action("pointer")
      .move({ origin: handle })
      .down()
      .move({ origin: "pointer", x: 30, y: 0, duration: 100 })
      .move({ origin: "pointer", x: 30, y: 0, duration: 100 })
      .up()
      .perform();
    await browser.waitUntil(
      async () => Math.abs((await width()) - before - 60) <= 2,
      {
        timeoutMsg: `width ${await width()} after ${before}`,
      },
    );
    assert.ok(Math.abs((await cellWidth()) - (await width())) <= 1);
    await browser.saveScreenshot(join(run, "columns.png"));
    check("列の境目をドラッグして幅を変えると、行の列も同じ幅になる");

    await browser.waitUntil(async () => {
      const saved = JSON.parse(
        (await ipc("ui_state", { key: "explorers" })) ?? "{}",
      );
      return (
        saved.panes?.[0]?.display?.listColumns?.widths?.size ===
        Math.round(before + 60)
      );
    });
    await browser.refresh();
    await header().waitForDisplayed({ timeout: 20000 });
    await waitHeaders([
      "名前",
      "解像度",
      "ファイルサイズ",
      "評価",
      "フォルダ",
      "更新日時",
      "追加日",
    ]);
    assert.ok(Math.abs((await width()) - before - 60) <= 2);
    await open("Audio", 2);
    await waitHeaders([
      "名前",
      "長さ",
      "ファイルサイズ",
      "評価",
      "フォルダ",
      "更新日時",
      "追加日",
    ]);
    check(
      "選んだ列と幅は再読み込みのあとも残り、解像度と長さはファイルに合わせる",
    );

    await header().click({ button: "right" });
    await (await menuItem(browser, "列を元に戻す")).click();
    await waitHeaders(["名前", "長さ", "拡張子", "ファイルサイズ", "追加日"]);
    check("「列を元に戻す」で最初の列に戻る");
  },
);
