import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { Key } from "webdriverio";
import { outlinedPdf, withApp } from "./support/app.mjs";
import { menuItem, tree } from "./support/ui.mjs";

const alpha = "Alpha.pdf";
const beta = "Beta.pdf";
const legacyArrival = "Legacy arrival.pdf";
const tabArrival = "Tab arrival.pdf";
const archive = "Archive.pdf";

await withApp(
  "tabs-explorer-selection",
  {
    build: (folder) =>
      new Map([
        [join(folder, "Drafts", alpha), outlinedPdf()],
        [join(folder, "Drafts", beta), outlinedPdf()],
        [join(folder, "Archive", archive), outlinedPdf()],
      ]),
  },
  async (app) => {
    let { browser } = app;
    const { check, ipc, originals } = app;
    const pane = () => browser.$('[data-explorer-pane="primary"]');
    const row = (name) => tree(browser).$("button*=" + name);
    const active = () => pane().$('.explorer-tab-label[aria-selected="true"]');
    const tab = (name) =>
      pane().$(`.//button[@role="tab"][span=${JSON.stringify(name)}]`);
    const inventory = async () =>
      (await ipc("search_assets", { request: {} })).items;
    const known = new Map(
      (await inventory()).map((item) => [item.name, item.id]),
    );
    const tile = (name) => pane().$(`[data-asset-id="${known.get(name)}"]`);
    const wait = (test, timeoutMsg) =>
      browser.waitUntil(test, { timeout: 12000, timeoutMsg });
    const selected = (name) => tile(name).getAttribute("aria-selected");
    async function installCounter() {
      await browser.execute(() => {
        window.tabSelectionCalls = [];
        const url = window.__TAURI_INTERNALS__.convertFileSrc(
          "selection_summary",
          "ipc",
        );
        new PerformanceObserver((entries) => {
          for (const entry of entries.getEntries())
            if (entry.name === url)
              window.tabSelectionCalls.push(entry.startTime);
        }).observe({ type: "resource" });
      });
      await ipc("selection_summary", { selection: { kind: "ids", ids: [] } });
      await wait(
        () => browser.execute(() => window.tabSelectionCalls.length > 0),
        "集計の実IPCを計測できることを確認",
      );
    }
    async function assertStableCount(count) {
      const expected = `${count} 件を選択中`;
      const heading = () =>
        browser.$(`.//h2[normalize-space(.)=${JSON.stringify(expected)}]`);
      await heading().waitForDisplayed();
      // Observe without selection input while the real webview stays focused.
      const result = await browser.executeAsync((text, done) => {
        const start = window.tabSelectionCalls.length;
        let stable = true;
        const timer = setInterval(() => {
          stable &&= [...document.querySelectorAll(".inspector h2")].some(
            (heading) => heading.textContent.trim() === text,
          );
        }, 100);
        setTimeout(() => {
          clearInterval(timer);
          done({ stable, requests: window.tabSelectionCalls.length - start });
        }, 1800);
      }, expected);
      assert.equal(result.stable, true, "アイドル中に選択件数が落ちない");
      assert.ok(
        result.requests <= 1,
        `アイドル中の selection_summary 呼び出し: ${result.requests}`,
      );
      check(`選択 ${count} 件で1.8秒無操作の集計IPC: ${result.requests} 回`);
    }
    async function arrival(name, displayed = true) {
      await writeFile(join(originals, "Drafts", name), outlinedPdf());
      const job = await ipc("rescan");
      await wait(
        async () =>
          (await ipc("list_jobs")).find((item) => item.id === job)?.state ===
          "completed",
        `再走査: ${name}`,
      );
      const added = (await inventory()).find((item) => item.name === name);
      assert.ok(added);
      known.set(name, added.id);
      if (displayed) await tile(name).waitForDisplayed();
    }
    async function setTabs() {
      await browser.keys(["Control", ","]);
      const settings = browser.$(".settings-dialog");
      await settings.waitForDisplayed();
      await settings.$("button*=よく使う").click();
      await settings.$('.//label[span="一覧のタブを有効にする"]/input').click();
      await settings.$("button=変更を保存").click();
      await settings.waitForExist({ reverse: true });
    }
    async function moveFile(name, folder) {
      const plan = await ipc("plan_operation", {
        request: {
          kind: "move",
          asset_ids: [known.get(name)],
          directory: join(originals, folder),
        },
      });
      assert.equal(
        (await ipc("execute_operation", { id: plan.id })).state,
        "completed",
      );
    }

    await browser.setWindowSize(1440, 950);
    await installCounter();
    await row("Studio Studies").waitForDisplayed();
    await row("Studio Studies").click();
    await row("Drafts").click();
    assert.equal((await ipc("get_settings")).general.explorerTabs, false);
    await tile(alpha).click();
    await browser.keys(["Control", "a"]);
    await wait(
      async () =>
        (await selected(alpha)) === "true" && (await selected(beta)) === "true",
      "オフ時のCtrl+A",
    );
    await arrival(legacyArrival);
    await wait(
      async () => (await selected(legacyArrival)) === "true",
      "オフ時の従来の動的全選択",
    );
    check(
      "一覧タブ既定オフでCtrl+Aが機能し、従来どおり検索に入った新着も選択する",
    );

    // Select afresh so the transition has a known set of exactly three IDs.
    await tile(alpha).click();
    await browser.keys(["Control", "a"]);
    await setTabs();
    await active().waitForDisplayed();
    await assertStableCount(3);
    await row("Archive").click({ button: "right" });
    await (await menuItem(browser, "新しい一覧タブで開く")).click();
    await tile(archive).waitForDisplayed();
    assert.equal(await selected(archive), "false");
    const idleRequests = await browser.executeAsync((done) => {
      const start = window.tabSelectionCalls.length;
      setTimeout(() => done(window.tabSelectionCalls.length - start), 1800);
    });
    assert.ok(
      idleRequests <= 1,
      `選択のないタブでのアイドル集計: ${idleRequests}`,
    );
    check(`選択のない新規タブで1.8秒無操作の集計IPC: ${idleRequests} 回`);
    await tab("Drafts").click();
    await arrival(tabArrival);
    assert.equal(await selected(tabArrival), "false");
    await assertStableCount(3);
    check(
      "設定オンへ持ち越した全選択を元の3 IDに固定し、別タブと再走査を経ても件数を維持",
    );

    browser = await app.restart();
    await installCounter();
    await tile(tabArrival).waitForDisplayed();
    await assertStableCount(3);
    assert.equal(await selected(tabArrival), "false");
    try {
      await browser.action("key").down(Key.Control).perform(true);
      await tile(legacyArrival).click();
    } finally {
      await browser.releaseActions();
    }
    await assertStableCount(2);
    check(
      "復元した固定選択とCtrl+左による一部解除は表示件数が安定し、無操作中の集計要求が収束",
    );

    await moveFile(beta, "Archive");
    await tab("Archive").click();
    await tile(beta).waitForDisplayed();
    await tab("Drafts").click();
    await tile(beta).waitForExist({ reverse: true });
    await tile(alpha).click({ button: "right" });
    const menu = browser.$(".catalog-context-menu");
    await menu.waitForDisplayed();
    assert.doesNotMatch(await menu.getText(), /2\s*件を選択中/);
    await (await menuItem(browser, "プレビューを開く")).waitForEnabled();
    await browser.keys("Escape");
    await menu.waitForExist({ reverse: true });

    const destination = tab("Archive");
    const box = await browser.execute(
      (element) => {
        const rect = element.getBoundingClientRect();
        return {
          x: Math.round(rect.left + rect.width * 0.72),
          y: Math.round(rect.top + rect.height * 0.65),
        };
      },
      await pane().$(".folder-view"),
    );
    await browser
      .action("pointer")
      .move({ origin: await tile(alpha) })
      .down()
      .pause(150)
      .move({ origin: "pointer", x: 12, y: 0, duration: 150 })
      .move({ origin: await destination, duration: 600 })
      .pause(900)
      .move({ origin: "viewport", ...box, duration: 350 })
      .pause(350)
      .up()
      .perform();
    const dialog = browser.$(".operation-dialog");
    await dialog.waitForDisplayed();
    const [plan] = await ipc("pending_operations");
    assert.equal(plan.total, 1);
    assert.deepEqual(
      plan.items.map((item) => item.asset_id),
      [known.get(alpha)],
    );
    await browser.keys("Escape");
    await dialog.waitForExist({ reverse: true });
    await moveFile(beta, "Drafts");
    check(
      "別の操作で範囲外へ移動したIDは、元タブのメニューとドラッグの移動計画の対象から外れる",
    );

    await setTabs();
    assert.equal((await ipc("get_settings")).general.explorerTabs, false);
    if (!(await row("Drafts").isDisplayed()))
      await row("Studio Studies").click();
    await row("Drafts").click();
    await tile(beta).waitForDisplayed();
    await tile(alpha).click();
    await browser.keys(["Control", "a"]);
    await wait(
      async () => (await selected(tabArrival)) === "true",
      "履歴へ退避する前に全選択",
    );
    await row("Archive").click();
    await tile(archive).waitForDisplayed();
    await setTabs();
    await active().waitForDisplayed();
    assert.equal(await active().getText(), "Archive");
    const historyArrival = "History arrival.pdf";
    await arrival(historyArrival, false);
    await tile(archive).click();
    await browser.keys(["Alt", "ArrowLeft"]);
    await tile(historyArrival).waitForDisplayed();
    await assertStableCount(4);
    for (const name of [alpha, beta, legacyArrival, tabArrival])
      assert.equal(await selected(name), "true", name);
    assert.equal(await selected(historyArrival), "false");
    check(
      "タブ有効化時に履歴内のオフ時Ctrl+Aも固定し、Alt+左で戻っても新着を含めない",
    );
  },
);
