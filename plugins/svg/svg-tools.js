// What the SVG plugin's pages share: reading an SVG's facts, its colours,
// tidying its markup, and showing it as highlighted source.
(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";

  /** The parsed document, or an Error saying why it is not valid SVG. */
  function parse(text) {
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const error = doc.querySelector("parsererror");
    if (error)
      throw new Error(
        "SVG として読めません: " +
          (error.textContent || "").trim().split("\n")[0],
      );
    if (doc.documentElement.localName !== "svg")
      throw new Error("ルート要素が svg ではありません");
    return doc;
  }

  // ---- colours ---------------------------------------------------------

  const NAMED = {
    black: "#000000",
    white: "#ffffff",
    red: "#ff0000",
    green: "#008000",
    blue: "#0000ff",
    yellow: "#ffff00",
    gray: "#808080",
    grey: "#808080",
    orange: "#ffa500",
    purple: "#800080",
    silver: "#c0c0c0",
    navy: "#000080",
    teal: "#008080",
    maroon: "#800000",
    lime: "#00ff00",
    aqua: "#00ffff",
    cyan: "#00ffff",
    fuchsia: "#ff00ff",
    magenta: "#ff00ff",
    olive: "#808000",
    pink: "#ffc0cb",
    brown: "#a52a2a",
  };
  const COLOR_PROPS = [
    "fill",
    "stroke",
    "stop-color",
    "flood-color",
    "lighting-color",
    "color",
  ];
  const hex2 = (n) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");

  /** A colour as #rrggbb (or #rrggbbaa), or null for none/url()/inherit. */
  function normalizeColor(value) {
    if (!value) return null;
    const v = value.trim().toLowerCase();
    if (!v || /^(none|transparent|inherit|currentcolor|initial|unset)$/.test(v))
      return null;
    if (v.startsWith("url(") || v.startsWith("var(")) return null;
    let m = v.match(/^#([0-9a-f]{3,8})$/);
    if (m) {
      let h = m[1];
      if (h.length === 3 || h.length === 4)
        h = [...h].map((c) => c + c).join("");
      if (h.length === 8 && h.endsWith("ff")) h = h.slice(0, 6);
      return h.length === 6 || h.length === 8 ? "#" + h : null;
    }
    m = v.match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const parts = m[1].split(/[\s,/]+/).filter(Boolean);
      const channel = (p) =>
        p.endsWith("%") ? (parseFloat(p) * 255) / 100 : parseFloat(p);
      const [r, g, b] = parts.slice(0, 3).map(channel);
      if ([r, g, b].some(Number.isNaN)) return null;
      let out = "#" + hex2(r) + hex2(g) + hex2(b);
      if (parts[3] !== undefined) {
        const a = parts[3].endsWith("%")
          ? parseFloat(parts[3]) / 100
          : parseFloat(parts[3]);
        if (!Number.isNaN(a) && a < 1) out += hex2(a * 255);
      }
      return out;
    }
    return NAMED[v] ?? null;
  }

  /** Colours used in the document, most used first: [{ color, count }]. */
  function colors(doc) {
    const counts = new Map();
    const add = (value) => {
      const color = normalizeColor(value);
      if (color) counts.set(color, (counts.get(color) ?? 0) + 1);
    };
    const fromCss = (css) => {
      const re = new RegExp(
        `(?:^|[;{\\s])(?:${COLOR_PROPS.join("|")})\\s*:\\s*([^;}!]+)`,
        "gi",
      );
      for (const m of css.matchAll(re)) add(m[1]);
    };
    for (const el of doc.getElementsByTagName("*")) {
      for (const prop of COLOR_PROPS) add(el.getAttribute(prop));
      const style = el.getAttribute("style");
      if (style) fromCss(style);
      if (el.localName === "style") fromCss(el.textContent ?? "");
    }
    return [...counts]
      .map(([color, count]) => ({ color, count }))
      .sort((a, b) => b.count - a.count || a.color.localeCompare(b.color));
  }

  // ---- facts -------------------------------------------------------------

  /** { width, height, viewBox, elements, tags: [[name, n]], colors, text, scripts }. */
  function info(doc) {
    const root = doc.documentElement;
    const all = [...doc.getElementsByTagName("*")];
    const tags = new Map();
    for (const el of all)
      tags.set(el.localName, (tags.get(el.localName) ?? 0) + 1);
    return {
      width: root.getAttribute("width"),
      height: root.getAttribute("height"),
      viewBox: root.getAttribute("viewBox"),
      elements: all.length,
      tags: [...tags].sort((a, b) => b[1] - a[1]),
      colors: colors(doc),
      text: all.some((el) => el.localName === "text"),
      scripts: all.some(
        (el) =>
          el.localName === "script" ||
          [...el.attributes].some((a) => /^on/i.test(a.name)),
      ),
    };
  }

  // ---- tidying -----------------------------------------------------------

  /** Namespaces only drawing programs read; their elements and attributes go. */
  const EDITOR_NS = [
    "http://www.inkscape.org/namespaces/inkscape",
    "http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd",
    "http://inkscape.sourceforge.net/DTD/sodipodi-0.dtd",
    "http://www.bohemiancoding.com/sketch/ns",
    "http://ns.adobe.com/AdobeIllustrator/10.0/",
    "http://ns.adobe.com/Graphs/1.0/",
    "http://ns.adobe.com/AdobeSVGViewerExtensions/3.0/",
    "http://ns.adobe.com/Variables/1.0/",
    "http://ns.adobe.com/SaveForWeb/1.0/",
    "http://ns.adobe.com/Extensibility/1.0/",
    "http://ns.adobe.com/Flows/1.0/",
    "http://ns.adobe.com/ImageReplacement/1.0/",
    "http://ns.adobe.com/GenericCustomNamespace/1.0/",
    "http://ns.adobe.com/XPath/1.0/",
    "http://purl.org/dc/elements/1.1/",
    "http://creativecommons.org/ns#",
    "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
    "http://www.serif.com/",
    "http://www.figma.com/figma/ns",
  ];
  /** Attributes whose numbers may be rounded. */
  const NUMERIC = new Set([
    "d",
    "points",
    "transform",
    "x",
    "y",
    "x1",
    "y1",
    "x2",
    "y2",
    "cx",
    "cy",
    "r",
    "rx",
    "ry",
    "width",
    "height",
    "offset",
    "stroke-width",
    "viewBox",
  ]);
  const KEEP_SPACE = new Set([
    "text",
    "tspan",
    "textPath",
    "style",
    "script",
    "title",
    "desc",
  ]);

  const XML_NS = "http://www.w3.org/XML/1998/namespace";
  /** Inside text, or under xml:space="preserve": spaces are content. */
  function keepsSpace(el) {
    for (let at = el; at; at = at.parentElement) {
      if (KEEP_SPACE.has(at.localName)) return true;
      if (at.getAttributeNS(XML_NS, "space") === "preserve") return true;
    }
    return false;
  }

  /**
   * Decimal places that cannot be seen at the drawing's size: 3 for a
   * drawing about 100 units across, more for smaller ones (an icon drawn in
   * a 0–1 box keeps 5).
   */
  function digitsFor(doc) {
    const root = doc.documentElement;
    const box = (root.getAttribute("viewBox") ?? "")
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => !Number.isNaN(n));
    const extent =
      box.length === 4
        ? Math.max(Math.abs(box[2]), Math.abs(box[3]))
        : Math.max(
            parseFloat(root.getAttribute("width")) || 0,
            parseFloat(root.getAttribute("height")) || 0,
          );
    if (!extent) return 3;
    return Math.min(6, Math.max(3, Math.ceil(3 - Math.log10(extent / 100))));
  }

  function round(value, digits) {
    return value.replace(/-?\d*\.\d+(?:e[-+]?\d+)?/gi, (n) => {
      const rounded = Number(Number(n).toFixed(digits));
      return String(Object.is(rounded, -0) ? 0 : rounded);
    });
  }

  /**
   * Tidies SVG markup without changing how it looks:
   * - drops comments, the XML declaration, the doctype, <metadata>, and the
   *   elements and attributes drawing programs (Inkscape, Illustrator,
   *   Sketch, Figma…) keep for themselves;
   * - drops empty groups and <defs>, and blank lines between elements;
   * - with `round`, rounds decimals in geometry to `digits` places (by
   *   default, as many as can be seen at the drawing's size).
   * Returns { text, removed: [labels], digits }.
   */
  function optimize(text, { digits, round: rounding = true } = {}) {
    const doc = parse(text);
    digits ??= digitsFor(doc);
    const removed = new Map();
    const note = (what) => removed.set(what, (removed.get(what) ?? 0) + 1);
    const walker = doc.createTreeWalker(
      doc,
      NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_PROCESSING_INSTRUCTION,
    );
    const drop = [];
    while (walker.nextNode()) drop.push(walker.currentNode);
    for (const node of drop) {
      note(node.nodeType === Node.COMMENT_NODE ? "コメント" : "処理命令");
      node.remove();
    }
    if (doc.doctype) {
      doc.doctype.remove();
      note("DOCTYPE");
    }
    // Ids something points at stay, with what they name.
    const source = new XMLSerializer().serializeToString(doc);
    const referenced = new Set(
      [...source.matchAll(/(?:url\(\s*['"]?#|href=["']#)([^'")\s]+)/g)].map(
        (m) => m[1],
      ),
    );
    const elements = [...doc.getElementsByTagName("*")];
    for (const el of elements) {
      if (!el.isConnected) continue;
      if (EDITOR_NS.includes(el.namespaceURI) || el.localName === "metadata") {
        note(el.localName === "metadata" ? "metadata" : "編集ソフトの要素");
        el.remove();
        continue;
      }
      for (const attr of [...el.attributes]) {
        const editorNs =
          EDITOR_NS.includes(attr.namespaceURI) ||
          (attr.prefix === "xmlns" && EDITOR_NS.includes(attr.value));
        if (editorNs) {
          el.removeAttributeNode(attr);
          note("編集ソフトの属性");
        } else if (
          rounding &&
          attr.namespaceURI === null &&
          NUMERIC.has(attr.name)
        ) {
          const next = round(attr.value, digits);
          if (next !== attr.value) {
            attr.value = next;
            note("丸めた数値");
          }
        }
      }
    }
    // Empty groups and defs, innermost first (a group can empty its parent).
    for (const el of [...doc.getElementsByTagName("*")].reverse()) {
      if (
        (el.localName === "g" || el.localName === "defs") &&
        el.namespaceURI === SVG_NS &&
        el.children.length === 0 &&
        !(el.textContent ?? "").trim() &&
        !referenced.has(el.getAttribute("id") ?? "")
      ) {
        el.remove();
        note(el.localName === "g" ? "空のグループ" : "空の defs");
      }
    }
    // Blank text between elements, except where spaces count.
    const blanks = [];
    const texts = doc.createTreeWalker(
      doc.documentElement,
      NodeFilter.SHOW_TEXT,
    );
    while (texts.nextNode()) {
      const node = texts.currentNode;
      const parent = node.parentElement;
      if (!node.data.trim() && parent && !keepsSpace(parent)) blanks.push(node);
    }
    blanks.forEach((n) => n.remove());
    const out = new XMLSerializer().serializeToString(doc);
    return {
      text: out + "\n",
      removed: [...removed].map(([what, n]) => `${what} ${n}`),
      digits,
    };
  }

  // ---- showing source ------------------------------------------------------

  const escape = (s) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  /** HTML of the markup with tags, attributes and values coloured. */
  function highlight(text, limit = 300_000) {
    const shown = text.length > limit ? text.slice(0, limit) : text;
    let html = "";
    let last = 0;
    const re =
      /<!--[\s\S]*?-->|<\/?[\w:.-]+(?:\s+[\w:.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*\s*\/?>|<\?[\s\S]*?\?>/g;
    for (const m of shown.matchAll(re)) {
      html += escape(shown.slice(last, m.index));
      const tag = m[0];
      if (tag.startsWith("<!--") || tag.startsWith("<?")) {
        html += `<span class="c">${escape(tag)}</span>`;
      } else {
        html += escape(tag).replace(
          /^(&lt;\/?)([\w:.-]+)|([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g,
          (all, open, name, attr, eq, value) =>
            open
              ? `${open}<span class="t">${name}</span>`
              : `<span class="a">${attr}</span>${eq}<span class="v">${value}</span>`,
        );
      }
      last = m.index + tag.length;
    }
    html += escape(shown.slice(last));
    if (shown !== text)
      html += `\n<span class="c">… 残り ${(text.length - limit).toLocaleString()} 文字は省略しています</span>`;
    return html;
  }

  /** "1.2 KB" and the like. */
  function size(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }
  const byteLength = (text) => new TextEncoder().encode(text).length;

  window.svgTools = {
    parse,
    info,
    colors,
    normalizeColor,
    optimize,
    highlight,
    size,
    byteLength,
  };
})();
