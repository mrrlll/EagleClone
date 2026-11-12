import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { remote } from "webdriverio";

const workspace = resolve(import.meta.dirname, "..");
const view = process.env.EAGLECLONE_PERF_VIEW ?? "grid";
const viewLabels = { grid: "グリッド", list: "リスト", masonry: "タイル" };
assert.ok(Object.hasOwn(viewLabels, view), "Unsupported performance view");
const fixture = resolve(
  process.argv[2] ?? join(workspace, "target/performance/media-100k"),
);
assert.ok(
  (await stat(join(fixture, ".eagleclone-generated-fixture"))).isFile(),
  "Only generated fixtures may be measured",
);
const library = join(fixture, "library");
const binary = resolve(
  process.env.EAGLECLONE_PERF_BINARY ??
    join(workspace, "target/performance/eagleclone-perf.exe"),
);
const out = join(workspace, "target/performance", `app-${Date.now()}`);
await mkdir(out, { recursive: true });
const db = new DatabaseSync(join(library, "catalog.sqlite"), {
  readOnly: true,
});
const seed = db
  .prepare("SELECT id,path FROM assets ORDER BY name COLLATE NOCASE,id LIMIT 1")
  .get();
const expectedCount = db.prepare("SELECT count(*) AS n FROM assets").get().n;
const cached = db
  .prepare("SELECT count(*) AS n FROM assets WHERE thumbnail IS NOT NULL")
  .get().n;
db.close();
assert.equal(expectedCount, 100000);
assert.equal(cached, expectedCount);
const report = {
  fixture,
  binary,
  binarySha256: createHash("sha256")
    .update(await readFile(binary))
    .digest("hex"),
  recordedAt: new Date().toISOString(),
  expectedCount,
  view,
  cached,
  method:
    "Real WebView2 app, real IPC, generated 320x200 PNGs; scroll inside one 256-item page and page-boundary navigation are measured separately",
  phases: {},
  memory: [],
};
const save = () =>
  writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
const runFile = promisify(execFile);
const memory = async () =>
  JSON.parse(
    (
      await runFile(
        "pwsh.exe",
        [
          "-NoProfile",
          "-File",
          join(workspace, "scripts/app-memory.ps1"),
          "-AppExecutable",
          binary,
        ],
        { windowsHide: true, maxBuffer: 1024 * 1024 },
      )
    ).stdout,
  );
const stats = (values) => {
  const s = [...values].sort((a, b) => a - b);
  return {
    samples: values,
    p50Ms: s[Math.floor(s.length * 0.5)],
    p95Ms: s[Math.ceil(s.length * 0.95) - 1],
    maxMs: s.at(-1),
  };
};
const driver = spawn(
  process.env.TAURI_DRIVER ?? "tauri-driver",
  [
    "--port",
    "4455",
    "--native-port",
    "4456",
    "--native-driver",
    process.env.EDGE_DRIVER ??
      join(workspace, "target/webdriver/msedgedriver.exe"),
  ],
  {
    windowsHide: true,
    env: {
      ...process.env,
      EAGLECLONE_TEST_DATA_DIR: library,
      EAGLECLONE_CAPTURE_PERF: "1",
      EAGLECLONE_TEST_WIDTH: process.env.EAGLECLONE_TEST_WIDTH ?? "1920",
      EAGLECLONE_TEST_HEIGHT: process.env.EAGLECLONE_TEST_HEIGHT ?? "1080",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let log = "";
driver.stdout.on("data", (data) => {
  log += data;
});
driver.stderr.on("data", (data) => {
  log += data;
});
driver.on("error", (error) => {
  log += error.message;
});
let browser;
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
async function launch({ preparing = false } = {}) {
  const start = performance.now();
  browser = await remote({
    hostname: "127.0.0.1",
    port: 4455,
    logLevel: "warn",
    connectionRetryCount: 0,
    connectionRetryTimeout: 120000,
    capabilities: { "tauri:options": { application: binary } },
  });
  await browser.setTimeout({ script: 180000 });
  await browser.waitUntil(
    async () =>
      browser.execute(
        () => !!window.__eaglePerf?.ready || !!window.__eaglePerf?.error,
      ),
    { timeout: preparing ? 180000 : 45000, interval: 50 },
  );
  const timing = await browser.execute(() => window.__eaglePerf);
  assert.ok(timing.ready, JSON.stringify(timing.error));
  assert.equal(timing.ready.total, expectedCount);
  assert.equal(
    (await ipc("get_asset", { id: seed.id })).path,
    seed.path,
    "The app must use the generated fixture library",
  );
  const timeline = await browser.execute(() => ({
    firstRenderMs: window.__eaglePerf.firstRenderMs,
    longTasks: window.__eaglePerf.longTasks,
    resources: performance.getEntriesByType("resource").map((entry) => ({
      name: entry.name,
      startMs: entry.startTime,
      durationMs: entry.duration,
    })),
  }));
  const selectedView = await browser
    .$('.view-switch [aria-pressed="true"]')
    .getText();
  return {
    ...timing,
    timeline,
    selectedView,
    driverToReadyMs: performance.now() - start,
  };
}
async function cancelUntilIdle(timeout) {
  let idle = 0;
  await browser.waitUntil(
    async () => {
      const active = (await ipc("list_jobs")).filter(
        (job) => !["completed", "cancelled", "failed"].includes(job.state),
      );
      for (const job of active) await ipc("cancel_job", { id: job.id });
      idle = active.length ? 0 : idle + 1;
      return idle >= 2;
    },
    { timeout, interval: 100 },
  );
}
async function frameSample(name) {
  const jobsBefore = await ipc("list_jobs");
  const rendersBefore = await browser.execute(() => ({
    ...window.__eaglePerf.renders,
  }));
  await browser.switchToWindow(await browser.getWindowHandle());
  await browser.$("main header strong").click();
  const result = await browser.executeAsync((done) => {
    const canvas = document.querySelector(".canvas");
    const samples = [];
    let last = 0,
      i = 0,
      direction = 1,
      unfocused = 0,
      maxNodes = 0;
    const start = performance.now();
    function step(time) {
      if (!document.hasFocus() || document.visibilityState !== "visible")
        unfocused++;
      const max = canvas.scrollHeight - canvas.clientHeight;
      if (max <= 0) {
        done({ error: "The page is not scrollable" });
        return;
      }
      if (i >= 30 && last) samples.push(time - last);
      last = time;
      i++;
      canvas.scrollTop = Math.max(
        0,
        Math.min(max, canvas.scrollTop + direction * 140),
      );
      if (canvas.scrollTop >= max - 1) direction = -1;
      else if (canvas.scrollTop <= 1) direction = 1;
      maxNodes = Math.max(maxNodes, canvas.querySelectorAll(".tile").length);
      if (i >= 330) {
        done({
          samples,
          unfocusedFrames: unfocused,
          maxMountedTiles: maxNodes,
          viewport: {
            width: innerWidth,
            height: innerHeight,
            dpr: devicePixelRatio,
          },
          elapsedMs: performance.now() - start,
        });
        return;
      }
      if (performance.now() - start > 20000) {
        done({
          error: "Frame sampling timed out",
          samples,
          unfocusedFrames: unfocused,
        });
        return;
      }
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  });
  report.phases[name] = {
    ...result,
    jobsBefore,
    jobsAfter: await ipc("list_jobs"),
    rendersBefore,
    rendersAfter: await browser.execute(() => ({
      ...window.__eaglePerf.renders,
    })),
    ...(result.samples?.length ? stats(result.samples) : {}),
    qualified: !result.error && result.unfocusedFrames === 0,
  };
  console.log(name, JSON.stringify(report.phases[name]));
  await save();
}
async function querySamples(name) {
  const cases = [
    ["name_common", { kind: "text", value: "写真素材" }],
    ["path_subfolder", { kind: "text", value: "撮影050" }],
    ["name_rare", { kind: "text", value: "写真素材099999" }],
    ["one_character", { kind: "text", value: "真" }],
    ["two_characters", { kind: "text", value: "撮影" }],
    ["numeric", { kind: "rating", min: 0, max: 5 }],
    ["color", { kind: "color", hex: "#708090", tolerance: 40 }],
  ];
  report.phases[name] = {};
  for (const [label, filter] of cases) {
    const jobsBefore = await ipc("list_jobs");
    const result = await browser.executeAsync(async (filter, done) => {
      const samples = [];
      let matches = 0;
      try {
        for (let i = 0; i < 20; i++) {
          const start = performance.now();
          const page = await window.__TAURI_INTERNALS__.invoke(
            "search_assets",
            { request: { filter, sort: "name", descending: false, offset: 0 } },
          );
          samples.push(performance.now() - start);
          matches = page.total;
        }
        done({ samples, matches });
      } catch (error) {
        done({ error: error?.message ?? String(error), samples });
      }
    }, filter);
    report.phases[name][label] = {
      ...result,
      jobsBefore,
      jobsAfter: await ipc("list_jobs"),
      ...(result.samples?.length ? stats(result.samples) : {}),
    };
    console.log(name, label, JSON.stringify(report.phases[name][label]));
    await save();
    report.memory.push(await memory());
  }
}
// Record in the renderer so WebDriver polling/transport is not part of latency.
async function armVisibleResult({ needle, total, event }) {
  await browser.execute(
    ({ needle, total, event }) => {
      const state = (window.__eagleInteraction = {
        started: null,
        result: null,
      });
      const target =
        event === "input"
          ? document.querySelector('[aria-label="画像を検索"]')
          : document.querySelector(".canvas");
      const begin = () => {
        state.started = performance.now();
      };
      target.addEventListener(event, begin);
      const deadline = performance.now() + 30000;
      let stable = 0;
      function check() {
        const count = Number(
          document
            .querySelector("main header small")
            ?.textContent.replace(/[^0-9]/g, ""),
        );
        const canvas = document.querySelector(".canvas");
        const viewport = canvas.getBoundingClientRect();
        const visible = [...canvas.querySelectorAll(".tile")].filter((tile) => {
          const rect = tile.getBoundingClientRect();
          return rect.bottom > viewport.top && rect.top < viewport.bottom;
        });
        const loaded =
          visible.length &&
          visible.every((tile) => {
            const img = tile.querySelector("img");
            return img?.complete && img.naturalWidth > 0;
          });
        const found = visible.some((tile) => tile.textContent.includes(needle));
        stable =
          state.started !== null && count === total && loaded && found
            ? stable + 1
            : 0;
        if (stable >= 2 || performance.now() > deadline) {
          target.removeEventListener(event, begin);
          state.result =
            stable >= 2
              ? {
                  ms: performance.now() - state.started,
                  focused: document.hasFocus(),
                  visibility: document.visibilityState,
                  visibleImages: visible.length,
                }
              : {
                  error: "Visible result timed out",
                  needle,
                  count,
                  started: state.started,
                };
          return;
        }
        requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
    },
    { needle, total, event },
  );
}
async function visibleResult() {
  await browser.waitUntil(
    async () => browser.execute(() => !!window.__eagleInteraction?.result),
    { timeout: 35000, interval: 50 },
  );
  const result = await browser.execute(() => window.__eagleInteraction.result);
  assert.ok(!result.error, JSON.stringify(result));
  return result;
}
async function interactionSamples() {
  const input = await browser.$('[aria-label="画像を検索"]');
  const samples = [];
  for (let index = 0; index < 20; index++) {
    const needle = `写真素材${String(99000 + index).padStart(6, "0")}`;
    await armVisibleResult({ needle, total: 1, event: "input" });
    await input.click();
    await browser.keys(["Control", "a"]);
    await browser.keys("Backspace");
    await input.addValue(needle);
    assert.equal(await input.getValue(), needle);
    samples.push(await visibleResult());
  }
  report.phases.ui_search_steady = {
    ...stats(samples.map((sample) => sample.ms)),
    details: samples,
    qualified: samples.every(
      (sample) => sample.focused && sample.visibility === "visible",
    ),
    method:
      "WebDriver input; last input event to two frames of visible, decoded result, including search debounce",
  };
  await input.click();
  await browser.keys(["Control", "a"]);
  await browser.keys("Backspace");
  await browser.waitUntil(
    async () =>
      browser.execute(() =>
        document
          .querySelector("main header small")
          ?.textContent.includes("100,000"),
      ),
    { timeout: 30000 },
  );
  const canvas = await browser.$(".canvas");
  await canvas.click();
  await armVisibleResult({
    needle: "写真素材099999",
    total: expectedCount,
    event: "keydown",
  });
  await browser.keys(["Control", "End"]);
  const last = await visibleResult();
  await armVisibleResult({
    needle: "写真素材000000",
    total: expectedCount,
    event: "keydown",
  });
  await browser.keys(["Control", "Home"]);
  const first = await visibleResult();
  report.phases.page_boundary = {
    last,
    first,
    method: "Ctrl+End/Home, keydown to visible decoded target across 391 pages",
  };
  console.log(
    "ui_search_steady",
    JSON.stringify(report.phases.ui_search_steady),
  );
  console.log("page_boundary", JSON.stringify(report.phases.page_boundary));
  await save();
}
try {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch("http://127.0.0.1:4455/status")).ok) break;
    } catch {}
    if (driver.exitCode !== null) throw Error(log);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  console.log("Launching preparation/migration pass");
  report.preparation = await launch({ preparing: true });
  if (report.preparation.selectedView !== viewLabels[view]) {
    await browser.$(`button=${viewLabels[view]}`).click();
    await browser.waitUntil(
      async () =>
        (await browser.$('.view-switch [aria-pressed="true"]').getText()) ===
        viewLabels[view],
    );
  }
  await browser.waitUntil(
    async () => (await ipc("get_preferences"))?.view === view,
    {
      timeout: 10000,
      timeoutMsg: "The requested view was not committed to the library",
    },
  );
  await save();
  // The worker performs the daily snapshot and cache reconciliation before
  // starting the queued scan. Do not terminate it during that preparation.
  await browser.waitUntil(
    async () =>
      (await ipc("list_jobs")).some(
        (job) => job.kind === "rescan" && job.state !== "queued",
      ),
    { timeout: 120000, interval: 200 },
  );
  // Let the running scan observe cancellation before closing its process.
  await cancelUntilIdle(120000);
  await browser.deleteSession();
  browser = null;
  console.log("Launching measured warm startup");
  report.startup = await launch();
  assert.equal(
    report.startup.selectedView,
    viewLabels[view],
    "The measured startup must use the requested saved view",
  );
  report.memory.push(await memory());
  await save();
  await frameSample("scroll_during_startup_scan");
  await querySamples("ipc_during_startup_scan");
  const cancelStart = performance.now();
  await cancelUntilIdle(30000);
  report.cancelMs = performance.now() - cancelStart;
  await save();
  await browser.refresh();
  await browser.waitUntil(
    async () => browser.execute(() => !!window.__eaglePerf?.ready),
    { timeout: 30000, interval: 50 },
  );
  await frameSample("scroll_steady");
  await querySamples("ipc_steady");
  await interactionSamples();
  await browser.saveScreenshot(join(out, "library-100k.png"));
  report.memory.push(await memory());
  report.memoryPeak = {
    workingSetBytes: Math.max(...report.memory.map((m) => m.workingSetBytes)),
    privateBytes: Math.max(...report.memory.map((m) => m.privateBytes)),
  };
  await save();
  console.log(`Performance artifacts: ${out}`);
} catch (error) {
  report.error = String(error);
  if (browser) {
    await browser.saveScreenshot(join(out, "failure.png")).catch(() => {});
    report.failureUi = await browser
      .execute(() => ({
        search: document.querySelector('[aria-label="画像を検索"]')?.value,
        count: document.querySelector("main header small")?.textContent,
        interaction: window.__eagleInteraction,
      }))
      .catch(() => null);
  }
  await save();
  console.error(`Performance failed: ${out}`, error);
  process.exitCode = 1;
} finally {
  if (report.memory.length) {
    report.memoryPeak = {
      workingSetBytes: Math.max(...report.memory.map((m) => m.workingSetBytes)),
      privateBytes: Math.max(...report.memory.map((m) => m.privateBytes)),
    };
    await save();
  }
  await browser?.deleteSession().catch(() => {});
  driver.kill();
  await writeFile(join(out, "driver.log"), log);
}
