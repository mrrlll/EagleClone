// Selection highlights follow a proportional Japanese font with letter spacing.
//
// Many Japanese PDFs are set in proportional fonts (MS PMincho and the like):
// kana are narrower than kanji and every glyph has its own advance, often
// with character spacing (Tc) for justification. The PDF.js text layer draws
// each run in a generic CSS font with full-width kana and stretches only the
// whole run, so characters drifted by up to half a character. The fixture
// uses the same advances through a CID font /W array, plus Tc and a space.
import assert from "node:assert/strict";
import { join } from "node:path";
import { studies, withApp } from "./support/app.mjs";

const fontSize = 20;
const charSpacing = 1.2;
const origin = 30;
const line = "2 人の少女はゆっくりとHO4 の元へと歩み寄る。";
// Advances in 1/1000 em, close to MS PMincho.
const widths = {
  2: 500,
  " ": 286,
  H: 700,
  O: 760,
  4: 500,
  人: 1000,
  少: 1000,
  女: 1000,
  元: 1000,
  歩: 1000,
  寄: 1000,
  の: 917,
  は: 902,
  ゆ: 862,
  っ: 674,
  く: 652,
  り: 949,
  と: 935,
  へ: 994,
  み: 922,
  る: 852,
  "。": 1000,
};

/** Positions (PDF points from the left edge) where each character starts. */
function advances() {
  const starts = [];
  let x = origin;
  for (const char of line) {
    starts.push(x);
    x += (widths[char] / 1000) * fontSize + charSpacing;
  }
  return starts;
}

function proportionalPdf() {
  const chars = [...new Set(line)];
  const cid = (char) => chars.indexOf(char) + 1;
  const hex = (n) => n.toString(16).padStart(4, "0").toUpperCase();
  const utf16 = (char) =>
    [...Buffer.from(char, "utf16le").swap16()]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  const toUnicode = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    `${chars.length} beginbfchar`,
    ...chars.map((char) => `<${hex(cid(char))}> <${utf16(char)}>`),
    "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");
  const text = `<${[...line].map((char) => hex(cid(char))).join("")}>`;
  const content = `BT /F1 ${fontSize} Tf ${charSpacing} Tc ${origin} 120 Td ${text} Tj ET`;
  const stream = (body) =>
    `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    stream(content),
    "<< /Type /Font /Subtype /Type0 /BaseFont /ProportionalMincho /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 8 0 R >>",
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /ProportionalMincho /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 1000 /W [1 [${chars.map((char) => widths[char]).join(" ")}]] >>`,
    "<< /Type /FontDescriptor /FontName /ProportionalMincho /Flags 6 /FontBBox [0 -141 1000 859] /ItalicAngle 0 /Ascent 859 /Descent -141 /CapHeight 700 /StemV 80 >>",
    stream(toUnicode),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets)
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(pdf);
}

const starts = advances();
await withApp(
  "pdf-text-runs",
  {
    build: (folder) =>
      new Map([
        ...studies(folder, 1),
        [join(folder, "字送り.pdf"), proportionalPdf()],
      ]),
  },
  async (app) => {
    const { browser, run } = app;
    await app.waitTiles(1);
    await app.search("字送り");
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    await browser.$(".tile").doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();

    /** Distance (PDF points) between each text-layer character and the PDF. */
    const measure = () =>
      browser.execute(
        (line, starts) => {
          const layer = document.querySelector(".textLayer");
          const span = [
            ...layer.querySelectorAll('span[role="presentation"]'),
          ].find((s) => s.textContent.replace(/ (?=H)/, "") === line);
          if (!span) return null;
          const box = layer.getBoundingClientRect();
          const factor = box.width / 600;
          const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
          const errors = [];
          let index = 0;
          for (let node = walker.nextNode(); node; node = walker.nextNode())
            for (let i = 0; i < node.data.length; i++) {
              // PDF.js adds a space before "HO4"; the PDF has none.
              if (node.data[i] !== line[index]) continue;
              const range = document.createRange();
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              const left = range.getBoundingClientRect().left;
              errors.push((left - box.left) / factor - starts[index]);
              index++;
            }
          return {
            runs: span.hasAttribute("data-pdf-runs"),
            count: index,
            max: Math.max(...errors.map(Math.abs)),
            errors: errors.map((e) => e.toFixed(2)).join(" "),
          };
        },
        line,
        starts,
      );
    const check = async (label) => {
      await browser.waitUntil(async () => (await measure())?.runs === true, {
        timeoutMsg: `${label}: text runs applied`,
      });
      const result = await measure();
      assert.equal(result.count, line.length, `${label}: every character`);
      // Without the runs the drift reaches 7 points (0.35 em) here.
      assert.ok(
        result.max < 0.06 * fontSize + 0.5,
        `${label}: maximum drift ${result.max.toFixed(2)} PDF points: ${result.errors}`,
      );
      return result;
    };
    const select = async (from, to) => {
      const points = await browser.execute(
        (from, to, starts) => {
          const box = document
            .querySelector(".textLayer")
            .getBoundingClientRect();
          const factor = box.width / 600;
          return {
            x1: box.left + (starts[from] + 1.5) * factor,
            x2: box.left + (starts[to] - 1.5) * factor,
            y: box.top + (200 - 120 - 7) * factor,
          };
        },
        from,
        to,
        starts,
      );
      await browser
        .action("pointer")
        .move({ x: Math.round(points.x1), y: Math.round(points.y) })
        .down()
        .move({
          x: Math.round(points.x2),
          y: Math.round(points.y),
          duration: 200,
        })
        .up()
        .perform();
      return browser.execute(() => {
        const selection = window.getSelection();
        const rects = [...selection.getRangeAt(0).getClientRects()].filter(
          (r) => r.width > 0,
        );
        const box = document
          .querySelector(".textLayer")
          .getBoundingClientRect();
        const factor = box.width / 600;
        return {
          text: selection.toString(),
          left: (Math.min(...rects.map((r) => r.left)) - box.left) / factor,
          right: (Math.max(...rects.map((r) => r.right)) - box.left) / factor,
        };
      });
    };

    for (const scale of ["1.5", "0.75", "page-width"]) {
      await browser
        .$('[aria-label="PDFの倍率"]')
        .selectByAttribute("value", scale);
      await browser.pause(300);
      await check(scale);
    }
    await browser
      .$('[aria-label="PDFの倍率"]')
      .selectByAttribute("value", "1.5");
    await browser.pause(300);
    await check("150% again");
    // Drag over "少女はゆっくりと" like the owner did.
    const from = [...line].indexOf("少");
    const to = [...line].indexOf("H");
    const selected = await select(from, to);
    assert.equal(selected.text, "少女はゆっくりと");
    const slack = 0.1 * fontSize;
    assert.ok(
      Math.abs(selected.left - starts[from]) < slack,
      `highlight starts at ${selected.left.toFixed(1)}, PDF ${starts[from].toFixed(1)}`,
    );
    assert.ok(
      Math.abs(selected.right - (starts[to] - charSpacing)) < slack,
      `highlight ends at ${selected.right.toFixed(1)}, PDF ${(starts[to] - charSpacing).toFixed(1)}`,
    );
    await browser.saveScreenshot(join(run, "pdf-text-runs-selected.png"));
    app.check(
      "Characters of a proportional font with Tc stay within 0.06 em of the PDF advances at 150%, 75% and page width, and a drag selects and highlights exactly the dragged characters",
    );

    // Search highlights rewrite the spans; the runs come back afterwards.
    await browser.$('[aria-label="PDF内を検索"]').setValue("ゆっくり");
    await browser.waitUntil(() =>
      browser.execute(() => !!document.querySelector(".textLayer .highlight")),
    );
    await browser.keys("Escape");
    await browser.waitUntil(() =>
      browser.execute(() => !document.querySelector(".textLayer .highlight")),
    );
    await check("after search");
    app.check("Runs are restored after search highlights are cleared");

    await browser.$('[aria-label="4ペインに切り替える"]').click();
    await browser.pause(300);
    await check("four panes");
    app.check("Runs hold in the four-pane layout");
  },
);
