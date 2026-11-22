// Plugins in the real app: the plugin center and toolbar panel, a window
// plugin run from a file's menu (and kept from the app's own commands, other
// plugins' files and storage, other sites and other windows), a permission it lacks, a service that follows
// the selection and the library, an inspector panel in a sandboxed frame,
// a format whose thumbnails an outside program makes, menu items for some
// formats, reloading a reinstalled plugin, the log, and adding files.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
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

/** A plugin's own origin, as the app makes it (FNV-1a of the id). */
const pluginOrigin = `(id) => {
  let h = 0xcbf29ce484222325n;
  for (const b of new TextEncoder().encode(id))
    h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100000001b3n);
  return "http://plugin.p" + h.toString(16).padStart(16, "0") + ".localhost";
}`;

const page = (script, body = "") =>
  `<!doctype html><meta charset="utf-8"><script src="/_api/eagleclone.js"></script>${body}<script>${script}</script>`;

/**
 * Whether the app's own commands answer a page: WebView2 puts Tauri's
 * script in frames too, but its calls are refused or never answered.
 */
const internalCall = `async (id) => {
  if (!window.__TAURI_INTERNALS__) return "blocked";
  const answer = window.__TAURI_INTERNALS__
    .invoke("get_asset", { id })
    .then(() => "allowed", () => "blocked");
  const silence = new Promise((done) => setTimeout(() => done("blocked"), 1500));
  return Promise.race([answer, silence]);
}`;

/** The inspector panel; `version` shows which copy of the plugin runs. */
const panelPage = (version) =>
  page(
    `
    const token = Math.random().toString(36).slice(2);
    document.getElementById("token").textContent = token;
    document.getElementById("version").textContent = ${JSON.stringify(version)};
    async function show() {
      const [item] = await eagleclone.items.selected();
      document.getElementById("name").textContent = item ? item.name : "";
      if (!item) return;
      const image = new Image();
      image.onload = () => (document.getElementById("media").textContent = "読める");
      image.onerror = () => (document.getElementById("media").textContent = "読めない");
      image.src = eagleclone.items.thumbnailUrl(item.id);
    }
    (async () => {
      await show();
      document.getElementById("ipc").textContent = await (${internalCall})("x");
      let popup = "blocked";
      try {
        if (window.open("https://example.com/")) popup = "opened";
      } catch {}
      document.getElementById("popup").textContent = popup;
    })();
    eagleclone.events.on("selectionChanged", show);`,
    '<p id="name"></p><p id="ipc"></p><p id="popup"></p><p id="media"></p><p id="token"></p><p id="version"></p>',
  );

/** Plugin folders, written next to the originals and installed by the test. */
function plugins(folder, added) {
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
      // network: other sites may be fetched, but other plugins' files not.
      permissions: ["library.read", "library.write", "network"],
      window: { entry: "index.html", width: 420, height: 300 },
      contextMenu: [
        { id: "tag", label: "タグを付ける" },
        { id: "svg", label: "SVG だけ", formats: ["svg"] },
        { id: "add", label: "ファイルを追加", multiSelect: false },
      ],
    },
    {
      "index.html": page(`
        eagleclone.events.on("run", async (event) => {
          const items = await eagleclone.items.selected();
          if (event.menu === "svg")
            return eagleclone.ui.notify("svg " + items.length + " 件");
          if (event.menu === "add") {
            await eagleclone.items.add(${JSON.stringify(added)});
            return eagleclone.ui.notify("追加を受け付けました");
          }
          for (const item of items)
            await eagleclone.items.update(item.id, {
              tags: [...item.tags.split(",").filter(Boolean), "プラグイン済み"],
            });
          const internal =
            (await (${internalCall})(items[0].id)) === "allowed" ? "通過" : "拒否";
          const found = await eagleclone.items.search({ formats: ["svg"] });
          const popup = window.open("https://example.com/") ? "開いた" : "拒否";
          // Its own files can be read; another plugin's cannot, on that
          // plugin's origin or the app's plugin host.
          const read = async (url) => {
            try {
              return (await fetch(url)).ok;
            } catch {
              return false;
            }
          };
          const own = (await read("index.html")) ? "読める" : "読めない";
          const origin = (${pluginOrigin})("demo-panel");
          const others = [
            origin + "/panel.html",
            "http://plugin.localhost/demo-panel/panel.html",
            "http://plugin.localhost/_host/demo-panel/panel.html",
          ];
          const other = (await Promise.all(others.map(read))).some(Boolean) ? "読める" : "拒否";
          localStorage.setItem("mark", "window");
          const context = await eagleclone.context();
          console.log("ran", event.menu, items.length);
          await eagleclone.ui.notify(
            event.menu + " " + items.length + " 件 / 内部コマンド: " + internal +
              " / 検索 " + found.total + " 件 / 別窓: " + popup +
              " / 自分のファイル: " + own + " / 他のプラグイン: " + other +
              " / 場所: " + context.location?.title + " / 選択 " + context.count + " 件",
          );
          // Neither the window nor the app may be taken elsewhere.
          setTimeout(() => {
            try {
              top.location.href = "http://plugin.localhost.example.com/";
            } catch {}
          }, 0);
          setTimeout(() => eagleclone.ui.notify("移動: 拒否"), 2000);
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
  // No permissions: it hears about the selection and the library, but cannot
  // read the files. Its browser storage is its own.
  plugin(
    "demo-service",
    { name: "サービス試験", service: { entry: "service.html" } },
    {
      "service.html": page(`
        // Whether this origin's storage was empty when the page started.
        const fresh = localStorage.getItem("own") === null;
        const state = { selected: 0, library: 0, media: "", fresh };
        eagleclone.storage.set(state);
        eagleclone.events.on("selectionChanged", async () => {
          const { selection, location } = await eagleclone.context();
          state.selected = selection.length;
          state.location = location;
          state.media = "";
          state.shared = localStorage.getItem("mark");
          localStorage.setItem("own", "service");
          state.own = localStorage.getItem("own");
          if (selection[0]) {
            try {
              await fetch(eagleclone.items.fileUrl(selection[0]));
              state.media = "read";
            } catch {
              state.media = "blocked";
            }
          }
          await eagleclone.storage.set(state);
        });
        eagleclone.events.on("libraryChanged", async () => {
          state.library++;
          await eagleclone.storage.set(state);
        });`),
    },
  );
  plugin(
    "demo-panel",
    {
      name: "パネル試験",
      permissions: ["library.read"],
      inspector: { entry: "panel.html", height: 140, formats: ["svg"] },
    },
    { "panel.html": panelPage("v1") },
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
          viewer: { entry: "viewer.html" },
        },
      ],
    },
    {
      "thumb.cjs":
        "require('fs').copyFileSync(process.argv[2], process.argv[3]);",
      "viewer.html": page(
        `document.getElementById("shown").textContent =
          new URLSearchParams(location.search).get("id");`,
        '<p id="shown"></p>',
      ),
    },
  );
  // A plugin handed over as a zip (files at its top), and an update of it
  // asking for one more permission.
  const zipped = (version, permissions) =>
    zip([
      [
        "plugin.json",
        JSON.stringify({
          id: "demo-zip",
          name: "zip 試験",
          version,
          permissions,
          window: { entry: "index.html" },
        }),
      ],
      ["index.html", page("")],
    ]);
  files.set(
    join(folder, "demo-zip.zip"),
    zipped("1.0.0", ["library.read", "network"]),
  );
  files.set(
    join(folder, "demo-zip-2.zip"),
    zipped("2.0.0", ["library.read", "network", "library.write"]),
  );
  return files;
}

/** A zip of `[name, text]` entries, stored without compression. */
function zip(entries) {
  const parts = [];
  const directory = [];
  let offset = 0;
  const date = ((2024 - 1980) << 9) | (1 << 5) | 1;
  for (const [name, text] of entries) {
    const path = Buffer.from(name);
    const data = Buffer.from(text);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    parts.push(local, path, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, path);
    offset += local.length + path.length + data.length;
  }
  const listing = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(listing.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, listing, end]);
}

await withApp(
  "plugins",
  {
    port: 4519,
    build: (folder) => {
      const files = studies(folder, 4);
      files.set(join(folder, "photo.demo"), png);
      // A file outside the library that a plugin adds.
      const added = join(dirname(folder), "outside", "added.svg");
      files.set(added, studies(dirname(added), 1).values().next().value);
      for (const [path, bytes] of plugins(
        join(dirname(folder), "plugin-src"),
        added,
      ))
        files.set(path, bytes);
      // Where the developer page makes a template.
      files.set(
        join(dirname(folder), "plugin-dev", "readme.txt"),
        Buffer.alloc(0),
      );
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
    // Installed plugins asking for permissions wait for the user; these two
    // are agreed to here, demo-window and demo-format in the plugin center.
    for (const id of ["demo-readonly", "demo-panel"])
      await ipc("set_plugin_enabled", { id, enabled: true });

    // The plugin center lists them with the built-in CSV・Excel; the
    // outside-program one waits to be turned on, behind a warning.
    const panelButton = () => browser.$('[aria-label="プラグイン"]');
    const openCenter = async () => {
      await panelButton().click();
      await browser.$("button=プラグインセンター").click();
      await center().waitForDisplayed();
    };
    const center = () => browser.$(".plugin-center");
    await openCenter();
    await center().$("button*=読み込み直す").click();
    const row = (id) => center().$(`[data-plugin-id="${id}"]`);
    await row("demo-format").waitForDisplayed();
    assert.ok((await row("sheets").getText()).includes("ビルトイン"));
    const formatSwitch = () => row("demo-format").$('[role="switch"]');
    assert.equal(await formatSwitch().isSelected(), false);
    assert.equal(
      await row("demo-service").$('[role="switch"]').isSelected(),
      true,
      "one asking for nothing starts on",
    );
    const windowSwitch = () => row("demo-window").$('[role="switch"]');
    assert.equal(await windowSwitch().isSelected(), false);
    assert.match(await row("demo-window").getText(), /許可待ち/);
    await browser.saveScreenshot(join(run, "plugin-center.png"));
    // Turning it on lists what it is allowed, and warns of reading the
    // library with the network.
    await windowSwitch().click();
    await browser.$(".confirm-dialog").waitForDisplayed();
    {
      const asked = await browser.$(".confirm-dialog").getText();
      for (const label of [
        "ライブラリを読む",
        "ライブラリを変更",
        "ネットワーク",
      ])
        assert.ok(asked.includes(label), `the dialog lists ${label}`);
      assert.match(asked, /外部へ送る/);
    }
    await browser.$(".confirm-dialog").$("button=オンにする").click();
    await browser.waitUntil(async () => windowSwitch().isSelected());
    assert.doesNotMatch(await row("demo-window").getText(), /許可待ち/);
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
      "plugin center: installed plugins and the built-in listed; ones asking for permissions start off and are turned on after a dialog listing them; a program-running format plugin is turned on behind a warning and its files come in with their thumbnails",
    );

    // Opening a file of the format shows the plugin's viewer, told which file.
    await browser.$(`.tile[data-asset-id="${demo.id}"]`).doubleClick();
    const viewer = () => browser.$(".plugin-viewer");
    await viewer().waitForDisplayed({
      timeoutMsg: "the format's viewer opens",
    });
    await browser.switchFrame(await viewer());
    await browser.waitUntil(
      async () => (await browser.$("#shown").getText()) === demo.id,
      { timeoutMsg: "the viewer is given the file's id" },
    );
    await browser.switchFrame(null);
    assert.ok(
      !(await browser.$('[role="dialog"]').isExisting()),
      "the app's own preview stays closed behind the viewer",
    );
    await browser.saveScreenshot(join(run, "plugin-viewer.png"));
    await browser.keys("Escape");
    await viewer().waitForExist({
      reverse: true,
      timeoutMsg: "the viewer closes with Escape",
    });
    app.check(
      "a format plugin's viewer shows its files, told which one, alone, and closes with Escape",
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
    // edits and searches through the plugin API, but the app's own commands,
    // other windows and a look-alike address are refused.
    const all = (await ipc("search_assets", { request: {} })).items;
    const svgs = all.filter((a) => a.path.endsWith(".svg"));
    const tile = (id) => browser.$(`.tile[data-asset-id="${id}"]`);
    const firstId = svgs[0].id;
    const menu = () => browser.$(".catalog-context-menu");
    const toast = () => browser.$(".toast");
    const toastSays = (text, timeoutMsg) =>
      browser.waitUntil(
        async () =>
          (await toast().isExisting()) &&
          (await toast().getText()).includes(text),
        { timeout: 20000, timeoutMsg },
      );
    const pluginMenu = async (id) => {
      await tile(id).click({ button: "right" });
      await menu().$("button*=プラグイン").click();
    };
    await tile(firstId).click();
    await pluginMenu(firstId);
    await menu().$("button*=タグを付ける").click();
    await toastSays("tag 1 件", "the plugin window ran on the selection");
    const ran = await toast().getText();
    assert.match(ran, /内部コマンド: 拒否/);
    assert.match(ran, /検索 4 件/, "a simple search by format");
    assert.match(ran, /別窓: 拒否/, "a plugin window opens no other windows");
    assert.match(ran, /自分のファイル: 読める/, "a plugin reads its own files");
    assert.match(
      ran,
      /場所: すべて \/ 選択 1 件/,
      "context: where and how many",
    );
    assert.match(
      ran,
      /他のプラグイン: 拒否/,
      "a plugin cannot read another plugin's files, even with network",
    );
    assert.ok(
      (await ipc("get_asset", { id: firstId })).tags.includes("プラグイン済み"),
    );
    await toastSays(
      "移動: 拒否",
      "the plugin's page cannot take its window elsewhere",
    );
    app.check(
      "file menu → プラグイン runs a window plugin on the selection; it edits and searches through the API and reads its own files, but cannot call the app's commands, read other plugins' files, open windows or take its window elsewhere",
    );

    await pluginMenu(firstId);
    await menu().$("button*=書き込み試験").click();
    await toastSays(
      "library.write の権限がありません",
      "a call without its permission is refused",
    );
    assert.equal((await ipc("get_asset", { id: firstId })).rating, 0);
    app.check("a plugin without library.write cannot change files");

    // The service runs hidden from start-up, hears about the selection and
    // the library, and cannot read files without library.read.
    await tile(svgs[1].id).click();
    const stored = join(data, "plugin-data", "demo-service.json");
    const service = async () =>
      existsSync(stored) ? JSON.parse(await readFile(stored, "utf8")) : {};
    await browser.waitUntil(
      async () => {
        const state = await service();
        return state.selected === 1 && state.media;
      },
      { timeout: 20000, timeoutMsg: "the service saw the selection" },
    );
    const state = await service();
    assert.equal(state.media, "blocked", "no library.read, no file contents");
    assert.equal(state.shared, null, "plugins do not share browser storage");
    assert.equal(
      state.own,
      "service",
      "a plugin keeps its own browser storage",
    );
    assert.equal(state.location, null, "no library.read, no location");
    assert.ok(state.library > 0, "the tag edit reached it as libraryChanged");
    app.check(
      "a service plugin follows the selection and the library; without library.read it cannot read files; its browser storage is its own",
    );

    // The inspector panel shows for SVG files, in a frame that cannot reach
    // the app's commands or open windows. It stays loaded when the selection
    // moves on, and loads again when its plugin is reinstalled.
    const frame = () => browser.$(".plugin-inspector-panel iframe");
    const inFrame = async (read) => {
      await browser.switchFrame(await frame());
      try {
        return await read();
      } finally {
        await browser.switchFrame(null);
      }
    };
    const text = (id) => browser.$(`#${id}`).getText();
    await frame().waitForDisplayed();
    // The mounted panel can still show the previous asset while the
    // debounced selection update reaches it.
    await browser.waitUntil(() =>
      inFrame(
        async () =>
          (await text("name")) === svgs[1].name &&
          (await text("media")) !== "" &&
          (await text("popup")) !== "",
      ),
    );
    const first = await inFrame(async () => ({
      name: await text("name"),
      ipc: await text("ipc"),
      popup: await text("popup"),
      media: await text("media"),
      token: await text("token"),
    }));
    assert.deepEqual(first, {
      name: svgs[1].name,
      ipc: "blocked",
      popup: "blocked",
      media: "読める",
      token: first.token,
    });
    await browser.saveScreenshot(join(run, "plugin-inspector.png"));
    await tile(svgs[2].id).click();
    await browser.waitUntil(
      () => inFrame(async () => (await text("name")) === svgs[2].name),
      { timeoutMsg: "the panel follows the selection" },
    );
    assert.equal(
      await inFrame(() => text("token")),
      first.token,
      "the panel is not loaded again for each selection",
    );
    // A new copy of the plugin (the test's own file, so it is expected to change).
    const newPanel = join(run, "plugin-src", "demo-panel", "panel.html");
    app.files.set(newPanel, Buffer.from(panelPage("v2")));
    await writeFile(newPanel, panelPage("v2"));
    await ipc("install_plugin", {
      path: join(run, "plugin-src", "demo-panel"),
    });
    await browser.waitUntil(
      () => inFrame(async () => (await text("version")) === "v2"),
      { timeoutMsg: "a reinstalled plugin's panel shows its new page" },
    );
    await tile(demo.id).click();
    await browser.waitUntil(
      async () => !(await browser.$(".plugin-inspector-panel").isExisting()),
      { timeoutMsg: "the SVG panel is not shown for other formats" },
    );
    app.check(
      "inspector plugin: shown for its formats only, in a frame without app access or windows; follows the selection without loading again; reloads when reinstalled",
    );

    // Menu items for some formats follow every selected file's format.
    const ctrlClick = async (id) => {
      await browser.performActions([
        {
          type: "key",
          id: "multi",
          actions: [{ type: "keyDown", value: "" }],
        },
      ]);
      await tile(id).click();
      await browser.releaseActions();
    };
    await tile(svgs[0].id).click();
    await ctrlClick(demo.id);
    await pluginMenu(svgs[0].id);
    await browser.waitUntil(async () =>
      (await menu().getText()).includes("タグを付ける"),
    );
    assert.ok(
      !(await menu().getText()).includes("SVG だけ"),
      "an SVG-only item is left out when a DEMO file is selected too",
    );
    await browser.keys("Escape");
    await tile(svgs[0].id).click();
    await ctrlClick(svgs[1].id);
    await pluginMenu(svgs[0].id);
    await browser.waitUntil(
      async () =>
        (await menu().$("button*=SVG だけ").isExisting()) &&
        (await menu().$("button*=SVG だけ").isEnabled()),
      { timeoutMsg: "the SVG-only item for two SVG files" },
    );
    await menu().$("button*=SVG だけ").click();
    await toastSays("svg 2 件", "the SVG-only item ran on both files");
    app.check(
      "plugin menu items for some formats are offered only when every selected file has one",
    );

    // The log of a plugin's pages, in the plugin center.
    await openCenter();
    await row("demo-window").$("button=ログ").click();
    await browser.waitUntil(
      async () =>
        (await row("demo-window").$(".plugin-log").getText()).includes(
          "ran tag 1",
        ),
      { timeoutMsg: "the window's console output is in the log" },
    );
    await browser.saveScreenshot(join(run, "plugin-log.png"));

    // Off again: the demo file leaves the list (and stays registered).
    await formatSwitch().click();
    await browser.waitUntil(async () => !(await formatSwitch().isSelected()));
    await browser.keys("Escape");
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 4,
    );
    app.check(
      "plugin center shows a plugin's log; turning a format plugin off hides its files",
    );

    // A plugin adds a file from outside the library.
    await tile(svgs[0].id).click();
    await pluginMenu(svgs[0].id);
    await menu().$("button*=ファイルを追加").click();
    await browser.waitUntil(
      async () =>
        (await ipc("search_assets", { request: {} })).items.some(
          (a) => a.name === "added.svg",
        ),
      { timeout: 30000, timeoutMsg: "the plugin's file was added" },
    );
    app.check("a plugin with library.write adds files where they are");

    // Removing a plugin removes what it kept: installed again, it starts
    // afresh (its storage file and its origin's browser storage are gone).
    await ipc("remove_plugin", { id: "demo-service" });
    assert.ok(!existsSync(stored), "the removed plugin's storage file is gone");
    await ipc("install_plugin", {
      path: join(run, "plugin-src", "demo-service"),
    });
    await browser.waitUntil(async () => existsSync(stored), {
      timeout: 20000,
      timeoutMsg: "the reinstalled service runs",
    });
    assert.equal(
      (await service()).fresh,
      true,
      "the reinstalled plugin's browser storage starts empty",
    );
    app.check(
      "removing a plugin clears its storage file and browser storage; installed again it starts afresh",
    );

    // From the plugin center's own buttons: a zip, and a template made in a
    // chosen folder. The test answers the system's file dialog ahead.
    const answerDialog = (answer) =>
      browser.execute((answer) => {
        window.__eaglecloneDialogAnswers = [answer];
      }, answer);
    await openCenter();
    await answerDialog(join(run, "plugin-src", "demo-zip.zip"));
    await center().$("button*=zip から追加").click();
    await row("demo-zip").waitForDisplayed({
      timeoutMsg: "the zip's plugin is listed",
    });
    assert.ok(
      existsSync(join(data, "plugins", "demo-zip", "plugin.json")),
      "the zip was unpacked into the user plugins",
    );
    // Added, it asks right away to be turned on with what it asks for.
    const confirmDialog = () => browser.$(".confirm-dialog");
    const zipSwitch = () => row("demo-zip").$('[role="switch"]');
    await confirmDialog().waitForDisplayed({
      timeoutMsg: "adding a plugin with permissions asks to turn it on",
    });
    assert.match(await confirmDialog().getText(), /追加しました/);
    assert.ok(
      await browser.execute(() => {
        const dialog = document.querySelector(".confirm-dialog");
        const r = dialog.getBoundingClientRect();
        return dialog.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        );
      }),
      "the confirmation shows above the plugin center",
    );
    await browser.saveScreenshot(join(run, "plugin-permissions.png"));
    await confirmDialog().$("button=オンにする").click();
    await browser.waitUntil(async () => zipSwitch().isSelected());
    // An update asking for more is off until agreed again, the new one marked.
    await ipc("install_plugin", {
      path: join(run, "plugin-src", "demo-zip-2.zip"),
    });
    await center().$("button*=読み込み直す").click();
    await browser.waitUntil(async () => !(await zipSwitch().isSelected()), {
      timeoutMsg: "an update asking for more permissions turns the plugin off",
    });
    await zipSwitch().click();
    await confirmDialog().waitForDisplayed();
    {
      const asked = await confirmDialog().getText();
      assert.match(asked, /新しい権限/);
      assert.match(asked, /ライブラリを変更（新規）/);
      assert.doesNotMatch(asked, /ネットワーク（新規）/);
    }
    await confirmDialog().$("button=オンにする").click();
    await browser.waitUntil(async () => zipSwitch().isSelected());
    await center().$(".nav-row*=開発").click();
    const template = () => center().$(".plugin-template");
    await template().$("label*=名前").$("input").setValue("ひな形試験");
    await template().$("label*=id").$("input").setValue("demo-template");
    await answerDialog(join(run, "plugin-dev"));
    await template().$("button*=作成先を選んで作成").click();
    await row("demo-template").waitForDisplayed({
      timeoutMsg: "the template is linked as a development plugin",
    });
    for (const file of ["plugin.json", "index.html"])
      assert.ok(existsSync(join(run, "plugin-dev", "demo-template", file)));
    await browser.keys("Escape");
    await center().waitForExist({ reverse: true });
    app.check(
      "plugin center: a zip added with its button is unpacked, listed and asks to be turned on with its permissions; an update asking for more waits again, the new one marked; a template made from the developer page is written and linked",
    );
  },
);
