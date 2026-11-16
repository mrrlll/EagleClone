// The SVG viewer: drawn by the browser at the shown size (never a scaled
// bitmap), so it stays sharp at any zoom. Wheel zooms at the pointer, drag
// moves, keys: + - 0 (fit) 1 (100%) Esc (back to the list).
const { parse, info, highlight, size, byteLength } = window.svgTools;
const id = new URLSearchParams(location.search).get("id");
const $ = (id) => document.getElementById(id);
const stage = $("stage");
const image = $("image");

let text = "";
let natural = { width: 300, height: 150 };
let scale = 1;
let offset = { x: 0, y: 0 };
let fitted = true;
let settings = { bg: "checker", code: false };

const MIN = 0.01;
const MAX = 64;

/** The drawing's own size in px: width/height, else the viewBox's. */
function naturalSize(doc) {
  const root = doc.documentElement;
  const px = (v) => (v && /^[\d.]+(px)?$/.test(v.trim()) ? parseFloat(v) : NaN);
  const box = (root.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  const boxW = box.length === 4 ? box[2] : NaN;
  const boxH = box.length === 4 ? box[3] : NaN;
  let width = px(root.getAttribute("width"));
  let height = px(root.getAttribute("height"));
  if (Number.isNaN(width) && Number.isNaN(height)) {
    width = boxW;
    height = boxH;
  } else if (Number.isNaN(width)) {
    width = boxW && boxH ? (height * boxW) / boxH : height;
  } else if (Number.isNaN(height)) {
    height = boxW && boxH ? (width * boxH) / boxW : width;
  }
  return width > 0 && height > 0
    ? { width, height }
    : { width: 300, height: 150 };
}

function place() {
  image.style.width = `${natural.width * scale}px`;
  image.style.height = `${natural.height * scale}px`;
  image.style.transform = `translate(${offset.x}px, ${offset.y}px)`;
  $("zoom").textContent = `${Math.round(scale * 1000) / 10}%`;
}

function fit() {
  const box = stage.getBoundingClientRect();
  const pad = 24;
  scale = Math.min(
    MAX,
    Math.max(
      MIN,
      Math.min(
        (box.width - pad * 2) / natural.width,
        (box.height - pad * 2) / natural.height,
      ),
    ),
  );
  offset = {
    x: (box.width - natural.width * scale) / 2,
    y: (box.height - natural.height * scale) / 2,
  };
  fitted = true;
  place();
}

/** Zooms to `next`, keeping the point under (x, y) of the stage in place. */
function zoomTo(next, x, y) {
  const box = stage.getBoundingClientRect();
  x ??= box.width / 2;
  y ??= box.height / 2;
  next = Math.min(MAX, Math.max(MIN, next));
  offset = {
    x: x - ((x - offset.x) * next) / scale,
    y: y - ((y - offset.y) * next) / scale,
  };
  scale = next;
  fitted = false;
  place();
}

const STEPS = [
  0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64,
];
const step = (up) =>
  up
    ? (STEPS.find((s) => s > scale + 1e-6) ?? MAX)
    : ([...STEPS].reverse().find((s) => s < scale - 1e-6) ?? MIN);

function setBackground(bg) {
  settings.bg = bg;
  stage.className = `stage bg-${bg}`;
  for (const button of document.querySelectorAll("[data-bg]"))
    button.setAttribute("aria-pressed", String(button.dataset.bg === bg));
  void eagleclone.storage.set(settings).catch(() => {});
}

function showCode(shown) {
  settings.code = shown;
  $("source").hidden = !shown;
  $("toggle-code").setAttribute("aria-pressed", String(shown));
  if (shown && !$("code").innerHTML) $("code").innerHTML = highlight(text);
  void eagleclone.storage.set(settings).catch(() => {});
  if (fitted) requestAnimationFrame(fit);
}

let statusTimer;
function status(message, error = false) {
  $("status").textContent = message;
  $("status").className = `status ${error ? "error" : "muted"}`;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => ($("status").textContent = ""), 2500);
}

async function copy() {
  try {
    await eagleclone.clipboard.writeText(text);
    status("コピーしました");
  } catch (error) {
    status(String(error.message ?? error), true);
  }
}

// ---- input ---------------------------------------------------------------

stage.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const box = stage.getBoundingClientRect();
    zoomTo(
      scale * Math.pow(1.0015, -e.deltaY),
      e.clientX - box.left,
      e.clientY - box.top,
    );
  },
  { passive: false },
);
let drag = null;
stage.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  drag = { x: e.clientX - offset.x, y: e.clientY - offset.y };
  stage.setPointerCapture(e.pointerId);
  stage.classList.add("dragging");
});
stage.addEventListener("pointermove", (e) => {
  if (!drag) return;
  offset = { x: e.clientX - drag.x, y: e.clientY - drag.y };
  fitted = false;
  place();
});
const endDrag = () => {
  drag = null;
  stage.classList.remove("dragging");
};
stage.addEventListener("pointerup", endDrag);
stage.addEventListener("pointercancel", endDrag);
stage.addEventListener("dblclick", () => (fitted ? zoomTo(1) : fit()));
// When the stage changes size (the source opens, the window is resized),
// a fitted drawing fits again and a zoomed one keeps its centre.
let stageSize = null;
new ResizeObserver(([entry]) => {
  const { width, height } = entry.contentRect;
  if (fitted) fit();
  else if (stageSize) {
    offset = {
      x: offset.x + (width - stageSize.width) / 2,
      y: offset.y + (height - stageSize.height) / 2,
    };
    place();
  }
  stageSize = { width, height };
}).observe(stage);

$("in").onclick = () => zoomTo(step(true));
$("out").onclick = () => zoomTo(step(false));
$("fit").onclick = fit;
$("actual").onclick = () => zoomTo(1);
$("toggle-code").onclick = () => showCode(!settings.code);
$("copy").onclick = copy;
for (const button of document.querySelectorAll("[data-bg]"))
  button.onclick = () => setBackground(button.dataset.bg);

document.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLInputElement) return;
  if (e.key === "Escape") void eagleclone.ui.closeViewer();
  else if (e.key === "+" || e.key === "=" || e.key === ";") zoomTo(step(true));
  else if (e.key === "-") zoomTo(step(false));
  else if (e.key === "0") fit();
  else if (e.key === "1") zoomTo(1);
  else if (
    e.key.toLowerCase() === "c" &&
    (e.ctrlKey || e.metaKey) &&
    !getSelection()?.toString()
  )
    void copy();
  else return;
  e.preventDefault();
});

// ---- start ---------------------------------------------------------------

async function load() {
  const saved = await eagleclone.storage.get().catch(() => null);
  if (saved && typeof saved === "object") settings = { ...settings, ...saved };
  setBackground(settings.bg);
  try {
    text = (await eagleclone.items.readText(id)).text;
    const doc = parse(text);
    natural = naturalSize(doc);
    const facts = info(doc);
    const bytes = byteLength(text);
    $("facts").textContent = [
      `${Math.round(natural.width * 100) / 100} × ${Math.round(natural.height * 100) / 100}`,
      facts.viewBox ? `viewBox ${facts.viewBox}` : null,
      `要素 ${facts.elements}`,
      size(bytes),
    ]
      .filter(Boolean)
      .join("　");
    $("source-size").textContent =
      `${text.split("\n").length} 行・${size(bytes)}`;
  } catch (error) {
    // Still shown as the browser draws it, if it can.
    $("facts").textContent = String(error.message ?? error);
  }
  showCode(settings.code);
  image.onload = () => {
    $("message").hidden = true;
    fit();
  };
  image.onerror = () => {
    $("message").textContent = "この SVG を表示できません";
    $("message").classList.add("error");
  };
  image.src = eagleclone.items.fileUrl(id);
}
void load();
