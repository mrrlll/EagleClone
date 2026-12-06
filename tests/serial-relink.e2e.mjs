import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { studies, withApp } from "./support/app.mjs";

async function waitForRescan(app, id) {
  await app.browser.waitUntil(
    async () =>
      (await app.ipc("list_jobs")).some(
        (job) =>
          job.kind === "rescan" &&
          (!id || job.id === id) &&
          ["completed", "failed"].includes(job.state),
      ),
    { timeout: 45_000 },
  );
}

test("volume changes require confirmation and File ID still follows moved files", async () => {
  await withApp("serial-relink", { register: false }, async (app) => {
    const { originals, data } = app;
    const files = [...studies(originals, 3)];
    for (const [path, bytes] of files) await writeFile(path, bytes);
    const registered = await app.ipc("register_sources", {
      paths: [originals],
    });
    await app.browser.waitUntil(
      async () =>
        (await app.ipc("list_jobs")).some(
          (job) => job.id === registered && job.state === "completed",
        ),
      { timeout: 45_000 },
    );
    await app.close();

    let db = new DatabaseSync(join(data, "catalog.sqlite"));
    const original = db
      .prepare("SELECT id,path,identity FROM assets ORDER BY path LIMIT 1")
      .get();
    // Change the stored serial only, keeping genuine NTFS file IDs and timestamps.
    const serial = original.identity.startsWith("55667701:")
      ? "55667702"
      : "55667701";
    db.prepare(
      "UPDATE assets SET identity=? || substr(identity,9),tags='保存したタグ',note='保存したメモ'",
    ).run(serial);
    db.prepare("UPDATE sources SET identity=? || substr(identity,9)").run(
      serial,
    );
    db.close();
    await unlink(files[2][0]);

    let browser = await app.open();
    await waitForRescan(app);
    const notice = await browser.$(".link-notice");
    await notice.waitForDisplayed();
    assert.match(await notice.getText(), /ボリュームの識別情報/);
    await browser.$(".sidebar-views").$("button*=リンク切れ").click();
    const action = () => browser.$("button=まとめて再リンク");
    await action().click();
    const dialog = () => browser.$(".confirm-dialog");
    await dialog().waitForDisplayed();
    assert.match(
      await dialog().getText(),
      /ファイル 2 件と参照元フォルダ 1 件/,
    );
    assert.match(await dialog().getText(), /1 件はリンク切れのまま/);
    await dialog().$("button=キャンセル").click();
    assert.equal(
      (await app.ipc("get_asset", { id: original.id })).missing,
      true,
    );
    await action().click();
    await dialog().$("button=再リンクする").click();
    await dialog().waitForDisplayed({ reverse: true });
    const restored = await app.ipc("get_asset", { id: original.id });
    assert.equal(restored.missing, false);
    assert.equal(restored.tags, "保存したタグ");
    assert.equal(restored.note, "保存したメモ");
    assert.equal((await app.ipc("serial_relink_preview")).remaining_files, 1);
    app.check(
      "startup detection, preview counts, cancellation, confirmed recovery and retained metadata",
    );

    await app.close();
    const moved = join(originals, "moved.svg");
    await rename(files[0][0], moved);
    const unusedDrive = [..."ZYXWVUTSRQPONMLKJIHGFEDCBA"].find(
      (letter) => !existsSync(`${letter}:\\`),
    );
    assert.ok(
      unusedDrive,
      "an unassigned drive letter is required for this fixture",
    );
    db = new DatabaseSync(join(data, "catalog.sqlite"));
    db.prepare("UPDATE assets SET path=? || substr(path,6) WHERE id=?").run(
      `\\\\?\\${unusedDrive}`,
      original.id,
    );
    db.prepare("UPDATE sources SET path=? || substr(path,6)").run(
      `\\\\?\\${unusedDrive}`,
    );
    db.close();

    browser = await app.open();
    await waitForRescan(app);
    const rescanned = await app.ipc("rescan");
    await waitForRescan(app, rescanned);
    const tracked = await app.ipc("get_asset", { id: original.id });
    assert.ok(tracked.path.endsWith("\\moved.svg"), tracked.path);
    assert.equal(tracked.missing, false);
    assert.equal(tracked.tags, "保存したタグ");
    assert.equal((await app.ipc("serial_relink_preview")).remaining_files, 1);
    db = new DatabaseSync(join(data, "catalog.sqlite"), { readOnly: true });
    try {
      assert.ok(
        db.prepare("SELECT path FROM sources").get().path.endsWith(originals),
      );
      assert.equal(
        db.prepare("SELECT count(*) AS total FROM assets").get().total,
        3,
      );
    } finally {
      db.close();
    }
    app.check(
      "scan follows the source and moved file across a simulated drive-letter change without duplicating assets",
    );
  });
});
