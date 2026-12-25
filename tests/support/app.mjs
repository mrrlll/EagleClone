// Shared set-up for the real-app GUI checks: an isolated library and generated
// originals under target/, the debug build driven through tauri-driver, and a
// report.json (plus failure.png) left in the run folder.
import { runFolder } from "./run-folder.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { remote } from "webdriverio";
import { ports } from "./ports.mjs";
import { clearAndType } from "./ui.mjs";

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

/** Four related SVGs, including one in a nested child folder. */
export function referenceStudies(sources) {
  const originals = new Map();
  for (let i = 0; i < 4; i++) {
    const path =
      i === 3
        ? join(sources, "Child", "Nested.svg")
        : join(sources, `Study-${i}.svg`);
    const bytes = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300"><rect width="240" height="300" fill="${["#a7bbba", "#bc9d8b", "#8d9baf", "#b9ae93"][i]}"/><circle cx="120" cy="140" r="70" fill="#354952"/></svg>`,
    );
    originals.set(path, bytes);
  }
  return originals;
}

/** A two-page PDF with a nested outline: "Chapter one" › "Second section". */
export function twoPagePdf() {
  return outlinedPdf();
}

/** The same outline and an optional third page for page restoration checks. */
export function outlinedPdf(
  withThirdPage = false,
  { outline = true, labels = false, links = false, bookmarkText = false } = {},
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
      "0.7 0.8 0.9 rg 0 0 100 200 re f BT /F1 10 Tf 0 0 0 rg 10 160 Td " +
        (bookmarkText
          ? "(One repeat here) Tj 0 -18 Td (Two repeat there) Tj ET"
          : "(Second page) Tj ET"),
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
 * Runs `body` against a fresh app. `build(originals)` returns the original
 * paths and bytes. They are registered by default and checked after `body`.
 * Use `register: false` to manage registration in the test, and
 * `autoOpen: false` when setup must happen before opening the window.
 */
export async function withApp(
  name,
  {
    build = () => new Map(),
    register = true,
    originalsName = "Studio Studies",
    env = {},
    ready = "h1",
    autoOpen = true,
    runPrefix = `${name}-`,
    binary = join(root, "target/debug/eagleclone.exe"),
  },
  body,
) {
  const port = ports[name];
  if (!port) throw Error(`Missing WebDriver port for ${name}`);
  return withTestRun(runPrefix, async (run, check) => {
    const data = join(run, "library");
    const originals = join(run, originalsName);
    await mkdir(data);
    await mkdir(originals);
    const files = await build(originals);
    for (const [path, bytes] of files) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    }
    let driver;
    let log = "";
    let driverError;
    const options = {
      hostname: "127.0.0.1",
      port,
      logLevel: "error",
      connectionRetryCount: 0,
      connectionRetryTimeout: 30000,
      capabilities: {
        "tauri:options": {
          application: resolve(binary),
        },
      },
    };
    const app = {
      run,
      data,
      originals,
      files,
      browser: undefined,
      check,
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
      async open(args = []) {
        if (!driver) {
          driver = spawn(
            process.env.TAURI_DRIVER ??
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
              env: {
                ...process.env,
                ...(typeof env === "function" ? env({ run, data }) : env),
                EAGLECLONE_TEST_DATA_DIR: data,
              },
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          driver.stdout.on("data", (v) => (log += v));
          driver.stderr.on("data", (v) => (log += v));
          driver.on("error", (error) => {
            driverError = error;
          });
          await waitForDriver(port, () => {
            if (driverError) throw driverError;
            if (driver.exitCode !== null) throw Error(`Driver stopped: ${log}`);
          });
        }
        app.browser = await remote({
          ...options,
          capabilities: {
            "tauri:options": { ...options.capabilities["tauri:options"], args },
          },
        });
        if (ready)
          await app.browser.$(ready).waitForDisplayed({ timeout: 20000 });
        return app.browser;
      },
      async close() {
        if (!app.browser) return;
        const browser = app.browser;
        app.browser = undefined;
        await browser.deleteSession();
      },
      /** Closes the window and starts the app again on the same library. */
      async restart() {
        await app.close();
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
        await clearAndType(
          app.browser,
          app.browser.$('[aria-label="画像を検索"]'),
        );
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
      if (autoOpen) await app.open();
      if (register) {
        const job = await app.ipc("register_sources", { paths: [originals] });
        await app.browser.waitUntil(
          async () => {
            const state = (await app.ipc("list_jobs")).find(
              (j) => j.id === job,
            );
            return state && ["completed", "failed"].includes(state.state);
          },
          { timeout: 45000 },
        );
        const info = (await app.ipc("list_jobs")).find((j) => j.id === job);
        assert.equal(info.failure_count, 0);
      }
      await body(app);
      if (app.browser)
        assert.deepEqual(
          await app.browser.$$("[role=alert]").map((e) => e.getText()),
          [],
          "no error messages left on screen",
        );
      for (const [path, bytes] of files)
        assert.deepEqual(await readFile(path), bytes);
      if (files.size) check("all generated originals unchanged");
    } catch (error) {
      if (app.browser)
        await app.browser
          .saveScreenshot(join(run, "failure.png"))
          .catch(() => {});
      throw error;
    } finally {
      await app.close().catch(() => {});
      driver?.kill();
      await writeFile(join(run, "driver.log"), log);
    }
  });
}

export async function withTestRun(prefix, body) {
  const run = await runFolder(prefix);
  const report = { run, checks: [] };
  try {
    await body(run, (text) => report.checks.push(text));
    report.status = "passed";
    console.log(JSON.stringify(report));
  } catch (error) {
    report.status = "failed";
    report.error = String(error);
    throw error;
  } finally {
    await writeFile(join(run, "report.json"), JSON.stringify(report, null, 2));
  }
}

export async function waitForDriver(port, check = () => {}) {
  for (let n = 0; n < 150; n++) {
    check();
    try {
      if (
        (
          await fetch(`http://127.0.0.1:${port}/status`, {
            signal: AbortSignal.timeout(1000),
          })
        ).ok
      )
        return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error(`WebDriver did not listen on port ${port}`);
}
