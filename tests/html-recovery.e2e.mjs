import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  access,
  mkdir,
  readdir,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { withApp } from "./support/app.mjs";
import { withFileLock } from "./support/html-file-lock.mjs";
import { htmlPlacement } from "./support/html-placement.mjs";

const host = process.env.EAGLECLONE_TEST_HTML_HOST;
assert.ok(host, "Set EAGLECLONE_TEST_HTML_HOST to the tested HtmlHost.exe");
const command = promisify(execFile);
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const marker = "Synthetic recovery input";
const sessionName = /^session-[0-9a-f]{32}$/;

await withApp(
  "html-recovery",
  {
    binary: process.env.EAGLECLONE_TEST_HTML_BINARY,
    build: (folder) =>
      new Map([
        [
          join(folder, "recover.htm"),
          Buffer.from(`<!doctype html><meta charset="utf-8">
      <button id="probe-output">Generate</button><input type="file" id="probe-file">
      <script>
        document.querySelector("#probe-output").onclick = () => {
          const href = URL.createObjectURL(new Blob(["Synthetic recovered output"], {type:"text/plain"}));
          Object.assign(document.createElement("a"), {href, download:"output.txt"}).click();
        };
      </script>`),
        ],
        [join(folder, "sample.txt"), Buffer.from(marker)],
      ]),
  },
  async (app) => {
    let { browser } = app;
    const assets = await app.ipc("query_assets", {
      text: "recover.htm",
      offset: 0,
    });
    const assetId = assets.items.find(
      (asset) => asset.name === "recover.htm",
    ).id;
    const root = join(app.data, "html-works");
    const sessions = async () =>
      (await readdir(root)).filter((name) => sessionName.test(name));
    const reaper = () =>
      command(host, ["--reap", root], { windowsHide: true, timeout: 15_000 });
    const invoke = (operation, options = null) =>
      app.ipc("html_preview", { assetId, operation, options });
    const close = async () => {
      await browser.$('[aria-label="HTML を閉じる"]').click();
      await browser.$(".html-reader").waitForExist({ reverse: true });
    };
    const evidence = [];

    async function open() {
      await browser.$(`.tile[data-asset-id="${assetId}"]`).doubleClick();
      const execute = browser.$("button=HTML を実行");
      await execute.waitForDisplayed();
      await execute.click();
      await htmlPlacement(app, assetId);
      const active = await sessions();
      assert.equal(active.length, 1);
      return join(root, active[0]);
    }
    async function stageInput(run) {
      await invoke("test-input", { text: "single" });
      await browser.$("button=入力ファイルを1件選ぶ").waitForDisplayed();
      const select = command(
        "pwsh.exe",
        [
          "-NoProfile",
          "-File",
          join(import.meta.dirname, "support", "html-native-dialog.ps1"),
          "-Title",
          "作品に渡すファイルを1件選択",
          "-Fixture",
          join(app.originals, "sample.txt"),
        ],
        { windowsHide: true, timeout: 25_000 },
      );
      await browser.execute(() =>
        [...document.querySelectorAll("button")]
          .find((button) => button.textContent === "入力ファイルを1件選ぶ")
          .click(),
      );
      await select;
      await browser
        .$("button=入力ファイルを1件選ぶ")
        .waitForExist({ reverse: true });
      await htmlPlacement(app, assetId);
      const [directory] = await readdir(join(run, "input"));
      const copy = join(run, "input", directory, "sample.txt");
      assert.equal(await readFile(copy, "utf8"), marker);
      return copy;
    }
    async function stageOutput(run) {
      await browser.$("button=次の保存を許可").click();
      await htmlPlacement(app, assetId, { x: 30, y: 18 });
      await invoke("native-click", { x: 30, y: 18 });
      await browser.$("button=生成物を保存").waitForDisplayed();
      const [directory] = await readdir(join(run, "output"));
      const copy = join(run, "output", directory, "output.txt");
      assert.equal(await readFile(copy, "utf8"), "Synthetic recovered output");
      return copy;
    }
    const unrelated = join(app.run, "unrelated");
    await mkdir(unrelated);
    await writeFile(
      join(unrelated, "untouched.txt"),
      "Unrelated synthetic file",
    );
    let legacyGrant;
    for (const kind of ["input", "output", "profile"]) {
      const run = await open();
      const leased = run + ".recovery";
      const path =
        kind === "input"
          ? await stageInput(run)
          : kind === "output"
            ? await stageOutput(run)
            : join(run, "profile", "EBWebView", "Local State");
      assert.ok(await exists(path), kind);
      if (kind === "input") {
        const acl = await command("icacls.exe", [join(run, "input")], {
          windowsHide: true,
        });
        legacyGrant = acl.stdout.match(/S-1-15-2-[\d-]+/)?.[0];
        assert.ok(
          legacyGrant,
          "An explicit AppContainer read grant identifies broker-staged input",
        );
      }
      await reaper();
      assert.ok(
        (await exists(leased)) && (await exists(path)),
        "A live broker must be untouched",
      );
      await withFileLock(path, async () => {
        if (kind === "input") await close();
        else {
          await assert.rejects(invoke("crash-test"));
          await close();
        }
        await assert.rejects(reaper(), (error) => error.code === 1);
        assert.ok(
          await exists(leased),
          "The recovery lease must survive failed payload deletion",
        );
        assert.ok(
          await exists(path),
          "The locked payload must still be present",
        );
      });
      browser = await app.restart();
      await browser.waitUntil(
        async () => !(await exists(leased)) && !(await exists(run)),
        { timeout: 25_000 },
      );
      assert.equal(await exists(path), false);
      assert.equal(await browser.$(".html-reader").isExisting(), false);
      assert.equal(
        await readFile(join(unrelated, "untouched.txt"), "utf8"),
        "Unrelated synthetic file",
      );
      evidence.push({
        kind,
        path,
        journal: leased,
        failureWhileLocked: 1,
        cleanedByStartup: true,
      });
    }

    const legacy = join(root, "session-" + randomUUID().replaceAll("-", ""));
    const staged = join(
      legacy,
      "input",
      randomUUID().replaceAll("-", ""),
      "sample.txt",
    );
    await mkdir(dirname(staged), { recursive: true });
    await writeFile(staged, marker);
    await command(
      "icacls.exe",
      [join(legacy, "input"), "/grant", `*${legacyGrant}:(OI)(CI)(RX)`],
      {
        windowsHide: true,
      },
    );
    await withFileLock(staged, async () => {
      await assert.rejects(reaper(), (error) => error.code === 1);
      assert.equal(await readFile(staged, "utf8"), marker);
    });
    browser = await app.restart();
    await browser.waitUntil(async () => !(await exists(legacy)), {
      timeout: 25_000,
    });
    assert.equal(await exists(staged), false);
    evidence.push({
      kind: "legacy-input",
      path: staged,
      cleanedByStartup: true,
    });

    const lookalike = join(root, "session-" + randomUUID().replaceAll("-", ""));
    await mkdir(lookalike);
    await symlink(unrelated, join(lookalike, "input"), "junction");
    await assert.rejects(reaper(), (error) => error.code === 1);
    assert.equal(
      await readFile(join(unrelated, "untouched.txt"), "utf8"),
      "Unrelated synthetic file",
    );
    assert.ok(await exists(join(lookalike, "input")));
    await writeFile(
      join(app.run, "recovery.json"),
      JSON.stringify(evidence, null, 2),
    );
    app.check(
      "Input (normal close), output and profile (crash): failed deletion preserves the journal, and only app restart removes the released file",
    );
    app.check(
      "Live session, unrelated file, and a junction in an unverified remnant are preserved",
    );
    app.check(
      "App startup also removes a verified legacy input remnant with no journal",
    );
  },
);
