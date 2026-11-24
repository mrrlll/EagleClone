// Shared set-up for the real-app GUI checks: an isolated library and generated
// originals under target/, the debug build driven through tauri-driver, and a
// report.json (plus failure.png) left in the run folder.
import { runFolder } from "./run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { remote } from "webdriverio";

export const root = resolve(import.meta.dirname, "../..");

/** 24 painted SVG studies of varied heights, "01 Studio 1.svg" onwards. */
export function studies(folder, count = 24) {
  const colors = [
    ["#d5c8ad", "#384b45", "#b2634a"],
    ["#bbc9ca", "#244658", "#d6a36f"],
    ["#ddc4ba", "#784f55", "#a2a995"],
    ["#c5c7b5", "#466450", "#e2d4a4"],
    ["#b7b5bf", "#514d6c", "#d4a09c"],
    ["#d5cfbb", "#67523b", "#9caa9f"],
  ];
  const files = new Map();
  for (let i = 0; i < count; i++) {
    const [bg, ink, accent] = colors[i % colors.length];
    const height = [440, 360, 500, 400][i % 4];
    files.set(
      join(folder, `${String(i + 1).padStart(2, "0")} Studio ${i + 1}.svg`),
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="${height}"><rect width="320" height="${height}" fill="${bg}"/><path d="M65 ${height - 45}V150a95 95 0 0 1 190 0v${height - 195}z" fill="${ink}"/><circle cx="${120 + i * 3}" cy="${height - 150}" r="65" fill="${accent}"/><path d="M0 ${height - 90} 320 ${height - 140}v140H0z" fill="${accent}" opacity=".5"/></svg>`,
      ),
    );
  }
  return files;
}

/** A two-page PDF with a nested outline: "Chapter one" › "Second section". */
export function twoPagePdf() {
  return outlinedPdf();
}

/** The same outline and an optional third page for page restoration checks. */
export function outlinedPdf(
  withThirdPage = false,
  { outline = true, labels = false, links = false } = {},
) {
  const stream = (text) =>
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${outline ? " /Outlines 8 0 R" : ""}${labels ? " /PageLabels << /Nums [0 << /S /r >>] >>" : ""} >>`,
    withThirdPage
      ? "<< /Type /Pages /Kids [3 0 R 4 0 R 11 0 R] /Count 3 >>"
      : "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 120] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R${links ? (withThirdPage ? " /Annots [13 0 R 14 0 R 15 0 R]" : " /Annots [11 0 R 12 0 R 13 0 R]") : ""} >>`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
    stream(
      "0.9 0.8 0.7 rg 0 0 160 120 re f BT /F1 12 Tf 0 0 0 rg 15 65 Td (First document page) Tj ET" +
        (links
          ? " BT /F1 9 Tf 0 0.2 0.6 rg 15 50 Td (Internal) Tj 0 -15 Td (External) Tj 0 -15 Td (Unsupported) Tj ET"
          : ""),
    ),
    stream(
      "0.7 0.8 0.9 rg 0 0 100 200 re f BT /F1 10 Tf 0 0 0 rg 10 160 Td (Second page) Tj ET",
    ),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Outlines /First 9 0 R /Last 9 0 R /Count 2 >>",
    "<< /Title (Chapter one) /Parent 8 0 R /Dest [3 0 R /Fit] /First 10 0 R /Last 10 0 R /Count 1 >>",
    "<< /Title (Second section) /Parent 9 0 R /Dest [4 0 R /Fit] >>",
  ];
  if (withThirdPage)
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 700] /Resources << /Font << /F1 7 0 R >> >> /Contents 12 0 R >>",
      stream("BT /F1 12 Tf 0 0 0 rg 15 650 Td (Third page) Tj ET"),
    );
  if (links)
    objects.push(
      `<< /Type /Annot /Subtype /Link /Rect [14 47 80 61] /Border [0 0 0] /Dest [${withThirdPage ? 11 : 4} 0 R /Fit] >>`,
      "<< /Type /Annot /Subtype /Link /Rect [14 32 80 46] /Border [0 0 0] /A << /S /URI /URI (https://example.com/pdf) >> >>",
      "<< /Type /Annot /Subtype /Link /Rect [14 17 80 31] /Border [0 0 0] /A << /S /URI /URI (ftp://example.com/file) >> >>",
    );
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

export const fixture = (name) =>
  readFile(join(root, "crates/catalog/tests/fixtures", name));

/**
 * Runs `body` against a fresh app whose library has `files` (path → bytes,
 * under `originals`) registered. `build(originals)` returns that map.
 * Checks are listed with `check(...)`; originals must come out unchanged.
 */
export async function withApp(name, { port, build }, body) {
  const run = await runFolder(`${name}-`);
  const data = join(run, "library");
  const originals = join(run, "Studio Studies");
  await mkdir(data);
  await mkdir(originals);
  const files = await build(originals);
  for (const [path, bytes] of files) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }
  const driver = spawn(
    join(process.env.USERPROFILE, ".cargo/bin/tauri-driver.exe"),
    [
      "--port",
      String(port),
      "--native-port",
      String(port + 1),
      "--native-driver",
      join(root, "target/webdriver/msedgedriver.exe"),
    ],
    {
      windowsHide: true,
      env: { ...process.env, EAGLECLONE_TEST_DATA_DIR: data },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  driver.stdout.on("data", (v) => (log += v));
  driver.stderr.on("data", (v) => (log += v));
  const options = {
    hostname: "127.0.0.1",
    port,
    logLevel: "error",
    connectionRetryCount: 0,
    connectionRetryTimeout: 30000,
    capabilities: {
      "tauri:options": {
        application: join(root, "target/debug/eagleclone.exe"),
      },
    },
  };
  const report = { run, checks: [] };
  const app = {
    run,
    data,
    originals,
    files,
    browser: undefined,
    check: (text) => report.checks.push(text),
    async ipc(command, args = {}) {
      const result = await app.browser.executeAsync(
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
    },
    async open() {
      app.browser = await remote(options);
      await app.browser.$("h1").waitForDisplayed({ timeout: 20000 });
      return app.browser;
    },
    /** Closes the window and starts the app again on the same library. */
    async restart() {
      await app.browser.deleteSession();
      return app.open();
    },
    async waitTiles(count) {
      await app.browser.waitUntil(
        async () => (await app.browser.$$(".tile img")).length >= count,
        { timeout: 30000 },
      );
    },
    async search(text) {
      await app.browser.$(".library-header").moveTo();
      await app.browser.$('[aria-label="画像を検索"]').setValue(text);
    },
    /** Empties the search box (Ctrl+A, Backspace). */
    async clearSearch() {
      await app.browser.$('[aria-label="画像を検索"]').click();
      await app.browser.performActions([
        {
          type: "key",
          id: "clear-search",
          actions: [
            { type: "keyDown", value: "" },
            { type: "keyDown", value: "a" },
            { type: "keyUp", value: "a" },
            { type: "keyUp", value: "" },
            { type: "keyDown", value: "" },
            { type: "keyUp", value: "" },
          ],
        },
      ]);
      await app.browser.releaseActions();
    },
    /**
     * Hovers `element` until `ready()` holds: a WebDriver pointer move does
     * not always register as entering it, so the mouse moves again.
     */
    async hoverUntil(element, ready, timeoutMsg) {
      await app.browser.waitUntil(
        async () => {
          await element().moveTo({ xOffset: 4, yOffset: 4 });
          await element().moveTo();
          return ready();
        },
        { timeout: 8000, interval: 300, timeoutMsg },
      );
    },
  };
  try {
    for (let n = 0; n < 100; n++) {
      try {
        if ((await fetch(`http://127.0.0.1:${port}/status`)).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    await app.open();
    const job = await app.ipc("register_sources", { paths: [originals] });
    await app.browser.waitUntil(
      async () => {
        const state = (await app.ipc("list_jobs")).find((j) => j.id === job);
        return state && ["completed", "failed"].includes(state.state);
      },
      { timeout: 45000 },
    );
    const info = (await app.ipc("list_jobs")).find((j) => j.id === job);
    assert.equal(info.failure_count, 0);
    await body(app);
    assert.deepEqual(
      await app.browser.$$("[role=alert]").map((e) => e.getText()),
      [],
      "no error messages left on screen",
    );
    for (const [path, bytes] of files)
      assert.deepEqual(await readFile(path), bytes);
    report.checks.push("all generated originals unchanged");
    report.status = "passed";
    console.log(JSON.stringify(report));
  } catch (error) {
    report.status = "failed";
    report.error = String(error);
    if (app.browser)
      await app.browser
        .saveScreenshot(join(run, "failure.png"))
        .catch(() => {});
    throw error;
  } finally {
    await writeFile(join(run, "report.json"), JSON.stringify(report, null, 2));
    await writeFile(join(run, "driver.log"), log);
    if (app.browser) await app.browser.deleteSession().catch(() => {});
    driver.kill();
  }
}
