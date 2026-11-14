// Plugins in the real app: the plugin center and toolbar panel, a window
// plugin run from a file's menu (and kept from the app's own commands), a
// permission it lacks, a service, an inspector panel in a sandboxed frame,
// and a format whose thumbnails an outside program makes.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { studies, withApp } from "./support/app.mjs";

// A 2×1 PNG: the "demo" format's files are PNGs that the plugin's program
// copies as their thumbnail.
const png = (() => {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(1, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from([0, 200, 80, 60, 40, 90, 200]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
})();

const page = (script, body = "") =>
  `<!doctype html><meta charset="utf-8"><script src="/_api/eagleclone.js"></script>${body}<script>${script}</script>`;

/** Plugin folders, written next to the originals and installed by the test. */
function plugins(folder) {
  const files = new Map();
  const plugin = (id, manifest, extra = {}) => {
    files.set(
      join(folder, id, "plugin.json"),
      Buffer.from(JSON.stringify({ id, version: "1.0.0", ...manifest })),
    );
    for (const [name, text] of Object.entries(extra))
      files.set(join(folder, id, name), Buffer.from(text));
  };
  plugin(
    "demo-window",
    {
      name: "タグ付け試験",
      description: "選択したファイルにタグを付けます",
      permissions: ["library.read", "library.write"],
      window: { entry: "index.html", width: 420, height: 300 },
      contextMenu: [{ id: "tag", label: "タグを付ける" }],
    },
    {
      "index.html": page(`
        eagleclone.events.on("run", async (event) => {
          const items = await eagleclone.items.selected();
          for (const item of items)
            await eagleclone.items.update(item.id, {
              tags: [...item.tags.split(",").filter(Boolean), "プラグイン済み"],
            });
          let internal = "拒否";
          try {
            await window.__TAURI_INTERNALS__.invoke("get_asset", { id: items[0].id });
            internal = "通過";
          } catch {}
          await eagleclone.ui.notify(event.menu + " " + items.length + " 件 / 内部コマンド: " + internal);
        });`),
    },
  );
  plugin(
    "demo-readonly",
    {
      name: "読み取り試験",
      permissions: ["library.read"],
      window: { entry: "index.html" },
      contextMenu: [{ id: "write", label: "書き込み試験", multiSelect: false }],
    },
    {
      "index.html": page(`
        eagleclone.events.on("run", async () => {
          const [item] = await eagleclone.items.selected();
          try {
            await eagleclone.items.update(item.id, { rating: 5 });
            await eagleclone.ui.notify("書き込めた");
          } catch (error) {
            await eagleclone.ui.notify(String(error));
          }
        });`),
    },
  );
  plugin(
    "demo-service",
    { name: "サービス試験", service: { entry: "service.html" } },
    {
      "service.html": page(`
        eagleclone.events.on("selectionChanged", async () => {
          const { selection } = await eagleclone.context();
          await eagleclone.storage.set({ selected: selection.length });
        });`),
    },
  );
  plugin(
    "demo-panel",
    {
      name: "パネル試験",
      permissions: ["library.read"],
      inspector: { entry: "panel.html", height: 80, formats: ["svg"] },
    },
    {
      "panel.html": page(
        `
        (async () => {
          const [item] = await eagleclone.items.selected();
          document.getElementById("name").textContent = item ? item.name : "";
          let ipc = "blocked";
          try {
            if (window.__TAURI_INTERNALS__) {
              await window.__TAURI_INTERNALS__.invoke("get_asset", { id: item.id });
              ipc = "allowed";
            }
          } catch {}
          document.getElementById("ipc").textContent = ipc;
        })();`,
        '<p id="name"></p><p id="ipc"></p>',
      ),
    },
  );
  plugin(
    "demo-format",
    {
      name: "DEMO 形式",
      formats: [
        {
          extensions: ["demo"],
          kind: "image",
          thumbnail: { command: ["node", "thumb.cjs", "{input}", "{output}"] },
        },
      ],
    },
    {
      "thumb.cjs":
        "require('fs').copyFileSync(process.argv[2], process.argv[3]);",
    },
  );
  return files;
}

await withApp(
  "plugins",
  {
    port: 4519,
    build: (folder) => {
      const files = studies(folder, 4);
      files.set(join(folder, "photo.demo"), png);
      for (const [path, bytes] of plugins(join(dirname(folder), "plugin-src")))
        files.set(path, bytes);
      return files;
    },
  },
  async (app) => {
    const { browser, ipc, run, data } = app;
    await app.waitTiles(4);
    assert.equal(
      (await browser.$$(".tile")).length,
      4,
      "a format no plugin handles is not registered",
    );
    for (const id of [
      "demo-window",
      "demo-readonly",
      "demo-service",
      "demo-panel",
      "demo-format",
    ])
      assert.equal(
        await ipc("install_plugin", { path: join(run, "plugin-src", id) }),
        id,
      );

    // The plugin center lists them with the built-in CSV・Excel; the
    // outside-program one waits to be turned on, behind a warning.
    const panelButton = () => browser.$('[aria-label="プラグイン"]');
    await panelButton().click();
    await browser.$("button=プラグインセンター").click();
    const center = () => browser.$(".plugin-center");
    await center().waitForDisplayed();
    await center().$("button*=読み込み直す").click();
    const row = (id) => center().$(`[data-plugin-id="${id}"]`);
    await row("demo-format").waitForDisplayed();
    assert.ok((await row("sheets").getText()).includes("ビルトイン"));
    const formatSwitch = () => row("demo-format").$('[role="switch"]');
    assert.equal(await formatSwitch().isSelected(), false);
    assert.equal(
      await row("demo-window").$('[role="switch"]').isSelected(),
      true,
    );
    await browser.saveScreenshot(join(run, "plugin-center.png"));
    await formatSwitch().click();
    await browser.$(".confirm-dialog").waitForDisplayed();
    assert.match(
      await browser.$(".confirm-dialog").getText(),
      /外部のプログラム/,
    );
    await browser.$(".confirm-dialog").$("button=オンにする").click();
    await browser.waitUntil(async () => formatSwitch().isSelected());
    await browser.keys("Escape");
    await center().waitForExist({ reverse: true });
    // Turning it on rescans: the demo file comes in with the program's PNG.
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 5,
      {
        timeout: 30000,
        timeoutMsg: "the demo file is registered once its plugin is on",
      },
    );
    let demo;
    await browser
      .waitUntil(
        async () => {
          demo = (await ipc("search_assets", { request: {} })).items.find(
            (a) => a.name === "photo.demo",
          );
          return demo?.thumbnail;
        },
        { timeout: 30000 },
      )
      .catch(async () => {
        const failures = (await ipc("list_jobs")).flatMap((j) => j.failures);
        throw Error(
          `the plugin's program made no thumbnail: ${JSON.stringify(failures)}`,
        );
      });
    assert.deepEqual([demo.width, demo.height], [2, 1]);
    assert.ok(existsSync(demo.thumbnail));
    app.check(
      "plugin center: installed plugins and the built-in listed; a program-running format plugin is turned on behind a warning and its files come in with their thumbnails",
    );

    // The toolbar panel: tabs by kind, and pinning puts a button by it.
    await panelButton().click();
    const panel = () => browser.$(".plugin-panel");
    await panel().waitForDisplayed();
    assert.ok((await panel().getText()).includes("タグ付け試験"));
    await panel().$('[role="tab"]=フォーマット').click();
    assert.ok((await panel().getText()).includes("DEMO 形式"));
    await panel().$('[role="tab"]=ウィンドウ').click();
    await panel()
      .$('[aria-label="タグ付け試験をツールバーにピン留め"]')
      .click();
    await browser
      .$('.pinned-plugin[aria-label="タグ付け試験"]')
      .waitForDisplayed();
    await browser.saveScreenshot(join(run, "plugin-panel.png"));
    await browser.keys("Escape");
    app.check("toolbar panel: kinds as tabs, pinning adds a toolbar button");

    // A file's menu → プラグイン runs the window plugin on the selection. It
    // edits through the plugin API, but the app's own commands refuse it.
    const all = (await ipc("search_assets", { request: {} })).items;
    const svgs = all.filter((a) => a.path.endsWith(".svg"));
    const tile = (id) => browser.$(`.tile[data-asset-id="${id}"]`);
    const firstId = svgs[0].id;
    await tile(firstId).click();
    await tile(firstId).click({ button: "right" });
    const menu = () => browser.$(".catalog-context-menu");
    await menu().$("button*=プラグイン").click();
    await menu().$("button*=タグを付ける").click();
    const toast = () => browser.$(".toast");
    await browser.waitUntil(
      async () =>
        (await toast().isExisting()) &&
        (await toast().getText()).includes("tag 1 件"),
      { timeout: 20000, timeoutMsg: "the plugin window ran on the selection" },
    );
    assert.match(await toast().getText(), /内部コマンド: 拒否/);
    assert.ok(
      (await ipc("get_asset", { id: firstId })).tags.includes("プラグイン済み"),
    );
    app.check(
      "file menu → プラグイン runs a window plugin on the selection; it edits through the API but cannot call the app's commands",
    );

    await tile(firstId).click({ button: "right" });
    await menu().$("button*=プラグイン").click();
    await menu().$("button*=書き込み試験").click();
    await browser.waitUntil(
      async () =>
        (await toast().isExisting()) &&
        (await toast().getText()).includes("library.write の権限がありません"),
      {
        timeout: 20000,
        timeoutMsg: "a call without its permission is refused",
      },
    );
    assert.equal((await ipc("get_asset", { id: firstId })).rating, 0);
    app.check("a plugin without library.write cannot change files");

    // The service runs hidden from start-up and hears about the selection.
    await tile(svgs[1].id).click();
    const stored = join(data, "plugin-data", "demo-service.json");
    await browser.waitUntil(
      async () =>
        existsSync(stored) &&
        JSON.parse(await readFile(stored, "utf8")).selected === 1,
      { timeout: 20000, timeoutMsg: "the service saw the selection" },
    );
    app.check("a service plugin follows the selection");

    // The inspector panel shows for SVG files, in a frame that cannot reach
    // the app's commands.
    const frame = () => browser.$(".plugin-inspector-panel iframe");
    await frame().waitForDisplayed();
    await browser.switchFrame(await frame());
    await browser.waitUntil(
      async () => (await browser.$("#ipc").getText()) !== "",
    );
    const shown = await browser.$("#name").getText();
    const ipcInFrame = await browser.$("#ipc").getText();
    await browser.switchFrame(null);
    assert.equal(ipcInFrame, "blocked");
    assert.equal(shown, svgs[1].name);
    await browser.saveScreenshot(join(run, "plugin-inspector.png"));
    await tile(demo.id).click();
    await browser.waitUntil(
      async () => !(await browser.$(".plugin-inspector-panel").isExisting()),
      { timeoutMsg: "the SVG panel is not shown for other formats" },
    );
    app.check(
      "inspector plugin: shown for its formats only, in a frame without app access",
    );

    // Off again: the demo file leaves the list (and stays registered).
    await panelButton().click();
    await browser.$("button=プラグインセンター").click();
    await formatSwitch().click();
    await browser.waitUntil(async () => !(await formatSwitch().isSelected()));
    await browser.keys("Escape");
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 4,
    );
    app.check("turning a format plugin off hides its files");
  },
);
