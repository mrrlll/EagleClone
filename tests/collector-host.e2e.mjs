import { root, withTestRun } from "./support/app.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, readdir, access } from "node:fs/promises";
import { resolve, join } from "node:path";
const identity = JSON.parse(
  await readFile(join(root, "browser-extension/identity.json"), "utf8"),
);
const origin = `chrome-extension://${identity.extensionId}/`;
const binary = resolve(
  process.env.EAGLECLONE_HOST_BINARY ||
    join(root, "target/debug/eagleclone-collector-host.exe"),
);
function frame(value) {
  const payload = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  return Buffer.concat([header, payload]);
}
async function host(directory, argument, input) {
  return await new Promise((resolve, reject) => {
    const child = spawn(binary, [argument], {
      windowsHide: true,
      env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: directory },
    });
    const chunks = [];
    let size = 0,
      errors = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(Error("Native host exceeded 10s"));
    }, 10_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdout.on("data", (part) => {
      size += part.length;
      if (size > 1024 * 1024) {
        child.kill();
        reject(Error("Native host output exceeded bound"));
      } else chunks.push(part);
    });
    child.stderr.on("data", (part) => {
      errors = (errors + part.toString()).slice(0, 65536);
    });
    // The rejected-origin branch can exit before consuming stdin.
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        assert.equal(code, 0, errors);
        const bytes = Buffer.concat(chunks);
        assert.ok(bytes.length >= 4);
        assert.equal(bytes.readUInt32LE(), bytes.length - 4);
        resolve(JSON.parse(bytes.subarray(4).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(input);
  });
}
test("実Nativeホストは許可Originだけを受け付け、状態確認や不正フレームでDBを作らない", async () => {
  await access(binary);
  await withTestRun("collector-host-", async (directory, check) => {
    const status = await host(directory, origin, frame({ command: "status" }));
    assert.equal(status.ok, true);
    assert.equal(
      status.isolated,
      process.env.EAGLECLONE_HOST_EXPECT_PRODUCTION !== "1",
    );
    const denied = await host(
      directory,
      "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
      frame({ command: "status" }),
    );
    assert.equal(denied.ok, false);
    assert.match(denied.error, /許可/);
    const oversized = Buffer.alloc(4);
    oversized.writeUInt32LE(128 * 1024 + 1);
    assert.equal((await host(directory, origin, oversized)).ok, false);
    assert.equal(
      (await host(directory, origin, Buffer.from([1, 0]))).ok,
      false,
    );
    assert.equal(
      (
        await host(
          directory,
          origin,
          frame({ command: "status", unexpected: true }),
        )
      ).ok,
      false,
    );
    // The folders and tags to save into; with no library yet, an empty list and nothing created.
    const listed = await host(directory, origin, frame({ command: "catalog" }));
    assert.equal(listed.ok, true, listed.error);
    assert.deepEqual(listed.catalog, { folders: [], tags: [] });
    assert.equal(
      (
        await host(
          directory,
          "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
          frame({ command: "catalog" }),
        )
      ).catalog,
      undefined,
    );
    assert.deepEqual(await readdir(directory), []);
    check(
      "origin validation, framing and catalog lookup leave the isolated directory empty",
    );
  });
});
