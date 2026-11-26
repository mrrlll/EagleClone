// 環境設定 in the real app: opening it from the ≡ menu and with Ctrl+,,
// search, 適用 / 変更を保存 / closing without saving, and the settings that
// change what the app does (counts, sidebar rows, folder double-click,
// zoom, Ctrl+wheel, Space, ログイン時に起動), kept across a restart.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
/** The isolated build's own Run value (src-tauri/src/autostart.rs). */
const RUN_VALUE = "EagleCloneTest";
function runValue() {
  try {
    return execFileSync("reg", ["query", RUN_KEY, "/v", RUN_VALUE], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}
function removeRunValue() {
  if (runValue())
    execFileSync("reg", ["delete", RUN_KEY, "/v", RUN_VALUE, "/f"], {
      stdio: "ignore",
    });
}

removeRunValue();
try {
  await withApp(
    "settings",
    { build: (folder) => studies(folder, 6) },
    async (app) => {
      let { browser } = app;
      const { ipc, run } = app;
      await app.waitTiles(6);
      const dialog = () => browser.$(".settings-dialog");
      const tab = (label) =>
        dialog().$(`.//button[@role="tab"][contains(., "${label}")]`);
      const counts = () =>
        browser.execute(() =>
          [...document.querySelectorAll(".sidebar-views .nav-count")]
            .map((e) => e.textContent)
            .join(""),
        );
      const rowLabels = () =>
        browser.execute(() =>
          [
            ...document.querySelectorAll(
              'nav[aria-label="ライブラリ"] .nav-row span',
            ),
          ].map((s) => s.textContent),
        );

      // Opens from the ≡ menu at the top left, as in Eagle.
      await browser.$("button[aria-label=メニュー]").click();
      const menu = browser.$('.app-menu[role="menu"]');
      await menu.waitForDisplayed();
      for (const item of [
        "環境設定",
        "画像を貼り付け",
        "画面を撮影",
        "プラグイン",
      ])
        assert.ok(
          (await menu.getText()).includes(item),
          `the ≡ menu has ${item}`,
        );
      // The version comes from the build, so it must match package.json.
      const { version } = JSON.parse(
        await readFile(new URL("../package.json", import.meta.url), "utf8"),
      );
      const versionText = `EagleClone ${version}`;
      await browser.waitUntil(
        async () =>
          (await menu.$(".app-menu-version").getText()) === versionText,
        { timeoutMsg: `the ≡ menu shows ${versionText}` },
      );
      await browser.saveScreenshot(join(run, "menu-version.png"));
      await menu.$("button*=環境設定").click();
      await dialog().waitForDisplayed();
      assert.equal(await menu.isDisplayed(), false, "the menu closes");
      const tabs = await browser.execute(() =>
        [...document.querySelectorAll(".settings-dialog [role=tab]")].map(
          (e) => e.textContent,
        ),
      );
      assert.deepEqual(tabs, [
        "よく使う",
        "サイドバー",
        "コントロール",
        "プレビュー",
        "スクリーンショット",
        "ショートカット",
        "通知",
        "ブラウザー収集",
        "キャッシュ",
        "プラグイン",
        "情報",
      ]);
      await browser.saveScreenshot(join(run, "settings-general.png"));
      await browser.keys("Escape");
      await dialog().waitForExist({ reverse: true });
      // Ctrl+, opens it from the list too.
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
      app.check("環境設定 opens from the ≡ menu and with Ctrl+,");

      // Search keeps only the categories with a matching item. setValue does
      // not empty a React-controlled field, so the keys do.
      const search = async (text) => {
        await dialog().$("input[type=search]").click();
        await browser.keys(["Control", "a"]);
        await browser.keys("Backspace");
        if (text) await dialog().$("input[type=search]").addValue(text);
      };
      await search("トレイ");
      await browser.waitUntil(
        async () => (await dialog().$$("[role=tab]")).length === 1,
      );
      assert.equal(
        await dialog().$("[role=tabpanel] h2").getText(),
        "よく使う",
      );
      await search("Space");
      await browser.waitUntil(async () =>
        (await dialog().$("[role=tabpanel] h2").getText()).match(
          /コントロール|ショートカット/,
        ),
      );
      await search("");
      await browser.waitUntil(
        async () => (await dialog().$$("[role=tab]")).length === 11,
      );
      app.check("search narrows the categories to matching items");

      // 適用 carries out the change and leaves the screen open.
      assert.notEqual(await counts(), "", "counts show by default");
      await tab("よく使う").click();
      await dialog().$("label*=サイドバーで数を表示").click();
      assert.notEqual(await counts(), "", "nothing changes before applying");
      await dialog().$("button=適用").click();
      await browser.waitUntil(async () => (await counts()) === "");
      assert.ok(await dialog().isDisplayed(), "適用 keeps the screen open");
      // Zoom: 適用 sets the page zoom.
      const ratio = await browser.execute(() => window.devicePixelRatio);
      await dialog()
        .$('select[aria-label="ズームレベル"]')
        .selectByVisibleText("125%");
      await dialog().$("button=適用").click();
      await browser.waitUntil(
        async () =>
          Math.abs(
            (await browser.execute(() => window.devicePixelRatio)) -
              ratio * 1.25,
          ) < 0.01,
        { timeoutMsg: "zoom 125% applied" },
      );
      await browser.saveScreenshot(join(run, "settings-zoom.png"));
      await dialog()
        .$('select[aria-label="ズームレベル"]')
        .selectByVisibleText("100%");
      await dialog().$("button=適用").click();
      await browser.waitUntil(
        async () =>
          Math.abs(
            (await browser.execute(() => window.devicePixelRatio)) - ratio,
          ) < 0.01,
      );
      // Closing without saving drops the edit.
      await dialog().$("label*=サイドバーで数を表示").click();
      await dialog().$('button[aria-label="環境設定を閉じる"]').click();
      await dialog().waitForExist({ reverse: true });
      assert.equal(await counts(), "", "an unsaved edit is dropped on close");
      assert.equal((await ipc("get_settings")).general.showCounts, false);
      app.check(
        "適用 applies and stays open (counts, zoom 125%); closing without saving drops edits",
      );

      // サイドバー: the rows hidden here are the ones the right-click menu shows.
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
      await tab("サイドバー").click();
      await dialog().$("label*=ランダム").click();
      await dialog().$("label*=フォルダを編集").click();
      await browser.saveScreenshot(join(run, "settings-sidebar.png"));
      await dialog().$("button=変更を保存").click();
      await dialog().waitForExist({ reverse: true });
      await browser.waitUntil(
        async () => !(await rowLabels()).includes("ランダム"),
      );
      await browser
        .$('nav[aria-label="ライブラリ"]')
        .$("button*=すべて")
        .click({ button: "right" });
      const viewsMenu = browser.$('[role="menu"][aria-label="表示する項目"]');
      await viewsMenu.waitForDisplayed();
      assert.equal(
        await viewsMenu
          .$('[role="menuitemcheckbox"]*=ランダム')
          .getAttribute("aria-checked"),
        "false",
      );
      await viewsMenu.$('[role="menuitemcheckbox"]*=リンク切れ').click();
      await browser.keys("Escape");
      await browser.waitUntil(
        async () =>
          [...(await ipc("get_settings")).sidebar.hidden].sort().join() ===
          "missing,random",
        { timeoutMsg: "the right-click menu edits the same setting" },
      );
      app.check(
        "サイドバー: hidden rows match the right-click menu, which saves to the same setting",
      );

      // フォルダのダブルクリック → フォルダを編集 opens the folder editor.
      await ipc("save_collection", {
        collection: {
          id: "",
          name: "設定の確認",
          parent_id: null,
          filter: null,
        },
      });
      browser = await app.restart();
      await app.waitTiles(6);
      assert.equal(await counts(), "", "settings survive a restart");
      assert.ok(!(await rowLabels()).includes("ランダム"));
      await browser.$(".collection-name*=設定の確認").doubleClick();
      await browser.$(".collection-editor").waitForDisplayed();
      await browser.keys("Escape");
      await browser.$(".collection-editor").waitForExist({ reverse: true });
      await browser
        .$('nav[aria-label="ライブラリ"]')
        .$("button*=すべて")
        .click();
      await app.waitTiles(6);
      app.check(
        "settings kept after restart; folder double-click opens the folder editor",
      );

      const thumbSize = () =>
        browser.execute(() =>
          Number(
            document.querySelector('[aria-label="サムネイルサイズ"]').value,
          ),
        );
      const wheel = () =>
        browser.execute(() =>
          document.querySelector(".canvas").dispatchEvent(
            new WheelEvent("wheel", {
              deltaY: -100,
              ctrlKey: true,
              bubbles: true,
              cancelable: true,
            }),
          ),
        );
      const before = await thumbSize();
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
      await tab("コントロール").click();
      await dialog().$("label*=何もしない").click();
      await dialog().$("label*=リストをスクロール").click();
      await browser.saveScreenshot(join(run, "settings-controls.png"));
      await dialog().$("button=変更を保存").click();
      await dialog().waitForExist({ reverse: true });
      await wheel();
      await browser.pause(300);
      assert.equal(await thumbSize(), before, "Ctrl+wheel does nothing");
      await browser.$(".tile").click();
      await browser.keys("Space");
      await browser.pause(500);
      assert.equal(
        await browser.$(".image-popup").isExisting(),
        false,
        "Space no longer opens the preview",
      );
      await browser.keys("Enter");
      await browser.$(".image-popup").waitForDisplayed();
      await browser.keys("Escape");
      await browser.$(".image-popup").waitForExist({ reverse: true });
      const settings = await ipc("get_settings");
      await ipc("save_settings", {
        settings: {
          ...settings,
          controls: { ...settings.controls, wheelZoom: true, space: "preview" },
        },
      });
      await wheel();
      await browser.waitUntil(async () => (await thumbSize()) > before, {
        timeoutMsg: "Ctrl+wheel zooms again once turned back on",
      });
      app.check(
        "コントロール: Ctrl+wheel off keeps the size; Space=scroll leaves Enter to open the preview",
      );

      // ログイン時に自動的に起動する: the current user's Run value, with --hidden.
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
      await tab("よく使う").click();
      await dialog().$("label*=ログイン時に自動的に起動する").click();
      await dialog().$("button=適用").click();
      await browser.waitUntil(() => runValue() !== null);
      assert.match(runValue(), /eagleclone\.exe" --hidden/i);
      assert.equal((await ipc("get_settings")).general.autostart, true);
      await dialog().$("label*=ログイン時に自動的に起動する").click();
      await dialog().$("button=変更を保存").click();
      await dialog().waitForExist({ reverse: true });
      assert.equal(runValue(), null, "turning it off removes the Run value");
      app.check("ログイン時に起動: adds and removes the Run value (--hidden)");

      // The other categories render.
      await browser.keys(["Control", ","]);
      await dialog().waitForDisplayed();
      for (const [label, shot] of [
        ["プレビュー", "settings-preview"],
        ["ショートカット", "settings-shortcuts"],
        ["ブラウザー収集", "settings-collector"],
        ["キャッシュ", null],
        ["通知", null],
        ["スクリーンショット", null],
        ["プラグイン", null],
        ["情報", null],
      ]) {
        await tab(label).click();
        await browser.waitUntil(
          async () =>
            (await dialog().$("[role=tabpanel] h2").getText()) === label,
        );
        if (shot) await browser.saveScreenshot(join(run, `${shot}.png`));
      }
      await browser.waitUntil(
        async () =>
          (await dialog().$("[role=tabpanel] .settings-note").getText()) ===
          versionText,
        { timeoutMsg: `環境設定 → 情報 shows ${versionText}` },
      );
      await browser.saveScreenshot(join(run, "settings-about.png"));
      app.check(`the ≡ menu and 環境設定 → 情報 show ${versionText}`);
      await browser.keys("Escape");
      app.check("every category renders");
    },
  );
} finally {
  removeRunValue();
}
