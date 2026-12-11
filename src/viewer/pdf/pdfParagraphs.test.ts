import { describe, expect, it } from "vitest";
import { joinWrappedLines } from "./joinWrappedLines";
import {
  paragraphText,
  type PdfTextItem,
  type SelectedPage,
} from "./pdfParagraphs";

const size = 10;
const advance = (char: string) =>
  /[\x20-\x7e]/.test(char) ? (char === " " ? 0.25 : 0.5) : 1;

type Spec = {
  text: string;
  x: number;
  /** Baseline (PDF user space, from the bottom). */
  y: number;
  size?: number;
  font?: string;
  content?: string;
};

function item({ text, x, y, size: s = size, font = "F1", content }: Spec) {
  const offsets: number[] = [];
  let width = 0;
  for (const char of text) {
    offsets.push(width);
    if (char.length === 2) offsets.push(width);
    width += advance(char) * s;
  }
  return {
    str: text,
    transform: [s, 0, 0, s, x, y],
    width,
    height: s,
    fontName: font,
    vertical: false,
    eol: true,
    offsets,
    content,
  } satisfies PdfTextItem;
}

/** One vertical column: characters run down from `top`. */
function column(text: string, x: number, top: number): PdfTextItem {
  const height = [...text].length * size;
  return {
    str: text,
    transform: [size, 0, 0, size, x, top],
    width: 0,
    height,
    fontName: "F1",
    vertical: true,
    eol: true,
    offsets: [...text].map((_, i) => i * size),
  };
}

function page(items: PdfTextItem[], paragraphs?: Map<string, number>) {
  return {
    items,
    selected: new Map(
      items.map((item, i) => [i, [0, item.str.length] as [number, number]]),
    ),
    paragraphs,
  } satisfies SelectedPage;
}

/** Lines 14 pt apart, from y = 700, all starting at x = 50. */
function lines(...texts: (string | Partial<Spec>)[]) {
  let y = 700;
  return texts.map((line) => {
    const spec = typeof line === "string" ? { text: line } : line;
    const it = item({ x: 50, y, ...spec } as Spec);
    y = (spec.y ?? y) - 14;
    return it;
  });
}

// 20 full-width characters fill a 200 pt column.
const full = (char: string) => char.repeat(20);

describe("paragraphText", () => {
  it("折り返しはつなぎ、右端の手前で終わる行のあとは改行を残す", () => {
    expect(
      paragraphText([
        page(lines(full("あ"), full("い"), "うえお。", full("か"), "きく。")),
      ]),
    ).toBe(`${full("あ")}${full("い")}うえお。\n${full("か")}きく。`);
  });

  it("字下げ、全角スペース、かぎかっこで始まる行は段落の始まりにする", () => {
    const items = lines(
      full("あ"),
      { text: "い".repeat(19), x: 60 },
      full("う"),
      "　" + "え".repeat(19),
      full("お"),
      "「" + "か".repeat(19),
    );
    expect(paragraphText([page(items)])).toBe(
      [
        full("あ"),
        "い".repeat(19) + full("う"),
        "え".repeat(19) + full("お"),
        "「" + "か".repeat(19),
      ].join("\n"),
    );
  });

  it("行の間隔が広いところで段落を分ける", () => {
    const items = lines(
      full("あ"),
      full("い"),
      full("う"),
      {
        text: full("え"),
        y: 650,
      },
      full("お"),
    );
    expect(paragraphText([page(items)])).toBe(
      `${full("あ")}${full("い")}${full("う")}\n${full("え")}${full("お")}`,
    );
  });

  it("文字の大きさやフォントが変わる見出しで分ける", () => {
    const items = [
      item({ text: "見出し", x: 50, y: 720, size: 14, font: "Bold" }),
      ...lines(full("あ"), full("い"), "う。"),
      item({ text: full("え"), x: 50, y: 650, font: "Bold" }),
    ];
    expect(paragraphText([page(items)])).toBe(
      `見出し\n${full("あ")}${full("い")}う。\n${full("え")}`,
    );
  });

  it("次の行の最初の字が入らないときだけ、短い行もつなぐ", () => {
    // The last character cannot start a line, so the one before it moved.
    expect(
      paragraphText([
        page(
          lines(full("か"), "あ".repeat(19), "い。" + "う".repeat(18), "え"),
        ),
      ]),
    ).toBe(full("か") + "あ".repeat(19) + "い。" + "う".repeat(18) + "え");
    // A normal character would have fitted: a paragraph ended there.
    expect(
      paragraphText([
        page(lines(full("か"), "あ".repeat(19), "い" + "う".repeat(19), "え")),
      ]),
    ).toBe(full("か") + "あ".repeat(19) + "\nい" + "う".repeat(19) + "え");
    // 「ー」 cannot start a line either: 「…ダ」 ends a character short.
    expect(
      paragraphText([
        page(lines(full("か"), full("き"), "あ".repeat(18) + "ダ", "メージ。")),
      ]),
    ).toBe(full("か") + full("き") + "あ".repeat(18) + "ダメージ。");
  });

  it("別のフォントの強調が次の行へ続くときはつなぐ", () => {
    // Emphasis in a smaller Gothic starts mid-line, fills the line and ends
    // on the next one; the lines differ in their main font and size.
    const emphasis = { font: "Gothic", size: 9 };
    const items: PdfTextItem[] = [
      ...lines(full("あ")),
      item({ text: "い".repeat(11), x: 50, y: 686 }),
      item({ text: "う".repeat(10), x: 160, y: 686, ...emphasis }),
      item({ text: "えお。", x: 50, y: 672, ...emphasis }),
      item({ text: full("か"), x: 50, y: 658 }),
    ];
    for (const it of items) it.eol = false;
    expect(paragraphText([page(items)])).toBe(
      `${full("あ")}${"い".repeat(11)}${"う".repeat(10)}えお。\n${full("か")}`,
    );
  });

  it("日本語の字の間に PDF.js が補った空白は除き、名前の間の空白は残す", () => {
    /** A line whose characters stand at `starts` (in characters). */
    const spaced = (text: string, starts: number[], y: number) => {
      const it = item({ text, x: 50, y });
      it.offsets = starts.map((start) => start * size);
      it.width = 20 * size;
      return it;
    };
    // 「る。 詠唱、 しばらく」: a proportional 。 and 、 (half a character)
    // stand in a full cell, and PDF.js put a space in the rest. 「幸 運」 is
    // letter-spaced. 「雪永 雫久」 has a space of its own (0.4 character).
    const text = "る。 詠唱、 幸 運 雪永 雫久";
    const starts = [
      0, 1, 1.5, 2, 3, 4, 4.5, 5, 6.1, 6.1, 7.2, 7.2, 8.2, 9.2, 9.6, 10.6,
    ];
    const latin = item({ text: "全員 5D10 のダ", x: 50, y: 686 });
    expect(paragraphText([page([spaced(text, starts, 700), latin])])).toBe(
      "る。詠唱、幸運雪永 雫久\n全員 5D10 のダ",
    );
  });

  it("英語は単語が入るかで決め、スペースとハイフンの決まりでつなぐ", () => {
    // Ragged right: lines end where the next word did not fit.
    const items = lines(
      "The quick brown fox jumps over the lazy",
      "dog and keeps running far inter-",
      "national roads until it stops.",
      "A new paragraph starts here and it goes",
      "on.",
    );
    expect(paragraphText([page(items)])).toBe(
      "The quick brown fox jumps over the lazy dog and keeps running far international roads until it stops.\nA new paragraph starts here and it goes on.",
    );
  });

  it("2 段組みは段ごとに右端を求め、次の段へ続く文はつなぐ", () => {
    // Columns at x = 50 and x = 300, each 200 pt wide, printed line by line.
    const left = (text: string, y: number) => item({ text, x: 50, y });
    const right = (text: string, y: number) => item({ text, x: 300, y });
    const items = [
      left(full("あ"), 700),
      right(full("か"), 700),
      left(full("い"), 686),
      right("きく。", 686),
      left(full("う"), 672),
      right("　" + "け".repeat(19), 672),
      left(full("え"), 658),
      right(full("こ"), 658),
    ];
    const selected = page(items);
    selected.selected = new Map([
      [0, [0, 20]],
      [2, [0, 20]],
      [4, [0, 20]],
      [6, [0, 20]],
    ]);
    expect(paragraphText([selected])).toBe(
      full("あ") + full("い") + full("う") + full("え"),
    );
    // Reading the left column, then the right one.
    const ordered = [0, 2, 4, 6, 1, 3, 5, 7].map((i) => items[i]);
    expect(paragraphText([page(ordered)])).toBe(
      full("あ") +
        full("い") +
        full("う") +
        full("え") +
        full("か") +
        "きく。\n" +
        "け".repeat(19) +
        full("こ"),
    );
  });

  it("画像の横の短い行は、そろって終わっていれば折り返しとみなす", () => {
    // Lines beside a picture are 13 characters wide, then the full width.
    const around = lines(
      full("あ"),
      "い".repeat(13),
      "う".repeat(13),
      "え".repeat(13),
      full("お"),
      "か。",
    );
    expect(paragraphText([page(around)])).toBe(
      full("あ") +
        "い".repeat(13) +
        "う".repeat(13) +
        "え".repeat(13) +
        full("お") +
        "か。",
    );
    // A paragraph that ends beside the picture.
    const ends = lines(
      "い".repeat(13),
      "う".repeat(13),
      "え".repeat(4),
      "き".repeat(13),
      "け".repeat(13),
      full("く"),
    );
    expect(paragraphText([page(ends)])).toBe(
      "い".repeat(13) +
        "う".repeat(13) +
        "え".repeat(4) +
        "\n" +
        "き".repeat(13) +
        "け".repeat(13) +
        full("く"),
    );
  });

  it("次のページへ続く文はつなぎ、新しい段落なら改行を残す", () => {
    const first = page(lines(full("あ"), full("い")));
    expect(
      paragraphText([first, page(lines(full("う"), full("う"), "え。"))]),
    ).toBe(full("あ") + full("い") + full("う") + full("う") + "え。");
    expect(
      paragraphText([
        first,
        page(lines({ text: "う".repeat(19), x: 60 }, full("う"), "え。")),
      ]),
    ).toBe(
      full("あ") + full("い") + "\n" + "う".repeat(19) + full("う") + "え。",
    );
  });

  it("箇条書きは記号で分け、記号の後ろにそろえた続きの行はつなぐ", () => {
    const items = lines(
      full("か"),
      "・" + "あ".repeat(19),
      { text: "い".repeat(5), x: 60 },
      "・" + "う".repeat(3),
    );
    expect(paragraphText([page(items)])).toBe(
      full("か") +
        "\n・" +
        "あ".repeat(19) +
        "い".repeat(5) +
        "\n・" +
        "う".repeat(3),
    );
  });

  it("タグがあれば、位置より段落の情報を優先する", () => {
    const items = lines(
      { text: "あ".repeat(10), content: "p1_mc0" },
      { text: "い".repeat(10), content: "p1_mc1" },
      { text: full("う"), content: "p1_mc2" },
      { text: full("え"), content: "p1_mc3" },
    );
    const tags = new Map([
      ["p1_mc0", 0],
      ["p1_mc1", 0],
      ["p1_mc2", 1],
      ["p1_mc3", 2],
    ]);
    expect(paragraphText([page(items, tags)])).toBe(
      "あ".repeat(10) + "い".repeat(10) + "\n" + full("う") + "\n" + full("え"),
    );
  });

  it("選んだ部分だけを出す", () => {
    const selected = page(lines(full("あ"), full("い"), "う。"));
    selected.selected = new Map([
      [0, [15, 20]],
      [1, [0, 20]],
      [2, [0, 1]],
    ]);
    expect(paragraphText([selected])).toBe("あ".repeat(5) + full("い") + "う");
  });

  it("ルビは除き、ルビで切れた親文字の行をつなぎ直す", () => {
    const ruby = (text: string, x: number, y: number) =>
      item({ text, x, y: y + 9, size: 5 });
    const heading = [
      { ...item({ text: "虚", x: 50, y: 720 }), eol: false },
      { ...ruby("きょ", 50, 720), eol: false },
      { ...item({ text: "臓の獣", x: 60, y: 720 }), eol: true },
    ];
    expect(
      paragraphText([
        page([...heading, ...lines(full("あ"), full("い"), "う。")]),
      ]),
    ).toBe("虚臓の獣\n" + full("あ") + full("い") + "う。");
  });

  it("項目の間が大きく空いた行（表や「名前：値」の並び）は、行ごとに分ける", () => {
    const row = (y: number, ...cells: [string, number][]) =>
      cells.map(([text, x], i) => ({
        ...item({ text, x, y }),
        eol: i === cells.length - 1,
      }));
    const items = [
      ...lines(full("あ"), full("い")),
      ...row(672, ["身長：160", 50], ["体重：50", 115], ["血液型：A", 175]),
      ...row(658, ["好きな物：海", 50], ["嫌いな物：雨", 135]),
    ];
    expect(paragraphText([page(items)])).toBe(
      full("あ") +
        full("い") +
        "\n身長：160体重：50血液型：A\n好きな物：海嫌いな物：雨",
    );
  });

  it("縦書きも、行が下端まで届くかで決める", () => {
    // Columns 20 characters tall, from the right.
    const items = [
      column(full("あ"), 500, 700),
      column("いう。", 486, 700),
      column("　" + "え".repeat(19), 472, 700),
      column(full("お"), 458, 700),
      column("か。", 444, 700),
    ];
    expect(paragraphText([page(items)])).toBe(
      full("あ") + "いう。\n" + "え".repeat(19) + full("お") + "か。",
    );
  });

  it("縦書きの句読点とかぎかっこは横書きの字に戻して判定する", () => {
    const items = [
      column("あ".repeat(19) + "︒", 500, 700),
      column("﹁" + "い".repeat(5) + "﹂", 486, 700),
    ];
    expect(paragraphText([page(items)])).toBe(
      "あ".repeat(19) + "。\n「" + "い".repeat(5) + "」",
    );
  });

  it("位置の手がかりがない改行は、今までどおりすべてつなぐ", () => {
    expect(joinWrappedLines("あ\nい\n\nう")).toBe("あいう");
  });
});
