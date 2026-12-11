// A PDF for "copy keeping paragraphs": paragraphs with indents (offset and
// full-width space), dialogue in 「」, a heading, two columns where a
// paragraph runs on into the next column, English with ragged lines and a
// hyphen, a tagged page whose tags disagree with the layout, and vertical
// text. Each page lists the paragraphs a full selection should give.

const japaneseSize = 12;
const englishSize = 11;
const leading = 20;
const pageWidth = 420;
const pageHeight = 600;
const top = 560;

// Characters that cannot start a line: the character before moves down.
const closing = /^[、。」』）]/u;

/** Wrap Japanese text into lines of `width` characters (all full width). */
function wrapJapanese(text, width, firstWidth = width) {
  const chars = [...text];
  const lines = [];
  let start = 0;
  while (start < chars.length) {
    let end = Math.min(
      chars.length,
      start + (lines.length ? width : firstWidth),
    );
    if (end < chars.length && closing.test(chars[end])) end--;
    lines.push(chars.slice(start, end).join(""));
    start = end;
  }
  return lines;
}

// Helvetica advances (1/1000 em) for the characters used below.
const helvetica = {
  " ": 278,
  ",": 278,
  ".": 278,
  "-": 333,
  A: 667,
  E: 667,
  N: 722,
  S: 667,
  T: 611,
  W: 944,
  a: 556,
  b: 556,
  c: 500,
  d: 556,
  e: 556,
  f: 278,
  g: 556,
  h: 556,
  i: 222,
  j: 222,
  k: 500,
  l: 222,
  m: 833,
  n: 556,
  o: 556,
  p: 556,
  q: 556,
  r: 333,
  s: 500,
  t: 278,
  u: 556,
  v: 500,
  w: 722,
  x: 500,
  y: 500,
  z: 500,
};
const englishWidth = (text) =>
  [...text].reduce((sum, char) => sum + helvetica[char], 0) *
  (englishSize / 1000);

/** Greedy ragged-right wrap; a long word that does not fit is hyphenated. */
function wrapEnglish(text, width) {
  const lines = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (englishWidth(next) <= width) {
      line = next;
      continue;
    }
    let cut = 0;
    for (let i = 4; i <= word.length - 4; i++)
      if (englishWidth(`${line} ${word.slice(0, i)}-`) <= width) cut = i;
    if (word.length >= 10 && cut) {
      lines.push(`${line} ${word.slice(0, cut)}-`);
      line = word.slice(cut);
    } else {
      lines.push(line);
      line = word;
    }
  }
  lines.push(line);
  return lines;
}

const paragraphsA = [
  "霧の深い朝、探索者たちは港町の古い宿を出て、坂道を上りながら昨夜聞いた奇妙な鐘の音について話し合った。誰もが同じ夢を見たと言い、その夢の中で海の底から呼ぶ声を聞いたという。",
  "宿の主人は何も知らないと繰り返したが、帳場の奥にしまわれた古い日誌には、三十年前にも同じ鐘が鳴ったことが記されていた。",
  "「あの鐘は誰が鳴らしているのですか」",
  "「町の者は誰も知りません。ただ、鐘が鳴った年には必ず誰かが海へ消えるのです。昔からそう決まっているのですよ」",
  "探索者たちは顔を見合わせ、日誌の続きを読むことにした。",
];

const columnText = [
  "灯台へ続く道は崖に沿って細く曲がり、ところどころで石垣が崩れて海が見えた。風は冷たく、潮の匂いに混じって何かが焼けるような匂いがした。",
  "灯台守の小屋には誰もいなかった。机の上の手紙は書きかけのままだった。",
];

const englishText = [
  "The investigators walked along the harbour wall while the fog rolled in from the sea, and every sound seemed to come from somewhere far away.",
  "At the end of the pier stood an international shipping office whose windows had been boarded up for years, although a light still burned inside.",
  "Nobody in town would say who kept the lamp lit.",
];

const verticalText = [
  "夜が明けると、町の人々は何事もなかったかのように市場へ向かった。だが探索者たちは、広場の石畳に残る濡れた足跡に気づいていた。",
  "足跡は海から上がり、教会の裏手へと続いていた。",
];

/** Pages: lines to print and the paragraphs a full selection gives. */
export function paragraphPages() {
  const pages = [];

  // 1: heading, then indented paragraphs and dialogue (30 characters wide).
  {
    const lines = [
      { font: "J", size: 18, x: 30, y: top, text: "第一章　霧の町" },
    ];
    let y = top - 36;
    const push = (text, x = 30) => {
      lines.push({ font: "J", size: japaneseSize, x, y, text });
      y -= leading;
    };
    const [a, b, c, d, e] = paragraphsA;
    // Indented by position.
    wrapJapanese(a, 30, 29).forEach((line, i) => push(line, i ? 30 : 42));
    // Indented with a full-width space.
    wrapJapanese(`　${b}`, 30).forEach((line) => push(line));
    for (const text of [c, d]) wrapJapanese(text, 30).forEach((l) => push(l));
    wrapJapanese(`　${e}`, 30).forEach((line) => push(line));
    pages.push({
      lines,
      paragraphs: ["第一章 霧の町", a, b, c, d, e],
    });
  }

  // 2: two columns of 15 characters; the first paragraph runs on into the
  // right column. Printed column by column.
  {
    const lines = [];
    const [a, b] = columnText;
    const all = [
      ...wrapJapanese(a, 15, 14).map((text, i) => ({ text, indent: !i })),
      ...wrapJapanese(`　${b}`, 15).map((text) => ({ text, indent: false })),
    ];
    all.forEach(({ text, indent }, i) => {
      const column = i < 4 ? 0 : 1;
      const row = column ? i - 4 : i;
      lines.push({
        font: "J",
        size: japaneseSize,
        x: (column ? 225 : 30) + (indent ? japaneseSize : 0),
        y: top - row * leading,
        text,
      });
    });
    pages.push({ lines, paragraphs: [a, b] });
  }

  // 3: English, ragged right; the second paragraph is indented.
  {
    const lines = [];
    let y = top;
    const [a, b, c] = englishText;
    wrapEnglish(a, 300).forEach((text) => {
      lines.push({ font: "H", size: englishSize, x: 30, y, text });
      y -= 16;
    });
    y -= 10;
    wrapEnglish(b, 300).forEach((text) => {
      lines.push({ font: "H", size: englishSize, x: 30, y, text });
      y -= 16;
    });
    wrapEnglish(c, 285).forEach((text, i) => {
      lines.push({ font: "H", size: englishSize, x: i ? 30 : 45, y, text });
      y -= 16;
    });
    pages.push({ lines, paragraphs: [a, b, c] });
  }

  // 4: tagged. The layout says the first two lines are separate and the
  // last two run on; the tags say the opposite, and win.
  {
    const texts = [
      ["タグの付いた段落の", 0],
      ["二行目は、一行目より長いが同じ段落である。", 0],
      ["ここで終わる段落は、右端までそろっている。", 1],
      ["次の段落は字下げのない行から始まっている。", 2],
    ];
    const lines = texts.map(([text, paragraph], i) => ({
      font: "J",
      size: japaneseSize,
      x: 30,
      y: top - i * leading,
      text,
      mcid: i,
      paragraph,
    }));
    // Every line but the first is 21 characters, so by the layout they
    // run on; the tags put a paragraph break before the last two.
    pages.push({
      lines,
      tagged: true,
      paragraphs: [texts[0][0] + texts[1][0], texts[2][0], texts[3][0]],
    });
  }

  // 5: vertical, 20 characters a column, columns from the right.
  {
    const lines = [];
    const [a, b] = verticalText;
    const columns = [
      ...wrapJapanese(`　${a}`, 20),
      ...wrapJapanese(`　${b}`, 20),
    ];
    columns.forEach((text, i) => {
      lines.push({
        font: "V",
        size: japaneseSize,
        x: 380 - i * leading,
        y: top,
        text,
      });
    });
    pages.push({ lines, vertical: true, paragraphs: [a, b] });
  }
  return pages;
}

const escape = (text) => text.replace(/[\\()]/g, (c) => `\\${c}`);

/** The PDF bytes for `paragraphPages()`. */
export function paragraphPdf(pages = paragraphPages()) {
  const chars = [
    ...new Set(
      pages.flatMap((page) =>
        page.lines.filter((l) => l.font !== "H").flatMap((l) => [...l.text]),
      ),
    ),
  ];
  const cid = (char) => chars.indexOf(char) + 1;
  const hex = (n) => n.toString(16).padStart(4, "0").toUpperCase();
  const utf16 = (char) =>
    [...Buffer.from(char, "utf16le").swap16()]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
  const stream = (body) =>
    `<< /Length ${Buffer.byteLength(body)} >>\nstream\n${body}\nendstream`;
  const toUnicode = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def /CMapType 2 def",
    "1 begincodespacerange <0000> <FFFF> endcodespacerange",
    ...Array.from({ length: Math.ceil(chars.length / 100) }, (_, block) => {
      const part = chars.slice(block * 100, block * 100 + 100);
      return [
        `${part.length} beginbfchar`,
        ...part.map((char) => `<${hex(cid(char))}> <${utf16(char)}>`),
        "endbfchar",
      ].join("\n");
    }),
    "endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");

  // 1 catalog, 2 pages, 3 Type0 H, 4 Type0 V, 5 CID font, 6 descriptor,
  // 7 ToUnicode, 8 Helvetica, then per page: page and contents; the tags last.
  const objects = [];
  const fixed = 8;
  const pageRef = (i) => fixed + 1 + i * 2;
  const taggedIndex = pages.findIndex((page) => page.tagged);
  const structStart = fixed + pages.length * 2 + 1;
  const tagged = pages[taggedIndex];
  const paragraphCount = tagged
    ? Math.max(...tagged.lines.map((l) => l.paragraph)) + 1
    : 0;
  objects.push(
    `<< /Type /Catalog /Pages 2 0 R${tagged ? ` /MarkInfo << /Marked true >> /StructTreeRoot ${structStart} 0 R` : ""} >>`,
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageRef(i)} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type0 /BaseFont /SampleMincho /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /SampleMincho /Encoding /Identity-V /DescendantFonts [5 0 R] /ToUnicode 7 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SampleMincho /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 6 0 R /DW 1000 >>",
    "<< /Type /FontDescriptor /FontName /SampleMincho /Flags 6 /FontBBox [0 -141 1000 859] /ItalicAngle 0 /Ascent 859 /Descent -141 /CapHeight 700 /StemV 80 >>",
    stream(toUnicode),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  );
  pages.forEach((page, i) => {
    const content = page.lines
      .map((line) => {
        const font = { J: "/F1", V: "/F2", H: "/F3" }[line.font];
        const text =
          line.font === "H"
            ? `(${escape(line.text)})`
            : `<${[...line.text].map((char) => hex(cid(char))).join("")}>`;
        const shown = `BT ${font} ${line.size} Tf 1 0 0 1 ${line.x} ${line.y} Tm ${text} Tj ET`;
        return line.mcid === undefined
          ? shown
          : `/P << /MCID ${line.mcid} >> BDC ${shown} EMC`;
      })
      .join("\n");
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 8 0 R >> >> /Contents ${pageRef(i) + 1} 0 R${page.tagged ? " /StructParents 0" : ""} >>`,
      stream(content),
    );
  });
  if (tagged) {
    // root, document, then one P per paragraph.
    const root = structStart;
    const doc = structStart + 1;
    const p = (n) => structStart + 2 + n;
    objects.push(
      `<< /Type /StructTreeRoot /K [${doc} 0 R] /ParentTree << /Nums [0 [${tagged.lines.map((l) => `${p(l.paragraph)} 0 R`).join(" ")}]] >> /ParentTreeNextKey 1 >>`,
      `<< /Type /StructElem /S /Document /P ${root} 0 R /K [${Array.from({ length: paragraphCount }, (_, n) => `${p(n)} 0 R`).join(" ")}] >>`,
    );
    for (let n = 0; n < paragraphCount; n++) {
      const mcids = tagged.lines
        .filter((l) => l.paragraph === n)
        .map((l) => l.mcid);
      objects.push(
        `<< /Type /StructElem /S /P /P ${doc} 0 R /Pg ${pageRef(taggedIndex)} 0 R /K [${mcids.join(" ")}] >>`,
      );
    }
  }
  let pdf = "%PDF-1.7\n";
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
