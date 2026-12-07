import assert from "node:assert/strict";
import { join } from "node:path";
import { withApp } from "./support/app.mjs";
import { clearAndType, waitTileNames } from "./support/ui.mjs";

const primary = "夕焼け-001.svg";
const phrase = "夜景 街灯.svg";
const svg = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#e85e53"/></svg>',
);

await withApp(
  "explorer-search",
  {
    build: (root) =>
      new Map([
        [join(root, "海岸-夕焼け.svg"), svg],
        [join(root, "Child", primary), svg],
        [join(root, "Child", phrase), svg],
        [join(root, "Child", "街灯-夜景.svg"), svg],
      ]),
  },
  async ({ browser, run, check }) => {
    await browser.setWindowSize(1280, 800);
    const search = () => browser.$('[aria-label="画像を検索"]');
    const enter = (value) => clearAndType(browser, search(), value);
    for (const query of ["夕焼け 001", "001　夕焼け"]) {
      await enter(query);
      await waitTileNames(browser, [primary], query);
    }
    await browser.$(".tile").click();
    await browser.$(".inspector-match mark").waitForDisplayed();
    assert.deepEqual(
      await browser.$$(".inspector-match mark").map((mark) => mark.getText()),
      ["夕焼け", "001"],
    );
    await browser.saveScreenshot(join(run, "and-terms.png"));
    await enter('"夜景 街灯"');
    await waitTileNames(browser, [phrase], "quoted phrase");
    check(
      "空白と全角空白はAND検索になり、引用符の中は句として扱い、一致した語を強調する",
    );

    await browser
      .$('[aria-label="参照フォルダ"]')
      .$("button*=Studio Studies")
      .click();
    await enter("夕焼け");
    await waitTileNames(browser, ["海岸-夕焼け.svg"], "direct search");
    const scopeOffer = browser.$(".folder-search-scope button");
    await scopeOffer.waitForDisplayed();
    assert.equal(await scopeOffer.getText(), "サブフォルダも探す（2 件）");
    await enter("存在しない名前");
    await browser
      .$(".empty")
      .$("p=サブフォルダにも一致するファイルはありません。")
      .waitForDisplayed();
    await enter("夕焼け 001");
    const recursive = browser.$(".empty").$("button*=サブフォルダも探す");
    await recursive.waitForDisplayed();
    assert.equal(await recursive.getText(), "サブフォルダも探す（1 件）");
    await browser.saveScreenshot(join(run, "recursive-search-offer.png"));
    await recursive.click();
    await waitTileNames(browser, [primary], "recursive search");
    await browser.saveScreenshot(join(run, "recursive-search-results.png"));
    check("直下に結果がないときも、範囲を配下へ広げて同じ条件で検索できる");
  },
);
