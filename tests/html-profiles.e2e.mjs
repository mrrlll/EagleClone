import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { withFileLock } from "./support/html-file-lock.mjs";
import { htmlPlacement } from "./support/html-placement.mjs";
import { withApp } from "./support/app.mjs";

await withApp(
  "html-profiles",
  {
    binary: process.env.EAGLECLONE_TEST_HTML_BINARY,
    build: async (folder) =>
      new Map([
        [
          join(folder, "storage.htm"),
          Buffer.from(`<!doctype html><title>Storage test</title>
      <p id="visits"></p><script>
      document.querySelector("#visits").textContent = "Synthetic visit " +
        (localStorage.counter = Number(localStorage.counter || 0) + 1);
      </script><script type="module" src="temporary.mjs"></script>`),
        ],
        [
          join(folder, "temporary.mjs"),
          Buffer.from('document.body.append("Temporary approved marker");'),
        ],
      ]),
  },
  async (app) => {
    let { browser } = app;
    const page = await app.ipc("query_assets", {
      text: "storage.htm",
      offset: 0,
    });
    const assetId = page.items.find((item) => item.name === "storage.htm").id;
    const workspace = join(app.data, "html-works");
    const profileManifest = join(workspace, assetId, "approval.json");
    const invoke = (operation, options = null) =>
      app.ipc("html_preview", { assetId, operation, options });
    const count = async () =>
      (await readdir(workspace).catch(() => [])).filter((name) =>
        /^session-[0-9a-f]{32}$/.test(name),
      ).length;
    const wait = (test) => browser.waitUntil(test, { timeout: 30_000 });
    const dialog = (...args) =>
      promisify(execFile)(
        "pwsh.exe",
        [
          "-NoProfile",
          "-File",
          join(import.meta.dirname, "support", "html-native-dialog.ps1"),
          ...args,
        ],
        { windowsHide: true, timeout: 30_000 },
      );
    const choose = (choice, expected) =>
      dialog(
        "-Title",
        "作品の保存先を選択",
        "-Choice",
        choice,
        ...(expected ? ["-ExpectedBody", expected] : []),
      );
    const withProfileLocked = (profile, action) =>
      withFileLock(join(profile, "..", "profile-lease"), action, {
        exclusive: true,
      });
    async function show() {
      await browser.$(`.tile[data-asset-id="${assetId}"]`).doubleClick();
      await browser.$("button=HTML を実行").waitForDisplayed();
    }
    async function open() {
      await browser.$("button=HTML を実行").click();
      await browser
        .$(".html-reader-surface")
        .waitForDisplayed({ timeout: 50_000 });
      await htmlPlacement(app, assetId);
    }
    async function find(term, expected) {
      const field = browser.$('input[aria-label="作品内を検索"]');
      if (!(await field.isExisting())) await browser.$("button=検索").click();
      await field.setValue(term);
      await browser.$(".html-reader form button[type=submit]").click();
      await wait(
        async () =>
          (await browser.$(".html-reader form [role=status]").getText()) ===
          expected,
      );
    }
    async function shutdown() {
      await browser.$('[aria-label="HTML を閉じる"]').click();
      await wait(async () => (await count()) === 0);
    }

    await show();
    await browser.$("button=HTML を実行").click();
    await wait(async () => (await count()) === 1);
    assert.equal(await browser.$(".html-reader-surface").isExisting(), false);
    await browser.$('[aria-label="HTML を閉じる"]').click();
    await browser.$(".html-reader").waitForExist({ reverse: true });
    await wait(async () => (await count()) === 0);
    app.check(
      "Closing the reader during native startup cancels it and reaps the uncommitted session",
    );

    await show();
    await browser.$(".html-reader-placeholder input[type=checkbox]").click();
    await open();
    await find("Synthetic visit 1", "1件");

    const select = dialog(
      "-Title",
      "作品に公開する素材だけを選択",
      "-Fixture",
      join(app.originals, "temporary.mjs"),
    );
    const approve = dialog("-Title", "作品の公開範囲を確認", "-Confirm");
    const newVersion = choose("新しい保存領域");
    await browser.execute(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "素材を追加")
        .click(),
    );
    await Promise.all([select, approve, newVersion]);
    await browser.$("button=素材を追加").waitForEnabled({ timeout: 30_000 });
    await htmlPlacement(app, assetId);
    await find("Synthetic visit 1", "1件");
    await find("Temporary approved marker", "1件");
    await shutdown();

    browser = await app.restart();
    await show();
    const initial = JSON.parse(await readFile(profileManifest, "utf8"));
    assert.equal(initial.generations.length, 2);
    assert.equal(initial.paths.length, 0);
    await open();
    await find("Synthetic visit 2", "1件");
    await find("Temporary approved marker", "0件");
    await shutdown();
    await show();
    await open();
    await find("Synthetic visit 3", "1件");
    await shutdown();

    await show();
    await browser
      .$('select[aria-label="保存世代"]')
      .selectByAttribute("value", initial.generations[1].id);
    const cancel = choose("実行を中止");
    await browser.execute(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "HTML を実行")
        .click(),
    );
    await cancel;
    await browser.$("button=HTML を実行").waitForEnabled();
    assert.equal(await browser.$(".html-reader-surface").isExisting(), false);
    assert.equal(await count(), 0);
    const carry = choose("確認した版に継承", initial.generations[1].id);
    await browser.execute(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "HTML を実行")
        .click(),
    );
    await carry;
    await browser
      .$(".html-reader-surface")
      .waitForDisplayed({ timeout: 50_000 });
    await htmlPlacement(app, assetId);
    await find("Synthetic visit 2", "1件");
    assert.equal(await count(), 1);
    await assert.rejects(invoke("crash-test"));
    const active = (await readdir(workspace)).find((name) =>
      /^session-[0-9a-f]{32}$/.test(name),
    );
    assert.ok(
      active,
      "Abrupt termination should leave the broker's journal for startup",
    );
    const profile = join(
      workspace,
      assetId,
      initial.generations[1].id,
      "profile",
    );
    const acl = async () =>
      (
        await promisify(execFile)("icacls.exe", [profile], {
          windowsHide: true,
        })
      ).stdout;
    assert.match(await acl(), /S-1-15-2-/);
    await withProfileLocked(profile, async () => {
      browser = await app.restart();
      assert.equal(
        await count(),
        1,
        "Recovery must keep the journal while the profile lease is held",
      );
      assert.match(await acl(), /S-1-15-2-/);
    });
    await wait(async () => (await count()) === 0);
    assert.doesNotMatch(await acl(), /S-1-15-2-/);
    await show();
    const generations = (await invoke("preference")).generations;
    assert.equal(generations.length, 2);
    assert.ok(generations.every((generation) => generation.size > 0));
    assert.equal(generations[0].revision, generations[1].revision);
    assert.deepEqual(
      generations.map(({ id, created }) => ({ id, created })),
      initial.generations.map(({ id, created }) => ({ id, created })),
    );
    for (const generation of generations) {
      const option = browser.$(
        `select[aria-label="保存世代"] option[value="${generation.id}"]`,
      );
      assert.match(
        await option.getText(),
        new RegExp(generation.id.slice(0, 8)),
      );
      assert.match(await option.getText(), /UTC/);
    }
    await browser
      .$('select[aria-label="保存世代"]')
      .selectByAttribute("value", initial.generations[0].id);
    await open();
    const journalName = (await readdir(workspace)).find((name) =>
      name.endsWith(".recovery"),
    );
    assert.ok(journalName);
    // The lease is locked while live. Prove selection from the surviving storage value.
    await find("Synthetic visit 4", "1件");
    await shutdown();
    await show();
    await browser
      .$('select[aria-label="保存世代"]')
      .selectByAttribute("value", initial.generations[1].id);
    const remove = dialog(
      "-Title",
      "選択した保存世代を消去",
      "-Confirm",
      "-ExpectedBody",
      initial.generations[1].id,
    );
    await browser.execute(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "選択した世代を消去")
        .click(),
    );
    await remove;
    await wait(
      async () => (await invoke("preference")).generations.length === 1,
    );
    app.check(
      "Temporary material, restored prior version, explicit inheritance and cancellation, startup-only ACL recovery with lease retry, and generation deletion",
    );

    await open();
    await browser.$(".html-reader-toolbar label").click();
    const selectRemembered = dialog(
      "-Title",
      "作品に公開する素材だけを選択",
      "-Fixture",
      join(app.originals, "temporary.mjs"),
    );
    const approveRemembered = dialog(
      "-Title",
      "作品の公開範囲を確認",
      "-Confirm",
    );
    const newRemembered = choose("新しい保存領域");
    await browser.execute(() =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "素材を追加")
        .click(),
    );
    await Promise.all([selectRemembered, approveRemembered, newRemembered]);
    await browser.$("button=素材を追加").waitForEnabled({ timeout: 30_000 });
    await htmlPlacement(app, assetId);
    await find("Temporary approved marker", "1件");
    assert.equal(
      JSON.parse(await readFile(profileManifest, "utf8")).paths.length,
      1,
    );

    const originalProfile = join(
      workspace,
      assetId,
      initial.generations[0].id,
      "profile",
    );
    await withProfileLocked(originalProfile, async () => {
      const revoke = dialog("-Title", "作品の公開範囲を確認", "-Confirm");
      await browser.execute(() =>
        [...document.querySelectorAll("button")]
          .find((button) => button.textContent === "素材許可を取消")
          .click(),
      );
      await revoke;
      await browser
        .$(".html-reader [role=alert]")
        .waitForDisplayed({ timeout: 30_000 });
      assert.equal(
        JSON.parse(await readFile(profileManifest, "utf8")).paths.length,
        0,
      );
    });
    browser = await app.restart();
    await wait(async () => (await count()) === 0);
    await show();
    await open();
    await find("Temporary approved marker", "0件");
    await shutdown();
    app.check(
      "A locked destination causes the restart after revocation to fail, while the approval remains revoked after app restart",
    );
  },
);
