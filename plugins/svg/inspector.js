// The SVG panel in the inspector: size, viewBox, what it is made of, and
// the colours it uses (click one to copy it).
const { parse, info, size, byteLength } = window.svgTools;
const $ = (id) => document.getElementById(id);
let current = { id: null, text: "" };
let serial = 0;

function row(label, content) {
  const dt = Object.assign(document.createElement("dt"), {
    textContent: label,
  });
  const dd = document.createElement("dd");
  if (typeof content === "string") dd.textContent = content;
  else dd.append(content);
  return [dt, dd];
}

let statusTimer;
function status(message) {
  $("status").textContent = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => ($("status").textContent = ""), 2000);
}
async function copy(text, done) {
  try {
    await eagleclone.clipboard.writeText(text);
    status(done);
  } catch (error) {
    status(String(error.message ?? error));
  }
}

async function show() {
  const mine = ++serial;
  const { selection } = await eagleclone.context();
  const id = selection.length === 1 ? selection[0] : null;
  if (!id) return;
  let text;
  try {
    text = (await eagleclone.items.readText(id)).text;
  } catch (error) {
    if (mine === serial)
      $("facts").replaceChildren(...row("SVG", String(error.message ?? error)));
    return;
  }
  if (mine !== serial) return;
  current = { id, text };
  let facts;
  try {
    facts = info(parse(text));
  } catch (error) {
    $("facts").replaceChildren(...row("SVG", String(error.message ?? error)));
    return;
  }
  const rows = [
    ...row(
      "大きさ",
      facts.width || facts.height
        ? `${facts.width ?? "auto"} × ${facts.height ?? "auto"}`
        : "指定なし",
    ),
    ...row("viewBox", facts.viewBox ?? "なし"),
    ...row(
      "要素",
      `${facts.elements}（${facts.tags
        .slice(0, 4)
        .map(([tag, n]) => `${tag} ${n}`)
        .join("、")}${facts.tags.length > 4 ? "…" : ""}）`,
    ),
    ...row("ファイル", size(byteLength(text))),
  ];
  if (facts.colors.length) {
    const swatches = document.createElement("div");
    swatches.className = "swatches";
    swatches.setAttribute("aria-label", "使っている色");
    const shown = facts.colors.slice(0, 32);
    for (const { color, count } of shown) {
      const button = document.createElement("button");
      button.className = "swatch";
      button.style.background = color;
      button.title = `${color}（${count} か所）— クリックでコピー`;
      button.setAttribute("aria-label", color);
      button.dataset.color = color;
      button.onclick = () => copy(color, `${color} をコピーしました`);
      swatches.append(button);
    }
    if (facts.colors.length > shown.length)
      swatches.append(
        Object.assign(document.createElement("span"), {
          className: "muted",
          textContent: `ほか ${facts.colors.length - shown.length} 色`,
        }),
      );
    rows.push(...row(`色 ${facts.colors.length}`, swatches));
  }
  if (facts.scripts)
    rows.push(
      ...row(
        "注意",
        Object.assign(document.createElement("span"), {
          className: "warn",
          textContent: "スクリプトを含んでいます（表示では実行しません）",
        }),
      ),
    );
  $("facts").replaceChildren(...rows);
}

$("copy").onclick = () => current.text && copy(current.text, "コピーしました");
eagleclone.events.on("selectionChanged", show);
eagleclone.events.on("libraryChanged", show);
void show();
