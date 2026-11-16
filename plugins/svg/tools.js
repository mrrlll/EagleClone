// The window for the right-click items that need a dialog: exporting PNGs
// and tidying SVGs, for the selected SVG files.
const { parse, optimize, size, byteLength } = window.svgTools;
const $ = (id) => document.getElementById(id);
let items = [];
let busy = false;

const isSvg = (item) => /\.svg$/i.test(item.path);
const cell = (text, className) =>
  Object.assign(document.createElement("td"), {
    textContent: text,
    className: className ?? "",
  });

function setBusy(value) {
  busy = value;
  for (const button of document.querySelectorAll("button"))
    button.disabled = value;
}

async function selectedSvgs() {
  return (await eagleclone.items.selected()).filter(isSvg);
}

function show(mode) {
  for (const id of ["idle", "export", "optimize"]) $(id).hidden = id !== mode;
  document.title =
    mode === "export"
      ? "PNG として書き出す"
      : mode === "optimize"
        ? "SVG を整理"
        : "SVG";
}

// ---- export ----------------------------------------------------------------

let scale = 2;
const sizes = new Map();

function exportRows() {
  const rows = items.map((item) => {
    const tr = document.createElement("tr");
    tr.dataset.id = item.id;
    const base = sizes.get(item.id);
    tr.append(
      cell(item.name),
      cell(
        base
          ? `${Math.ceil(base.width * scale)} × ${Math.ceil(base.height * scale)}`
          : "—",
        "num",
      ),
      cell(""),
    );
    return tr;
  });
  $("export-rows").replaceChildren(...rows);
  for (const button of document.querySelectorAll("[data-scale]"))
    button.setAttribute(
      "aria-pressed",
      String(Number(button.dataset.scale) === scale),
    );
  $("scale").value = String(scale);
  $("export-note").textContent = `${items.length} 件`;
}

function setScale(value) {
  if (!(value >= 0.1 && value <= 16)) return;
  scale = Math.round(value * 100) / 100;
  void eagleclone.storage.set({ scale }).catch(() => {});
  exportRows();
}

async function startExport() {
  const saved = await eagleclone.storage.get().catch(() => null);
  if (saved?.scale) scale = saved.scale;
  sizes.clear();
  // The library knows each drawing's size (its width and height).
  for (const item of items)
    if (item.width && item.height)
      sizes.set(item.id, { width: item.width, height: item.height });
  exportRows();
  show("export");
  $("export-run").focus();
}

async function runExport() {
  setBusy(true);
  let done = 0;
  for (const item of items) {
    const result = $("export-rows").querySelector(
      `tr[data-id="${CSS.escape(item.id)}"] td:last-child`,
    );
    result.textContent = "書き出し中…";
    try {
      const { path } = await eagleclone.items.exportPng(item.id, scale);
      result.textContent = path.split(/[\\/]/).pop();
      result.className = "ok";
      done++;
    } catch (error) {
      result.textContent = String(error.message ?? error);
      result.className = "error";
    }
  }
  setBusy(false);
  $("export-run").disabled = true;
  $("export-note").textContent = `${done} / ${items.length} 件を書き出しました`;
  if (done) void eagleclone.ui.notify(`PNG を ${done} 件書き出しました`);
}

// ---- optimize ------------------------------------------------------------------

/** Per item: { text, revision, result, error }. */
const plans = new Map();
let urls = [];

function planAll() {
  const rounding = $("round").checked;
  let digits = null;
  for (const item of items) {
    const plan = plans.get(item.id);
    if (!plan.text) continue;
    try {
      plan.result = optimize(plan.text, { round: rounding });
      plan.error = null;
      digits ??= plan.result.digits;
    } catch (error) {
      plan.result = null;
      plan.error = String(error.message ?? error);
    }
  }
  $("round-label").textContent =
    `座標の小数を丸める（小数第 ${digits ?? 3} 位まで。図の大きさから決めます）`;
  const rows = items.map((item) => {
    const plan = plans.get(item.id);
    const tr = document.createElement("tr");
    tr.dataset.id = item.id;
    const before = plan.text ? byteLength(plan.text) : 0;
    const after = plan.result ? byteLength(plan.result.text) : 0;
    tr.append(
      cell(item.name),
      cell(plan.text ? size(before) : "—", "num"),
      cell(
        plan.result
          ? `${size(after)}（${before ? Math.round((1 - after / before) * 100) : 0}% 減）`
          : "—",
        "num",
      ),
      cell(
        plan.error ??
          (plan.result.removed.length
            ? plan.result.removed.join("、")
            : "変えるところはありません"),
        plan.error ? "error" : "",
      ),
    );
    return tr;
  });
  $("optimize-rows").replaceChildren(...rows);
  // The first file, before and after, as the browser draws them.
  urls.forEach(URL.revokeObjectURL);
  urls = [];
  const first = plans.get(items[0]?.id);
  if (first?.text) {
    const image = (text) => {
      const url = URL.createObjectURL(
        new Blob([text], { type: "image/svg+xml" }),
      );
      urls.push(url);
      return url;
    };
    $("before").src = image(first.text);
    $("after").src = first.result ? image(first.result.text) : "";
    $("before-caption").textContent = `整理の前（${items[0].name}）`;
    $("after-caption").textContent = first.result
      ? "整理の後"
      : "整理できません";
  }
  const changed = items.filter((item) => {
    const plan = plans.get(item.id);
    return plan.result && plan.result.text !== plan.text;
  }).length;
  $("optimize-run").disabled = changed === 0;
  $("optimize-note").textContent = changed
    ? `${changed} 件を書き換えます`
    : "書き換えるファイルはありません";
}

async function startOptimize() {
  plans.clear();
  show("optimize");
  $("optimize-note").textContent = "読み込んでいます…";
  for (const item of items) {
    try {
      const file = await eagleclone.items.readText(item.id);
      if (file.readOnly)
        throw new Error("文字コードを判定できないため書き換えられません");
      parse(file.text);
      plans.set(item.id, { text: file.text, revision: file.revision });
    } catch (error) {
      plans.set(item.id, { text: "", error: String(error.message ?? error) });
    }
  }
  planAll();
  $("optimize-run").focus();
}

async function runOptimize() {
  setBusy(true);
  let done = 0;
  for (const item of items) {
    const plan = plans.get(item.id);
    if (!plan.result || plan.result.text === plan.text) continue;
    const result = $("optimize-rows").querySelector(
      `tr[data-id="${CSS.escape(item.id)}"] td:last-child`,
    );
    try {
      plan.revision = await eagleclone.items.writeText(
        item.id,
        plan.result.text,
        plan.revision,
      );
      plan.text = plan.result.text;
      result.textContent = "保存しました";
      result.className = "ok";
      done++;
    } catch (error) {
      result.textContent = String(error.message ?? error);
      result.className = "error";
    }
  }
  setBusy(false);
  $("optimize-run").disabled = true;
  $("optimize-note").textContent = `${done} 件を整理しました`;
  if (done) void eagleclone.ui.notify(`SVG を ${done} 件整理しました`);
}

// ---- wiring ----------------------------------------------------------------

for (const button of document.querySelectorAll("[data-scale]"))
  button.onclick = () => setScale(Number(button.dataset.scale));
$("scale").addEventListener("change", (e) => setScale(Number(e.target.value)));
$("export-run").onclick = () => !busy && runExport();
$("optimize-run").onclick = () => !busy && runOptimize();
$("round").onchange = planAll;
for (const button of document.querySelectorAll(".close"))
  button.onclick = () => eagleclone.window.close();
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !busy) void eagleclone.window.close();
});

eagleclone.events.on("run", async ({ menu }) => {
  if (busy) return;
  items = await selectedSvgs();
  if (!items.length) return show("idle");
  if (menu === "export-png") await startExport();
  else if (menu === "optimize") await startOptimize();
});
