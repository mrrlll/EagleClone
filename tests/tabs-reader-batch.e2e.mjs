import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { Key } from "webdriverio";
import { outlinedPdf, studies, withApp } from "./support/app.mjs";
import { nativeConfirm } from "./support/native-confirm.mjs";
import { clearAndType, menuItem } from "./support/ui.mjs";

const image = "01 Studio 1.svg";
const pdf = "05 Search.pdf";
const video = "06 Motion.mp4";
function answerBatchConfirmation(answer) {
  return nativeConfirm({
    title: "新しいファイルタブを開く",
    message: /6\s*件のファイルを新しいタブで開きます/,
    button: answer === "accept" ? /^開く$/ : /^キャンセル$/,
  });
}
const ordered = [
  image,
  "02 Alpha.txt",
  "03 Beta.txt",
  "04 Gamma.txt",
  pdf,
  video,
];

await withApp(
  "tabs-reader-batch",
  {
    build: (folder) =>
      new Map([
        ...studies(folder, 1),
        ...ordered
          .slice(1, 4)
          .map((name) => [join(folder, name), Buffer.from(name)]),
        [join(folder, pdf), outlinedPdf(true)],
        [
          join(folder, video),
          execFileSync(
            "ffmpeg",
            [
              "-hide_banner",
              "-loglevel",
              "error",
              "-f",
              "lavfi",
              "-i",
              "color=c=blue:s=160x90:r=10:d=15",
              "-c:v",
              "libx264",
              "-pix_fmt",
              "yuv420p",
              "-movflags",
              "frag_keyframe+empty_moov",
              "-f",
              "mp4",
              "pipe:1",
            ],
            { windowsHide: true },
          ),
        ],
      ]),
  },
  async ({ browser, check, ipc }) => {
    const prefs = await ipc("get_settings");
    await ipc("save_settings", {
      settings: {
        ...prefs,
        paneLayout: "four",
        explorerPosition: "top",
        general: { ...prefs.general, readerTabs: true },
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
    const tab = (name) =>
      bar().$(`.//button[@role="tab" and @title=${JSON.stringify(name)}]`);
    const names = () =>
      bar()
        .$$('[role="tab"]')
        .map((element) => element.getAttribute("title"));
    const activePanel = ".reader-tab-panels > [role=tabpanel]:not([inert])";
    const shown = (selector) => browser.$(`${activePanel} ${selector}`);
    const panels = () => browser.$$(".reader-tab-panels > [role=tabpanel]");
    const wait = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 12000, timeoutMsg });
    async function ctrlClick(name) {
      try {
        await browser.action("key").down(Key.Control).perform(true);
        await tile(name).click();
      } finally {
        await browser.releaseActions();
      }
    }
    async function openSelection(name) {
      await tile(name).click({ button: "right" });
      const open = await menuItem(browser, "新しいタブで開く");
      await open.waitForEnabled();
      await open.click();
    }

    await bar().waitForDisplayed();
    await tile(image).waitForDisplayed();
    await tile(image).click();
    for (const name of ordered.slice(1)) await ctrlClick(name);
    for (const name of ordered)
      assert.equal(
        await tile(name).getAttribute("aria-selected"),
        "true",
        name,
      );
    await openSelection(video);
    await wait(
      async () => (await bar().getAttribute("aria-busy")) === "true",
      "6件の確定前にリーダー列が処理中になる",
    );
    await answerBatchConfirmation("cancel");
    await wait(
      async () => (await bar().getAttribute("aria-busy")) === "false",
      "確認取消の完了",
    );
    assert.deepEqual(await names(), []);
    assert.equal((await panels()).length, 0);
    check(
      "Ctrl+左で6件を複数選択し、確認を取り消すとファイルタブもリーダーも作らない",
    );

    await ctrlClick(video);
    assert.equal(await tile(video).getAttribute("aria-selected"), "false");
    await openSelection(pdf);
    await tab(pdf).waitForDisplayed();
    await shown(".pdf-reader .textLayer span").waitForExist({ timeout: 15000 });
    assert.deepEqual(await names(), ordered.slice(0, 5));
    assert.equal(
      (await panels()).length,
      1,
      "初めて前面になったリーダーだけをマウント",
    );
    check("未追加5件は確認なしで選択順に追加し、前面のPDFだけを読み込む");

    const search = () => shown('[aria-label="PDF内を検索"]');
    await browser.keys(["Control", "f"]);
    await clearAndType(browser, search(), "Second");
    await shown(".textLayer .highlight").waitForExist();
    await ctrlClick(video);
    await openSelection(video);
    await tab(video).waitForDisplayed();
    await shown("video").waitForDisplayed();
    assert.deepEqual(await names(), ordered);
    assert.equal((await panels()).length, 2);
    const videoState = () =>
      browser.execute(() => {
        const player = document.querySelector(".reader-tab-panels video");
        return (
          player && {
            paused: player.paused,
            time: player.currentTime,
            ready: player.readyState,
          }
        );
      });
    await wait(async () => (await videoState())?.ready >= 2, "動画をデコード");
    if ((await videoState()).paused) {
      await browser.execute(
        (stage) => stage.focus(),
        await shown(".video-stage"),
      );
      await browser.keys(Key.Space);
    }
    await wait(async () => (await videoState())?.time > 0.3, "動画の再生開始");
    await tab(image).click();
    await shown("img").waitForDisplayed();
    assert.equal((await panels()).length, 3);
    await wait(
      async () => (await videoState())?.paused,
      "非表示になった動画を一時停止",
    );
    await tab(pdf).click();
    await search().waitForDisplayed();
    await wait(
      async () => (await search().getValue()) === "Second",
      "PDF検索語の保持",
    );
    await shown(".textLayer .highlight").waitForExist();
    check(
      "既存5件は確認件数に入らず、新規動画だけを追加。画像・動画をメニューから開き、非表示動画は停止し、PDFの検索を保持",
    );

    await tab(pdf).click({ button: "right" });
    await (await menuItem(browser, "すべてのタブを閉じる")).click();
    await tab(pdf).waitForExist({ reverse: true });
    assert.deepEqual(await names(), []);
    await tile(image).click();
    await browser.keys(["Control", "a"]);
    await openSelection(video);
    await answerBatchConfirmation("accept");
    await tab(video).waitForDisplayed();
    await shown("video").waitForDisplayed();
    assert.deepEqual(await names(), ordered);
    assert.equal((await panels()).length, 1);
    check(
      "6件の確認で開くを選ぶと全件を追加し、最初は前面の動画だけを読み込む",
    );
  },
);
