// Captures the real app in a few standard states for side-by-side comparison
// with docs/reference. Uses generated files in an isolated library.
//
// Usage: node scripts/ui-snapshot.mjs [output-dir]   (needs the debug build)
import { runFolder } from "../tests/support/run-folder.mjs";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";

const root = resolve(import.meta.dirname, "..");
const run = await runFolder("ui-snapshot-");
const out = resolve(process.argv[2] ?? join(run, "shots"));
const data = join(run, "library");
const originals = join(run, "邪悪なたまごっち");
await mkdir(out, { recursive: true });
await mkdir(originals);
await mkdir(join(originals, "aaa"));
await mkdir(data);
const palette = ["#c9b38a", "#3a5a6b", "#8a4b3c", "#56705a", "#2b2b33", "#b7b0a0"];
const sizes = [
  [1244, 1005],
  [1009, 576],
  [864, 1232],
  [1200, 896],
  [1280, 670],
  [1024, 933],
];
for (let i = 0; i < 30; i++) {
  const [w, h] = sizes[i % sizes.length];
  const a = palette[i % palette.length];
  const b = palette[(i + 2) % palette.length];
  await writeFile(
    join(originals, i % 9 === 8 ? "aaa" : "", `前景${30 - i}.svg`),
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${a}"/><circle cx="${w * 0.35}" cy="${h * 0.55}" r="${h * 0.28}" fill="${b}"/><rect y="${h * 0.75}" width="${w}" height="${h * 0.25}" fill="${b}" opacity=".55"/></svg>`,
  );
}
const driver = spawn(
  join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
  [
    "--port",
    "4477",
    "--native-port",
    "4478",
    "--native-driver",
    join(root, "target/webdriver/msedgedriver.exe"),
  ],
  {
    windowsHide: true,
    env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: data },
    stdio: "ignore",
  },
);
let browser;
const ipc = async (command, args = {}) => {
  const result = await browser.executeAsync(
    (command, args, done) =>
      window.__TAURI_INTERNALS__.invoke(command, args).then(
        (value) => done({ value }),
        (error) => done({ error: error?.message ?? String(error) }),
      ),
    command,
    args,
  );
  if (result.error) throw Error(result.error);
  return result.value;
};
const shot = async (name) => {
  await browser.pause(500);
  await browser.saveScreenshot(join(out, `${name}.png`));
};
try {
  await new Promise((done) => setTimeout(done, 1500));
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4477,
    logLevel: "error",
    connectionRetryCount: 0,
    connectionRetryTimeout: 30000,
    capabilities: {
      "tauri:options": { application: join(root, "target/debug/eagleclone.exe") },
    },
  });
  await browser.setWindowSize(1274, 801);
  await browser.waitUntil(
    () => browser.execute(() => !!window.__TAURI_INTERNALS__?.invoke),
    { timeout: 15000 },
  );
  await ipc("register_sources", { paths: [originals] });
  await browser.waitUntil(
    async () => (await ipc("search_assets", { request: {} })).total === 30,
    { timeout: 30000 },
  );
  const parent = await ipc("save_collection", {
    collection: { id: "", name: "campfire tales", parent_id: null, filter: null },
  });
  await ipc("save_collection", {
    collection: { id: "", name: "aaa", parent_id: parent.id, filter: null },
  });
  await ipc("save_collection", {
    collection: {
      id: "",
      name: "横長の資料",
      parent_id: null,
      filter: { kind: "all", rules: [{ kind: "shape", value: "landscape" }] },
    },
  });
  const items = (await ipc("search_assets", { request: {} })).items;
  await ipc("assign_collection", {
    id: parent.id,
    assetIds: items.slice(0, 7).map((a) => a.id),
    remove: false,
  });
  await ipc("update_metadata", { ...items[0], tags: "背景,資料", rating: 4, note: "色の参考" });
  await browser.refresh();
  await browser.waitUntil(async () => (await browser.$$(".tile img")).length >= 8, {
    timeout: 30000,
  });
  await shot("1-grid");
  const tiles = await browser.$$(".tile");
  await tiles[0].click();
  await shot("2-single-selected");
  await browser.performActions([
    { type: "key", id: "k", actions: [{ type: "keyDown", value: "" }] },
  ]);
  await tiles[3].click();
  await browser.releaseActions();
  await shot("3-multi-selected");
  await browser.keys("Escape");
  await browser.$('[aria-label="表示と並べ替え"]').click();
  await browser.$('[aria-label="リスト"]').click();
  await browser.keys("Escape");
  await shot("4-list");
  console.log(out);
} finally {
  if (browser) await browser.deleteSession().catch(() => {});
  driver.kill();
}
