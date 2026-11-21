// The built-in SVG plugin in the real app: turned on in the plugin center,
// its inspector panel (size, colours), its viewer (zoom, background, source,
// Escape), and its right-click items (copy the code, export PNGs, tidy the
// markup). The tidied file is put back at the end, so the generated
// originals are checked unchanged as usual.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

/** An SVG as drawing programs leave them: comments, metadata, editor data. */
const LOGO = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<svg
   xmlns="http://www.w3.org/2000/svg"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   width="120" height="80" viewBox="0 0 120 80"
   inkscape:version="1.3" sodipodi:docname="logo.svg">
  <sodipodi:namedview id="namedview1" pagecolor="#ffffff" inkscape:zoom="2.5"/>
  <metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata>
  <defs/>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer">
    <rect width="120" height="80" fill="#E5484D"/>
    <circle cx="40.123456" cy="40.987654" r="22.5" fill="rgb(47, 138, 233)" stroke="white" stroke-width="3"/>
    <path d="M70.111111 20 L100.555555 60 L70 60 Z" style="fill:#2f8ae9;stroke:none"/>
    <g></g>
  </g>
</svg>
`;

const clipboard = () =>
  execFileSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], {
    encoding: "utf8",
  }).replace(/\r?\n$/, "");

await withApp(
  "svg-plugin",
  {
    port: 4561,
    build: (folder) =>
      new Map([
        ...studies(folder, 2),
        [join(folder, "logo.svg"), Buffer.from(LOGO)],
      ]),
  },
  async (app) => {
    const { browser, ipc, run, originals } = app;
    await app.waitTiles(3);
    const all = async () => (await ipc("search_assets", { request: {} })).items;
    const logo = (await all()).find((a) => a.name === "logo.svg");
    const tile = () => browser.$(`.tile[data-asset-id="${logo.id}"]`);
    const toast = () => browser.$(".toast");
    const toastSays = (text, timeoutMsg) =>
      browser.waitUntil(
        async () =>
          (await toast().isExisting()) &&
          (await toast().getText()).includes(text),
        { timeout: 20000, timeoutMsg },
      );

    // Off at first: SVG opens in the app's own preview, as before.
    await browser.$('[aria-label="プラグイン"]').click();
    await browser.$("button=プラグインセンター").click();
    const center = browser.$(".plugin-center");
    await center.waitForDisplayed();
    const row = center.$('[data-plugin-id="svg"]');
    assert.ok((await row.getText()).includes("ビルトイン"));
    await row.$('[aria-label="SVGを有効にする"]').click();
    await browser.waitUntil(
      async () =>
        (await ipc("list_plugins")).plugins.find((p) => p.manifest.id === "svg")
          .enabled,
    );
    await browser.keys("Escape");
    await center.waitForExist({ reverse: true });
    assert.equal(
      (await all()).length,
      3,
      "SVG files stay registered as before",
    );
    app.check(
      "the built-in SVG plugin is turned on in the plugin center; files stay as they were",
    );

    // The inspector panel: size, viewBox, elements, colours (click copies).
    await tile().click();
    const panel = () => browser.$(".plugin-inspector-panel iframe");
    await panel().waitForDisplayed({
      timeoutMsg: "the SVG panel shows for an SVG",
    });
    await browser.switchFrame(await panel());
    try {
      await browser.waitUntil(
        async () => (await browser.$("#facts").getText()).includes("viewBox"),
        {
          timeoutMsg: "the panel shows the facts",
        },
      );
      const facts = await browser.$("#facts").getText();
      assert.match(facts, /120 × 80/);
      assert.match(facts, /0 0 120 80/);
      assert.equal(
        await browser.executeAsync((done) => {
          window.eagleclone.items
            .selected()
            .then((assets) =>
              window.eagleclone.inspector.setFields(assets[0].id, [
                { label: "viewBox", value: "0 0 120 80", copy: true },
              ]),
            )
            .then(
              () => done("applied"),
              (error) => done(String(error)),
            );
        }),
        "applied",
      );
      const colors = await browser
        .$$(".swatch")
        .map((s) => s.getAttribute("data-color"));
      assert.deepEqual(
        [...colors].sort(),
        ["#2f8ae9", "#e5484d", "#ffffff"],
        "colours from attributes, rgb() and style, normalised; page colours of the editor are not drawn",
      );
      await browser.$('.swatch[data-color="#e5484d"]').click();
      await browser.waitUntil(async () =>
        (await browser.$("#status").getText()).includes("コピー"),
      );
      assert.equal(
        await browser.executeAsync((done) => {
          window.eagleclone.ui.setPanelHeight(260).then(
            () => done("applied"),
            (error) => done(String(error)),
          );
        }),
        "applied",
      );
    } finally {
      await browser.switchFrame(null);
    }
    assert.equal(clipboard(), "#e5484d");
    await browser.$(".inspector-plugin-info").waitForDisplayed();
    assert.match(
      await browser.$(".inspector-plugin-info").getText(),
      /viewBox\s+0 0 120 80/,
    );
    await browser.waitUntil(
      async () => (await panel().getSize()).height === 260,
    );
    await browser.saveScreenshot(join(run, "svg-inspector.png"));
    app.check(
      "inspector panel: size, viewBox and the colours used; a colour is copied with a click",
    );

    // The viewer: opened in place of the preview, zoom, background, source.
    await tile().doubleClick();
    const viewer = () => browser.$(".plugin-viewer");
    await viewer().waitForDisplayed({ timeoutMsg: "the SVG viewer opens" });
    await browser.switchFrame(await viewer());
    try {
      await browser
        .$("#message")
        .waitForDisplayed({ reverse: true, timeoutMsg: "the SVG is drawn" });
      await browser.$("#actual").click();
      assert.equal(await browser.$("#zoom").getText(), "100%");
      assert.equal(
        await browser
          .$("#image")
          .getCSSProperty("width")
          .then((p) => p.value),
        "120px",
      );
      await browser.$("#in").click();
      await browser.$("#in").click();
      assert.equal(await browser.$("#zoom").getText(), "200%");
      assert.equal(
        await browser
          .$("#image")
          .getCSSProperty("width")
          .then((p) => p.value),
        "240px",
      );
      await browser.$('[data-bg="black"]').click();
      assert.match(await browser.$("#stage").getAttribute("class"), /bg-black/);
      await browser.$("#toggle-code").click();
      await browser.$("#source").waitForDisplayed();
      assert.match(await browser.$("#code").getText(), /sodipodi:namedview/);
      // The narrower stage keeps the zoomed drawing in its middle.
      await browser.waitUntil(
        async () => {
          const [image, stage] = await browser.execute(() =>
            ["image", "stage"].map((id) => {
              const r = document.getElementById(id).getBoundingClientRect();
              return [r.left + r.width / 2, r.top + r.height / 2];
            }),
          );
          return (
            Math.abs(image[0] - stage[0]) < 2 &&
            Math.abs(image[1] - stage[1]) < 2
          );
        },
        { timeoutMsg: "the drawing stays centred when the source opens" },
      );
      assert.ok(
        (await browser.$$("#code .t").length) > 5,
        "tags are highlighted",
      );
      await browser.saveScreenshot(join(run, "svg-viewer.png"));
      // Escape inside the viewer goes back to the list.
      await browser.$("#stage").click();
      await browser.keys("Escape");
    } finally {
      await browser.switchFrame(null);
    }
    await viewer().waitForExist({
      reverse: true,
      timeoutMsg: "Escape in the viewer closes it",
    });
    app.check(
      "viewer: drawn at the zoom (not scaled), background and highlighted source; Escape closes it",
    );

    // Right-click → プラグイン → SVG コードをコピー: done out of sight.
    const handles = await browser.getWindowHandles();
    const pluginItem = async (label) => {
      await tile().click({ button: "right" });
      const menu = browser.$(".catalog-context-menu");
      await menu.$("button*=プラグイン").click();
      await menu.$(`button*=${label}`).click();
    };
    await pluginItem("SVG コードをコピー");
    await toastSays("SVG コードをコピーしました", "the code was copied");
    assert.equal(clipboard().replace(/\r\n/g, "\n"), LOGO, "the file exactly");
    assert.deepEqual(
      await browser.getWindowHandles(),
      handles,
      "no window was opened to copy",
    );
    app.check(
      "right-click → SVG コードをコピー copies the file's code without opening a window",
    );

    // PNG export in the plugin's window.
    /** Runs `body` inside the plugin's tool window (its frame). */
    const inToolWindow = async (body) => {
      const main = await browser.getWindowHandle();
      let tool;
      await browser.waitUntil(
        async () => {
          tool = (await browser.getWindowHandles()).find(
            (h) => !handles.includes(h),
          );
          return !!tool;
        },
        { timeoutMsg: "the plugin's window opens" },
      );
      await browser.switchToWindow(tool);
      try {
        await browser.switchFrame(await browser.$("iframe"));
        return await body();
      } finally {
        await browser.switchToWindow(main);
      }
    };
    await pluginItem("PNG として書き出す");
    await inToolWindow(async () => {
      await browser.$("#export").waitForDisplayed();
      assert.match(await browser.$("#export-rows").getText(), /logo\.svg/);
      await browser.$('[data-scale="2"]').click();
      assert.match(await browser.$("#export-rows").getText(), /240 × 160/);
      await browser.$("#export-run").click();
      await browser.waitUntil(async () =>
        (await browser.$("#export-note").getText()).includes("書き出しました"),
      );
      assert.match(await browser.$("#export-rows").getText(), /logo@2x\.png/);
      await browser.saveScreenshot(join(run, "svg-export.png"));
      await browser.$("button=閉じる").click();
    });
    const png = join(originals, "logo@2x.png");
    assert.ok(existsSync(png));
    const bytes = await readFile(png);
    assert.deepEqual(
      [bytes.readUInt32BE(16), bytes.readUInt32BE(20)],
      [240, 160],
    );
    await browser.waitUntil(
      async () => (await all()).some((a) => a.name === "logo@2x.png"),
      {
        timeout: 30000,
        timeoutMsg: "the PNG is registered",
      },
    );
    app.check(
      "right-click → PNG として書き出す: a 2× PNG next to the SVG, registered",
    );

    // Tidying: shown before and after, then written over the original.
    await pluginItem("SVG を整理");
    await inToolWindow(async () => {
      await browser.$("#optimize").waitForDisplayed();
      await browser.waitUntil(async () =>
        (await browser.$("#optimize-note").getText()).includes("書き換えます"),
      );
      const plan = await browser.$("#optimize-rows").getText();
      assert.match(plan, /コメント 1/);
      assert.match(plan, /metadata 1/);
      assert.match(plan, /編集ソフト/);
      await browser.saveScreenshot(join(run, "svg-optimize.png"));
      await browser.$("#optimize-run").click();
      await browser.waitUntil(async () =>
        (await browser.$("#optimize-rows").getText()).includes("保存しました"),
      );
      await browser.keys("Escape");
    });
    const tidied = await readFile(join(originals, "logo.svg"), "utf8");
    assert.ok(
      tidied.length < LOGO.length * 0.75,
      `smaller: ${tidied.length} < ${LOGO.length}`,
    );
    for (const gone of [
      "<!--",
      "sodipodi",
      "inkscape",
      "<metadata",
      "<defs",
      "<g></g>",
      "40.123456",
    ])
      assert.ok(!tidied.includes(gone), `${gone} removed`);
    for (const kept of [
      'fill="#E5484D"',
      'viewBox="0 0 120 80"',
      "<circle",
      "<path",
      'cx="40.123"',
    ])
      assert.ok(tidied.includes(kept), `${kept} kept`);
    assert.ok(
      (await ipc("list_document_backups", { id: logo.id })).length > 0,
      "a backup copy is kept",
    );
    const after = await ipc("get_asset", { id: logo.id });
    assert.equal(after.path, logo.path, "the same file, with its ID");
    await browser.waitUntil(
      async () =>
        (await ipc("get_asset", { id: logo.id })).size ===
        Buffer.byteLength(tidied),
      {
        timeoutMsg: "the library follows the new size",
      },
    );
    app.check(
      "right-click → SVG を整理: editor data, comments and empty groups removed, decimals rounded; the original rewritten in place with a backup",
    );

    // Back as generated (the check after the body compares the originals).
    await writeFile(join(originals, "logo.svg"), LOGO);
  },
);
