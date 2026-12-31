import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fixture, withApp } from "./support/app.mjs";
import { menuItem } from "./support/ui.mjs";

const audio = "Silent playback.wav";
const outside = "Unregistered playback.wav";
const book = "Trial.xlsx";

// A silent, 30-second PCM fixture so the real shared player can run.
function silentWav() {
  const rate = 8000;
  const bytes = Buffer.alloc(44 + 30 * rate * 2);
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
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

await withApp(
  "tabs-reader-media",
  {
    build: async (folder) =>
      new Map([
        [join(folder, audio), silentWav()],
        [join(folder, book), await fixture("excel-formulas.xlsx")],
      ]),
  },
  async ({ browser, check, ipc, run }) => {
    const settings = await ipc("get_settings");
    await ipc("save_settings", {
      settings: {
        ...settings,
        paneLayout: "four",
        explorerPosition: "top",
        general: { ...settings.general, readerTabs: true },
      },
    });
    await browser.setWindowSize(1440, 1000);
    await browser.refresh();

    const bar = () => browser.$('[aria-label="ファイルビューアーのタブ"]');
    const tab = (name) =>
      bar().$(`.//button[@role="tab" and @title=${JSON.stringify(name)}]`);
    const shown = (selector) =>
      browser.$(`.reader-tab-panels [role=tabpanel]:not([inert]) ${selector}`);
    const wait = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 10000, timeoutMsg });
    const assets = async () =>
      (await ipc("search_assets", { request: {} })).items;
    async function openInTab(name) {
      const asset = (await assets()).find((asset) => asset.name === name);
      assert.ok(asset, name);
      const tile = browser.$(`[data-asset-id="${asset.id}"]`);
      await tile.waitForDisplayed();
      await tile.click({ button: "right" });
      const item = await menuItem(browser, "新しいタブで開く");
      await item.waitForEnabled();
      await item.click();
      await tab(name).waitForDisplayed();
    }
    const playback = () =>
      browser.execute(() => {
        const playing = document.querySelector(".audio-player audio");
        return playing
          ? { paused: playing.paused, time: playing.currentTime }
          : null;
      });
    async function waitCell(cell, value) {
      await wait(
        async () =>
          (await shown(`.sheet-view [data-cell="${cell}"]`).getText()) ===
          value,
        `表の ${cell} = ${value}`,
      );
    }
    const sheet = (name) => shown(".sheet-tabs").$("button=" + name);

    await bar().waitForDisplayed();
    await openInTab(audio);
    const play = () => shown('.reader-audio-artwork [aria-label="再生"]');
    await play().waitForDisplayed();
    assert.ok(
      (await playback())?.paused ?? true,
      "音声タブを開くだけでは再生しない",
    );
    assert.equal(await shown("audio").isExisting(), false);
    await play().click();
    await wait(
      async () => (await playback())?.time > 0.2,
      "共通下部プレイヤーで再生",
    );
    const beforeClose = (await playback()).time;
    await bar().$('[aria-label="Silent playback.wav を閉じる"]').click();
    await tab(audio).waitForExist({ reverse: true });
    await wait(async () => {
      const current = await playback();
      return current && !current.paused && current.time > beforeClose + 0.2;
    }, "音声タブを閉じても共通プレイヤーの再生は続く");
    await browser.$('.audio-player [aria-label="一時停止"]').click();
    await wait(
      async () => (await playback())?.paused,
      "共通プレイヤーを一時停止",
    );
    check(
      "登録済み音声はタブを開くだけでは再生せず、共通プレイヤーで再生するとタブを閉じても続く",
    );

    if (!(await assets()).some(({ name }) => name === book)) {
      await browser.$('[aria-label="プラグイン"]').click();
      await browser.$("button=プラグインセンター").click();
      const dialog = browser.$(".plugin-center");
      await dialog.waitForDisplayed();
      await dialog.$('[aria-label="CSV・Excelを有効にする"]').click();
      await browser.waitUntil(
        async () => (await assets()).some(({ name }) => name === book),
        { timeout: 30000, timeoutMsg: "表ファイルの登録" },
      );
      await browser.keys("Escape");
      await dialog.waitForExist({ reverse: true });
    }
    await openInTab(book);
    await shown(".sheet-scroller").waitForDisplayed();
    await sheet("集計").click();
    await waitCell("A1", "3260");
    await sheet("売上").click();
    await waitCell("A2", "りんご");
    const focusSheet = async () => {
      const input = shown(".sheet-input");
      await input.waitForExist();
      await browser.execute((element) => element.focus(), await input);
    };
    await focusSheet();
    await browser.keys(["Control", "Home"]);
    for (const key of ["ArrowDown", "ArrowRight", "ArrowRight"])
      await browser.keys(key);
    assert.equal(await shown(".sheet-name-box").getText(), "C2");
    await browser.keys("F2");
    const edit = shown(".sheet-input.editing");
    await edit.waitForDisplayed();
    await browser.keys(["Control", "a"]);
    await browser.keys("100");
    await browser.keys("Enter");
    await waitCell("C2", "100");
    await sheet("集計").click();
    await waitCell("A1", "14900");
    await openInTab(audio);
    await play().waitForDisplayed();
    await tab(book).click();
    await waitCell("A1", "14900");
    await sheet("売上").click();
    await waitCell("C2", "100");
    await focusSheet();
    await browser.keys(["Control", "z"]);
    await waitCell("C2", "3");
    await sheet("集計").click();
    await waitCell("A1", "3260");
    check(
      "Excelの試算とシートを別のファイルタブを経由しても維持し、Undoで戻せる",
    );

    const originalIds = (await assets()).map(({ id }) => id).sort();
    const externalPath = join(run, outside);
    const bytes = silentWav();
    await writeFile(externalPath, bytes);
    const position = await browser.execute(
      (strip) => {
        const box = strip.getBoundingClientRect();
        return {
          x: Math.round((box.left + box.width / 2) * devicePixelRatio),
          y: Math.round((box.top + box.height / 2) * devicePixelRatio),
        };
      },
      await bar(),
    );
    await ipc("plugin:event|emit", {
      event: "tauri://drag-drop",
      payload: { position, paths: [externalPath] },
    });
    await tab(outside).waitForDisplayed();
    await play().waitForDisplayed();
    assert.equal((await playback()).paused, true);
    await play().click();
    await wait(
      async () =>
        (await browser.$(".audio-title").getText()) === outside &&
        (await playback())?.time > 0.2,
      "未登録音声を共通プレイヤーで再生",
    );
    const outsideTime = (await playback()).time;
    await bar().$('[aria-label="Unregistered playback.wav を閉じる"]').click();
    await tab(outside).waitForExist({ reverse: true });
    await wait(async () => {
      const current = await playback();
      return current && !current.paused && current.time > outsideTime + 0.2;
    }, "未登録音声はタブを閉じても再生が進む");
    assert.deepEqual((await assets()).map(({ id }) => id).sort(), originalIds);
    assert.deepEqual(await readFile(externalPath), bytes);
    await browser.$('.audio-player [aria-label="一時停止"]').click();
    check(
      "未登録音声は原本を登録せずに再生し、タブを閉じた後も共通プレイヤーで進む",
    );
  },
);
