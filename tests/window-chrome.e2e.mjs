import { clearAndType } from "./support/ui.mjs";
import { root, withApp } from "./support/app.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { join } from "node:path";

await withApp(
  "window-chrome",
  { register: false },
  async ({ browser, run, ipc, close, check }) => {
    const state = (command) => ipc(command, { label: "main" });
    assert.equal(await state("plugin:window|is_decorated"), false);
    const positions = await browser.execute(() =>
      [".sidebar-topbar", ".library-header", ".inspector-heading"].map(
        (selector) => {
          const rect = document.querySelector(selector).getBoundingClientRect();
          return { top: rect.top, height: rect.height };
        },
      ),
    );
    for (const position of positions) {
      assert.equal(position.top, 0);
      assert.equal(position.height, 50);
    }
    assert.equal(await browser.$('[aria-label="最小化"]').isEnabled(), true);
    assert.equal(
      await browser.$('[aria-label="ウィンドウを閉じる"]').isEnabled(),
      true,
    );
    assert.equal(
      await browser.$(".library-header").getAttribute("data-tauri-drag-region"),
      "deep",
    );
    assert.equal(
      await browser.$(".library-search").getAttribute("data-tauri-drag-region"),
      "false",
    );
    await browser.$('[aria-label="最大化"]').click();
    await browser.waitUntil(() => state("plugin:window|is_maximized"));
    await browser.$('[aria-label="元に戻す"]').waitForDisplayed();
    await browser.$('[aria-label="元に戻す"]').click();
    await browser.waitUntil(
      async () => !(await state("plugin:window|is_maximized")),
    );
    await browser.$('[aria-label="最大化"]').waitForDisplayed();
    await browser.$('[aria-label="画像を検索"]').setValue("検索操作");
    assert.equal(
      await browser.$('[aria-label="画像を検索"]').getValue(),
      "検索操作",
    );
    assert.deepEqual(
      await browser.$$("[role=alert]").map((e) => e.getText()),
      [],
    );
    await browser.setWindowSize(900, 700);
    await browser.waitUntil(() =>
      browser.execute(() => window.innerWidth <= 930),
    );
    for (const name of ["絞り込み", "表示と並べ替え", "検索欄を開く"]) {
      const visible = await browser.execute((label) => {
        const rect = document
          .querySelector('[aria-label="' + label + '"]')
          .getBoundingClientRect();
        return rect.width > 0 && rect.right <= innerWidth;
      }, name);
      assert.equal(visible, true, name);
    }
    await browser.$('[aria-label="検索欄を開く"]').click();
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const input = document.querySelector('[aria-label="画像を検索"]');
          const rect = input.getBoundingClientRect();
          return (
            document.activeElement === input &&
            input.selectionStart === 0 &&
            input.selectionEnd === input.value.length &&
            rect.width > 0 &&
            rect.left >= 0 &&
            rect.right <= innerWidth
          );
        }),
      {
        timeoutMsg:
          "The search button did not focus and select the visible input",
      },
    );
    await browser.keys("zzzz-no-hit");
    await browser.waitUntil(async () =>
      (await browser.$(".empty").getText()).includes(
        "「zzzz-no-hit」に一致するファイルはありません",
      ),
    );
    await browser.saveScreenshot(join(run, "window-chrome-narrow.png"));
    check(
      "900 px: filter, view and search controls visible, with a search-specific empty state",
    );
    await clearAndType(
      browser,
      browser.$('[aria-label="画像を検索"]'),
      "検索操作",
    );
    await browser.saveScreenshot(join(run, "window-chrome.png"));
    check(
      "native decorations disabled; three aligned 50px title regions; native maximize/restore and accessible controls; search stays interactive",
    );
    // ✕ hides the window to the tray instead of quitting; starting the app
    // again (single instance) brings it back with the page as it was.
    await browser.$('[aria-label="ウィンドウを閉じる"]').click();
    await browser.waitUntil(
      async () => !(await state("plugin:window|is_visible")),
    );
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(await state("plugin:window|is_visible"), false);
    // Same isolated library, so it reaches the test run's single instance.
    const again = spawn(join(root, "target/debug/eagleclone.exe"), [], {
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: join(run, "library") },
    });
    await new Promise((done) => again.on("exit", done));
    await browser.waitUntil(() => state("plugin:window|is_visible"), {
      timeout: 10000,
    });
    assert.equal(
      await browser.$('[aria-label="画像を検索"]').getValue(),
      "検索操作",
    );
    check(
      "close button hides the window to the tray; a second launch shows it again with its state kept",
    );
    // 環境設定 → ✕でタスクトレイに収納する off: ✕ ends the app.
    const settings = await state("get_settings");
    await browser.executeAsync(
      (settings, done) =>
        window.__TAURI_INTERNALS__
          .invoke("save_settings", { settings })
          .then(() => done(), done),
      { ...settings, general: { ...settings.general, closeToTray: false } },
    );
    const running = () =>
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `@(Get-Process eagleclone -ErrorAction SilentlyContinue | Where-Object Path -eq '${join(root, "target", "debug", "eagleclone.exe")}').Count`,
        ],
        { encoding: "utf8" },
      ).trim() !== "0";
    assert.ok(running());
    await browser.$('[aria-label="ウィンドウを閉じる"]').click();
    for (let n = 0; n < 100 && running(); n++)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(running(), false, "the app ended");
    check("with close-to-tray turned off, ✕ ends the app");

    await close().catch(() => {});
  },
);
