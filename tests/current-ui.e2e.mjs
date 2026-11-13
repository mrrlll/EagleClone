import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { remote } from "webdriverio";

// One bounded workflow in an isolated real WebView2 app. Only generated files
// are used; this does not read clipboard contents or capture the desktop.
const root = resolve(import.meta.dirname, "..");
const run = await mkdtemp(join(root, "target", "app-review-"));
const data = join(run, "library");
const originals = join(run, "Studio Studies");
await mkdir(originals);
await mkdir(data);
const files = new Map();
const colors = [
  ["#d5c8ad", "#384b45", "#b2634a"],
  ["#bbc9ca", "#244658", "#d6a36f"],
  ["#ddc4ba", "#784f55", "#a2a995"],
  ["#c5c7b5", "#466450", "#e2d4a4"],
  ["#b7b5bf", "#514d6c", "#d4a09c"],
  ["#d5cfbb", "#67523b", "#9caa9f"],
];
for (let i = 0; i < 24; i++) {
  const [bg, ink, accent] = colors[i % colors.length];
  const height = [440, 360, 500, 400][i % 4];
  const content = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="${height}"><rect width="320" height="${height}" fill="${bg}"/><path d="M65 ${height - 45}V150a95 95 0 0 1 190 0v${height - 195}z" fill="${ink}"/><circle cx="${120 + i * 3}" cy="${height - 150}" r="65" fill="${accent}"/><path d="M0 ${height - 90} 320 ${height - 140}v140H0z" fill="${accent}" opacity=".5"/></svg>`;
  files.set(
    join(originals, `${String(i + 1).padStart(2, "0")} Studio ${i + 1}.svg`),
    Buffer.from(content),
  );
}
await mkdir(join(originals, "Subfolder"));
files.set(
  join(originals, "Subfolder", "Nested.svg"),
  Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#749198"/></svg>',
  ),
);
files.set(
  join(originals, "Animated.gif"),
  await readFile(join(root, "crates/catalog/tests/fixtures/hover.gif")),
);
files.set(
  join(originals, "Animated.png"),
  await readFile(join(root, "crates/catalog/tests/fixtures/hover.apng")),
);

const firstSource = [...files.keys()][0];
files.set(join(originals, "25 Studio copy.svg"), files.get(firstSource));
function pdf() {
  const stream = (text) =>
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /Outlines 8 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 120] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
    stream(
      "0.9 0.8 0.7 rg 0 0 160 120 re f BT /F1 12 Tf 0 0 0 rg 15 65 Td (First document page) Tj ET",
    ),
    stream(
      "0.7 0.8 0.9 rg 0 0 100 200 re f BT /F1 10 Tf 0 0 0 rg 10 160 Td (Second page) Tj ET",
    ),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Outlines /First 9 0 R /Last 9 0 R /Count 2 >>",
    "<< /Title (Chapter one) /Parent 8 0 R /Dest [3 0 R /Fit] /First 10 0 R /Last 10 0 R /Count 1 >>",
    "<< /Title (Second section) /Parent 9 0 R /Dest [4 0 R /Fit] >>",
  ];
  let text = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(text));
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = Buffer.byteLength(text);
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((offset) => {
    text += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  return Buffer.from(
    text +
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`,
  );
}
files.set(join(originals, "二ページ.pdf"), pdf());
for (const [path, bytes] of files) await writeFile(path, bytes);
const driver = spawn(
  join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
  [
    "--port",
    "4457",
    "--native-port",
    "4458",
    "--native-driver",
    join(root, "target/webdriver/msedgedriver.exe"),
  ],
  {
    windowsHide: true,
    env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: data },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let log = "",
  browser;
driver.stdout.on("data", (v) => {
  log += v;
});
driver.stderr.on("data", (v) => {
  log += v;
});
const options = {
  hostname: "127.0.0.1",
  port: 4457,
  logLevel: "error",
  connectionRetryCount: 0,
  connectionRetryTimeout: 30000,
  capabilities: {
    "tauri:options": { application: join(root, "target/debug/eagleclone.exe") },
  },
};
const report = { run, checks: [] };
async function ipc(command, args = {}) {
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
}
async function waitTiles(count) {
  await browser.waitUntil(
    async () => (await browser.$$(".tile img")).length >= count,
    { timeout: 30000 },
  );
}
async function createCollection(name, parent = "") {
  const details = await browser.$(".collection-create");
  if (!(await details.getAttribute("open"))) await details.$("summary").click();
  await details.$('[aria-label="フォルダ名"]').setValue(name);
  await details
    .$('[aria-label="親フォルダ"]')
    .selectByAttribute("value", parent);
  await details.$("button=作成").click();
  await browser.waitUntil(async () =>
    (await ipc("collections")).some((c) => c.name === name),
  );
  return (await ipc("collections")).find((c) => c.name === name);
}
try {
  for (let n = 0; n < 100; n++) {
    try {
      if ((await fetch("http://127.0.0.1:4457/status")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  browser = await remote(options);
  await browser.$("h1").waitForDisplayed({ timeout: 20000 });
  assert.ok((await stat(join(data, "webview"))).isDirectory());
  const job = await ipc("register_sources", { paths: [originals] });
  await browser.waitUntil(
    async () => {
      const state = (await ipc("list_jobs")).find((j) => j.id === job);
      return state && ["completed", "failed"].includes(state.state);
    },
    { timeout: 45000 },
  );
  const info = (await ipc("list_jobs")).find((j) => j.id === job);
  assert.equal(info.failure_count, 0);
  await waitTiles(8);
  assert.equal(await browser.$(".tile .format-label").getText(), "SVG");
  await browser.$('[aria-label="表示と並べ替え"]').click();
  await browser.$('[aria-label="タイル"]').click();
  await browser.$('[aria-label="表示と並べ替え"]').click();
  await browser.$(".tile").click();
  const selectedId = await browser
    .$(".tile.selected")
    .getAttribute("data-asset-id");
  await browser.$('[aria-label="評価 4"]').click();
  // Tags go through the picker: type, Enter creates; it stays open for more.
  await browser.$('.inspector [aria-label="タグを追加"]').click();
  const picker = () => browser.$(".tag-picker");
  await picker().waitForDisplayed();
  await browser.$('[aria-label="タグを検索"]').setValue("色彩");
  await picker().$(".tag-picker-create*=色彩").waitForDisplayed();
  await browser.keys("Enter");
  await browser.$('[aria-label="タグを検索"]').setValue("スタディ");
  await browser.keys("Enter");
  await browser.$(".inspector").$(".tag-chip*=スタディ").waitForDisplayed();
  await browser.saveScreenshot(join(run, "tag-picker.png"));
  await browser.keys("Escape");
  await picker().waitForExist({ reverse: true });
  await browser.$(".inspector textarea").setValue("配色と形の検討");
  // The inspector saves on its own shortly after the last edit.
  await browser.waitUntil(async () => {
    const saved = await ipc("get_asset", { id: selectedId });
    return (
      saved.rating === 4 &&
      saved.tags === "色彩,スタディ" &&
      saved.note === "配色と形の検討"
    );
  });
  report.checks.push("register, masonry, rating, Japanese tags and note");
  // On another file: recent tags are one click away, kana-insensitive search
  // finds existing tags, and a checked tag clicks off again.
  const other = (await browser.$$(".tile"))[1];
  await other.click();
  const otherId = await other.getAttribute("data-asset-id");
  await browser.$('.inspector [aria-label="タグを追加"]').click();
  await picker().waitForDisplayed();
  assert.match(await picker().getText(), /最近\s*\(2\)/);
  await picker().$("button*=色彩").click();
  await browser.$('[aria-label="タグを検索"]').setValue("すたでぃ");
  const match = await picker().$(".tag-picker-item*=スタディ");
  await match.waitForDisplayed();
  assert.equal(await picker().$(".tag-picker-create").isExisting(), false, "no create for an existing tag");
  await browser.keys("Enter");
  await browser.waitUntil(
    async () => (await ipc("get_asset", { id: otherId })).tags === "色彩,スタディ",
    { timeoutMsg: "recent click and kana search added the tags" },
  );
  const checked = await picker()
    .$$(".tag-picker-item")
    .find(
      async (item) =>
        (await item.getAttribute("aria-selected")) === "true" &&
        (await item.getText()) === "色彩",
    );
  await checked.click();
  await browser.waitUntil(
    async () => (await ipc("get_asset", { id: otherId })).tags === "スタディ",
    { timeoutMsg: "clicking a checked tag removes it" },
  );
  await browser.$(".library-header").click();
  await picker().waitForExist({ reverse: true });
  report.checks.push("tag picker: recent tags, kana-insensitive search, toggle off, outside click closes");
  // The on-screen width of the popup image, every frame for a while.
  const sampleWidths = (ms) =>
    browser.execute((ms) => {
      window.__widths = [];
      window.__sampled = false;
      // Counts from the first frame with an image (opening can take a while
      // to start under WebDriver), and gives up after a few seconds.
      const begun = performance.now();
      let start = null;
      const tick = () => {
        const now = performance.now();
        const image =
          document.querySelector(".image-popup .full-image[data-loaded]") ||
          document.querySelector(".image-popup-placeholder") ||
          document.querySelector(".image-popup .full-image");
        if (image) {
          start ??= now;
          window.__widths.push(Math.round(image.getBoundingClientRect().width));
        }
        if ((start === null || now - start < ms) && now - begun < 5000)
          requestAnimationFrame(tick);
        else window.__sampled = true;
      };
      requestAnimationFrame(tick);
    }, ms);
  const widths = async () => {
    await browser.waitUntil(() => browser.execute(() => window.__sampled), {
      timeout: 6000,
    });
    return browser.execute(() => window.__widths);
  };
  const tileWidth = await browser.$(".tile img").getSize("width");
  await sampleWidths(600);
  await browser.$(".tile").doubleClick();
  await browser.$(".image-popup").waitForDisplayed();
  const opening = await widths();
  const finalWidth = opening.at(-1);
  assert.ok(
    Math.abs(opening[0] - tileWidth) < finalWidth * 0.2 && opening[0] < finalWidth,
    `opens from the tile size: ${opening.join(",")} (tile ${tileWidth})`,
  );
  assert.ok(
    new Set(opening.filter((w) => w > opening[0] && w < finalWidth)).size >= 3,
    `grows through several frames: ${opening.join(",")}`,
  );
  await sampleWidths(500);
  await browser.$(".image-popup-stage").moveTo();
  await browser.execute(() =>
    document.querySelector(".image-popup-stage").dispatchEvent(
      new WheelEvent("wheel", { deltaY: -400, clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true, cancelable: true }),
    ),
  );
  const zooming = await widths();
  const zoomed = zooming.at(-1);
  assert.ok(zoomed > finalWidth * 1.5, `wheel zooms in: ${zooming.join(",")}`);
  assert.ok(
    new Set(zooming.filter((w) => w > finalWidth && w < zoomed)).size >= 2,
    `zoom eases through frames: ${zooming.join(",")}`,
  );
  report.checks.push("image popup opens out of its tile and zooms smoothly");
  await browser.keys("Escape");
  await browser.$(".image-popup").waitForExist({ reverse: true });
  // Space opens the selected image and Space closes it again.
  await browser.$(".tile").click();
  await browser.keys("Space");
  await browser.$(".image-popup").waitForDisplayed();
  await browser.keys("Space");
  await browser.$(".image-popup").waitForExist({ reverse: true });
  await browser.pause(300);
  assert.equal(await browser.$(".image-popup").isExisting(), false, "stays closed");
  report.checks.push("Space opens the image preview and Space closes it");
  // Space opens the file under the mouse, not the selected one…
  const gridTiles = await browser.$$(".tile");
  const hoveredName = await gridTiles[2].$(".filename").getText();
  await browser.waitUntil(
    async () => {
      await gridTiles[2].moveTo({ xOffset: 4, yOffset: 4 });
      await gridTiles[2].moveTo();
      return (await gridTiles[2].$(".picture img").getCSSProperty("outline-color")).parsed.alpha > 0;
    },
    { timeout: 5000, timeoutMsg: "the hovered tile is framed" },
  );
  await browser.pause(150);
  await browser.saveScreenshot(join(run, "hover-tile.png"));
  await browser.keys("Space");
  await browser.$(".image-popup").waitForDisplayed();
  assert.equal(
    await browser.execute(() => document.querySelector(".image-popup h2")?.textContent),
    hoveredName,
    "Space opened the hovered file",
  );
  assert.equal(await browser.$(".tile.selected .filename").getText(), hoveredName);
  await browser.keys("Space");
  await browser.$(".image-popup").waitForExist({ reverse: true });
  // …until the keyboard moves the selection: then Space opens what it reached.
  await gridTiles[2].click();
  await browser.keys("ArrowRight");
  const keyed = await browser.$(".tile.selected .filename").getText();
  assert.notEqual(keyed, hoveredName);
  await browser.keys("Space");
  await browser.$(".image-popup").waitForDisplayed();
  assert.equal(
    await browser.execute(() => document.querySelector(".image-popup h2")?.textContent),
    keyed,
    "after arrow keys, Space opens the keyboard selection",
  );
  await browser.keys("Escape");
  await browser.$(".image-popup").waitForExist({ reverse: true });
  report.checks.push("Space opens the hovered file; after arrow keys, the keyboard selection; hovered tile is framed");
  for (const name of ["Animated.gif", "Animated.png"]) {
    await browser.$(".library-header").moveTo();
    await browser.$('[aria-label="画像を検索"]').setValue(name);
    await browser.waitUntil(
      async () =>
        (await browser.$$(".tile")).length === 1 &&
        (await browser.$(".tile .filename").getText()) === name,
    );
    await browser.pause(300); // let the one-tile layout settle before hovering
    await browser.$(".tile .picture").moveTo();
    await browser.$('.hover-animation[data-loaded="true"]').waitForDisplayed();
    const first = await browser.$(".hover-animation").getAttribute("src");
    await browser.saveScreenshot(
      join(run, name.endsWith(".gif") ? "gif-hover.png" : "apng-hover.png"),
    );
    await browser.$(".library-header").moveTo();
    await browser.$(".hover-animation").waitForExist({ reverse: true });
    await browser.pause(300); // let the one-tile layout settle before hovering
    await browser.$(".tile .picture").moveTo();
    await browser.$('.hover-animation[data-loaded="true"]').waitForDisplayed();
    assert.notEqual(
      await browser.$(".hover-animation").getAttribute("src"),
      first,
    );
  }
  await browser.$(".library-header").moveTo();
  await browser.$('[aria-label="画像を検索"]').click();
  await browser.performActions([
    {
      type: "key",
      id: "clear-animation-search",
      actions: [
        { type: "keyDown", value: "\uE009" },
        { type: "keyDown", value: "a" },
        { type: "keyUp", value: "a" },
        { type: "keyUp", value: "\uE009" },
        { type: "keyDown", value: "\uE003" },
        { type: "keyUp", value: "\uE003" },
      ],
    },
  ]);
  await browser.releaseActions();
  await waitTiles(8);
  report.checks.push(
    "popup Escape close; GIF/APNG hover load, stop on leave and fresh playback URL on re-entry",
  );

  await browser
    .$('[aria-label="参照フォルダ"]')
    .$("button*=Studio Studies")
    .click();
  await browser.$(".subfolder-card").waitForDisplayed();
  await browser.waitUntil(async () =>
    (await browser.$(".folder-content-heading").getText()).includes("(28)"),
  );
  await browser.saveScreenshot(join(run, "folder-browser.png"));
  await browser.$(".subfolder-card").doubleClick();
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 1);
  assert.ok((await browser.$(".tile").getText()).includes("Nested.svg"));
  await browser
    .$('[aria-label="参照フォルダ"]')
    .$("button*=Subfolder")
    .waitForDisplayed();
  await browser.$('[aria-label="前の場所に戻る"]').click();
  await browser.$(".subfolder-card").waitForDisplayed();
  await browser.$(".sidebar-views .nav-row").click();
  await waitTiles(8);
  report.checks.push(
    "Explorer folder cards, direct children only, sidebar tree sync and location return",
  );
  const parent = await createCollection("制作ノート");
  const child = await createCollection("色と形", parent.id);
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "色と形",
  );
  await browser.$('[aria-label="前の場所に戻る"]').click();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "制作ノート",
  );
  await browser.$('[aria-label="次の場所に進む"]').click();
  await browser.waitUntil(
    async () =>
      (await browser.$(".location-title strong").getText()) === "色と形",
  );
  await browser.$('[aria-label="絞り込み"]').click();
  await browser.$(".filter-bar").waitForDisplayed();
  await browser.$('[aria-label="絞り込み"]').click();
  const layout = await browser.execute(() => {
    const header = document
      .querySelector(".library-header")
      .getBoundingClientRect();
    return {
      height: header.height,
      fits: [...document.querySelectorAll(".library-header > *")].every((e) => {
        const r = e.getBoundingClientRect();
        return r.left >= header.left && r.right <= header.right + 1;
      }),
    };
  });
  const paneGaps = await browser.execute(() => {
    const box = (s) => document.querySelector(s).getBoundingClientRect();
    return [
      box("main").left - box(".sidebar").right,
      box(".inspector").left - box("main").right,
    ];
  });
  assert.ok(
    paneGaps.every((gap) => Math.abs(gap) < 1),
    "Panes must meet without a gutter",
  );
  report.checks.push("thumbnail format labels and no gaps between panes");
  assert.equal(layout.height, 50);
  assert.ok(layout.fits);
  report.checks.push(
    "single-row toolbar, view/filter menus and real back/forward location navigation",
  );
  await browser.$(".sidebar-views .nav-row").click();
  await waitTiles(8);
  await browser.$(".tile").click();
  await browser.$('[aria-label="フォルダに追加"]').click();
  assert.equal(
    (
      await browser.$$(
        ".inspector .metadata-editor, .inspector .multi-inspector form",
      )
    ).length,
    1,
    "Inspector must not retain a previous editor after collection navigation",
  );
  await browser.$(".membership-options").$("button*=色と形").click();
  await browser.waitUntil(async () =>
    (await ipc("asset_collections", { assetId: selectedId })).some(
      (c) => c.id === child.id,
    ),
  );
  await browser.$('[aria-label="色と形を編集"]').click();
  const editor = await browser.$(".collection-editor");
  await editor.waitForDisplayed();
  await editor.$("input").setValue("配色の参考");
  await editor.$("button=変更を保存").click();
  await editor.waitForDisplayed({ reverse: true });
  await browser
    .$(".membership-chip")
    .$("button*=配色の参考")
    .waitForDisplayed();
  report.checks.push(
    "collection create, hierarchy, membership, rename and inspector refresh",
  );
  await browser.$(".library-menu summary").click();
  await browser.$("button=重複を調べる").click();
  const duplicates = await browser.$(".duplicate-results");
  await duplicates.waitForDisplayed({ timeout: 30000 });
  await browser.waitUntil(async () =>
    (await duplicates.getText()).includes("1 組 · 2 件"),
  );
  await duplicates.$(".duplicate-item").click();
  const preview = await browser.$(".image-popup");
  await preview.waitForDisplayed();
  await browser.waitUntil(() =>
    browser.execute(() => {
      const img = document.querySelector(".image-popup .full-image");
      return !!img && img.complete && img.naturalWidth > 0;
    }),
  );
  assert.equal(await preview.$(".image-toolbar").isExisting(), false);
  const scaleBefore = Number(
    await preview.$(".image-popup-stage").getAttribute("data-scale"),
  );
  await browser.performActions([
    {
      type: "wheel",
      id: "image-zoom",
      actions: [
        {
          type: "scroll",
          x: 700,
          y: 400,
          deltaX: 0,
          deltaY: -200,
          duration: 100,
        },
      ],
    },
  ]);
  await browser.releaseActions();
  await browser.waitUntil(
    async () =>
      Number(await preview.$(".image-popup-stage").getAttribute("data-scale")) >
      scaleBefore,
  );
  await preview.$(".image-popup-stage").click({ button: "right" });
  await browser.$(".image-context-menu").waitForDisplayed();
  await browser.$(".image-context-menu").$("button*=画面に合わせる").click();
  await browser.$(".image-context-menu").waitForExist({ reverse: true });
  await browser.saveScreenshot(join(run, "image-popup.png"));
  await preview.$(".image-popup-stage").click();
  await preview.waitForExist({ reverse: true });
  report.checks.push(
    "image-only popup, wheel zoom, right-click actions and click-to-close",
  );
  const jobs = await browser.$(".jobs");
  if (!(await jobs.getAttribute("open"))) await jobs.$("summary").click();
  await jobs.$("button=結果を開く").click();
  await duplicates.waitForDisplayed();
  await duplicates.$('[aria-label="重複一覧を閉じる"]').click();
  await jobs.$("summary").click();
  report.checks.push(
    "duplicate results, current item preview and reopen without rescanning",
  );
  await browser.$('[aria-label="画像を検索"]').setValue("二ページ");
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 1);
  // pdf.js's stylesheet must not touch the app around the reader: it once
  // resized and shifted the left pane, and that stayed after closing the PDF.
  const paneLayout = () =>
    browser.execute(() => {
      const box = (selector) => {
        const r = document.querySelector(selector).getBoundingClientRect();
        return [r.left, r.top, r.width, r.height].map(Math.round).join(",");
      };
      const style = getComputedStyle(document.querySelector(".sidebar"));
      return {
        sidebar: box(".sidebar"),
        inspector: box(".inspector"),
        sidebarBorder: style.borderTopWidth + " " + style.borderRadius,
        colorScheme: getComputedStyle(document.documentElement).colorScheme,
      };
    });
  const before = await paneLayout();
  await browser.$(".tile").doubleClick();
  const pdfDialog = await browser.$(".pdf-reader");
  await pdfDialog.waitForDisplayed();
  await browser
    .$('[aria-label="PDFの次のページ"]')
    .waitForEnabled({ timeout: 30000 });
  await browser.$(".pdf-outline").waitForDisplayed();
  await browser.$('[aria-label="Chapter oneを折りたたむ"]').click();
  assert.equal(
    await browser.$(".pdf-outline").$("button=Second section").isExisting(),
    false,
  );
  await browser.$('[aria-label="Chapter oneを展開"]').click();
  await browser.$(".pdf-outline").$("button=Second section").click();
  report.checks.push(
    "PDF outline hierarchy, collapse/expand and destination navigation",
  );
  await browser.waitUntil(
    async () =>
      (await browser.$('[aria-label="PDFのページ番号"]').getValue()) === "2",
  );
  await browser.waitUntil(
    async () => (await browser.$$(".pdf-reader .textLayer span")).length >= 2,
    { timeout: 30000 },
  );
  const selectedText = await browser.execute(() => {
    const span = [
      ...document.querySelectorAll(".pdf-reader .textLayer span"),
    ].find((s) => s.textContent.includes("Second"));
    if (!span) return "";
    const range = document.createRange();
    range.selectNodeContents(span);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  assert.ok(selectedText.includes("Second"));
  assert.equal((await browser.$$(".pdfViewer .page")).length, 2);
  await browser.$('[aria-label="PDF内を検索"]').setValue("Second");
  await browser.waitUntil(
    async () => (await browser.$$(".pdf-reader .highlight")).length > 0,
  );
  await browser.saveScreenshot(join(run, "pdf-reader.png"));
  assert.equal(
    await browser.execute(
      () => document.querySelector(".pdf-reader").parentElement.tagName,
    ),
    "MAIN",
  );
  assert.equal(await browser.$(".sidebar").isDisplayed(), true);
  assert.equal(await browser.$(".inspector").isDisplayed(), true);
  assert.deepEqual(await paneLayout(), before, "panes unchanged while the PDF is open");
  const edges = await browser.execute(() => {
    const m = document.querySelector("main").getBoundingClientRect();
    const s = document.querySelector(".sidebar").getBoundingClientRect();
    return { mainLeft: Math.round(m.left), sidebarRight: Math.round(s.right) };
  });
  assert.ok(
    edges.mainLeft >= edges.sidebarRight - 1,
    "centre pane overlaps the sidebar: " + JSON.stringify(edges),
  );
  await browser.keys("Escape");
  await browser.$(".pdf-reader").waitForExist({ reverse: true });
  assert.deepEqual(await paneLayout(), before, "panes unchanged after closing the PDF");
  await browser.$(".tile").waitForDisplayed();
  await browser.$(".tile").doubleClick();
  await browser.$(".pdf-reader").waitForDisplayed();
  await browser.$(".sidebar-views .nav-row").click();
  await browser.$(".pdf-reader").waitForExist({ reverse: true });
  await browser.$(".tile").doubleClick();
  await browser.$(".pdf-reader").waitForDisplayed();
  await browser.$('[aria-label="フォルダの一覧に戻る"]').click();
  await browser.$(".pdf-reader").waitForExist({ reverse: true });
  report.checks.push(
    "PDF embedded in center pane without disturbing the side panes; Esc, sidebar and back button restore the folder view",
  );
  report.checks.push(
    "PDF.js continuous pages, selectable text, document search and page navigation",
  );
  await browser.$('[aria-label="画像を検索"]').click();
  await browser.performActions([
    {
      type: "key",
      id: "clear-search",
      actions: [
        { type: "keyDown", value: "\uE009" },
        { type: "keyDown", value: "a" },
        { type: "keyUp", value: "a" },
        { type: "keyUp", value: "\uE009" },
        { type: "keyDown", value: "\uE003" },
        { type: "keyUp", value: "\uE003" },
      ],
    },
  ]);
  await browser.releaseActions();
  await waitTiles(8);
  await browser.$(".tile").click();
  assert.equal(
    (
      await browser.$$(
        ".inspector .metadata-editor, .inspector .multi-inspector form",
      )
    ).length,
    1,
  );
  for (let i = 0; i < 8; i++) {
    await (await browser.$$(".tile"))[i].click();
    await browser.waitUntil(
      async () =>
        (
          await browser.$$(
            ".inspector .metadata-editor, .inspector .multi-inspector form",
          )
        ).length === 1,
    );
    assert.equal((await browser.$$(".inspector-content")).length, 1);
  }
  const tiles = await browser.$$(".tile");
  await tiles[1].click();
  await browser.performActions([
    {
      type: "key",
      id: "multi",
      actions: [{ type: "keyDown", value: "\uE009" }],
    },
  ]);
  await tiles[2].click();
  await tiles[3].click();
  await browser.releaseActions();
  await browser.$(".multi-inspector").waitForDisplayed();
  await browser.waitUntil(
    async () => (await browser.$$(".selection-contact-sheet img")).length === 3,
  );
  const selectedIds = await browser
    .$$(".tile.selected")
    .map((e) => e.getAttribute("data-asset-id"));
  assert.equal(selectedIds.length, 3);
  await browser.$('[aria-label="選択ファイルの評価 3"]').click();
  await browser.$('[aria-label="選択ファイルのタグ"]').setValue("一括検証");
  await browser.$('.multi-inspector button[type="submit"]').click();
  await browser.waitUntil(
    async () => (await ipc("get_asset", { id: selectedIds[0] })).rating === 3,
  );
  for (const id of selectedIds) {
    const item = await ipc("get_asset", { id });
    assert.equal(item.rating, 3);
    assert.ok(item.tags.includes("一括検証"));
  }
  assert.equal((await ipc("get_asset", { id: selectedId })).rating, 4);
  await tiles[0].click();
  await browser.waitUntil(
    async () => (await browser.$$(".multi-inspector")).length === 0,
  );
  assert.equal(
    (
      await browser.$$(
        ".inspector .metadata-editor, .inspector .multi-inspector form",
      )
    ).length,
    1,
  );
  report.checks.push(
    "single inspector after repeated selection; three thumbnails and bulk rating/tags only for selected files",
  );
  if (await browser.$(".collection-create").getAttribute("open"))
    await browser.$(".collection-create summary").click();
  await browser.execute(() => {
    document.querySelector(".inspector").scrollTop = 0;
  });
  await browser.saveScreenshot(join(run, "library.png"));
  assert.deepEqual(
    await browser.$$("[role=alert]").map((e) => e.getText()),
    [],
  );
  await browser.deleteSession();
  browser = await remote(options);
  await browser.$("h1").waitForDisplayed({ timeout: 20000 });
  assert.equal(
    await browser.$('[aria-label="タイル"]').getAttribute("aria-pressed"),
    "true",
  );
  const persisted = await ipc("get_asset", { id: selectedId });
  assert.equal(persisted.rating, 4);
  assert.equal(persisted.note, "配色と形の検討");
  await browser.$('[aria-label="画像を検索"]').setValue("形");
  await browser.waitUntil(async () => (await browser.$$(".tile")).length === 1);
  report.checks.push(
    "restart preferences and metadata, Japanese one-character search",
  );
  for (const [path, bytes] of files)
    assert.deepEqual(await readFile(path), bytes);
  report.checks.push("all generated originals unchanged");
  report.status = "passed";
  console.log(JSON.stringify(report));
} catch (error) {
  report.status = "failed";
  report.error = String(error);
  if (browser)
    report.canvas = await browser
      .execute(() =>
        document.querySelector(".canvas")?.innerHTML.slice(0, 4000),
      )
      .catch(() => undefined);
  if (browser)
    await browser.saveScreenshot(join(run, "failure.png")).catch(() => {});
  throw error;
} finally {
  await writeFile(join(run, "report.json"), JSON.stringify(report, null, 2));
  await writeFile(join(run, "driver.log"), log);
  if (browser) await browser.deleteSession().catch(() => {});
  driver.kill();
}
