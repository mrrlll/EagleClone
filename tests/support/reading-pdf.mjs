import { paragraphPdf } from "./paragraph-pdf.mjs";

const text = (text, x, y, size = 18, font = "J") => ({
  text,
  x,
  y,
  size,
  font,
});

export function readingPdf() {
  return paragraphPdf([
    {
      tagged: true,
      lines: [
        {
          ...text("深淵", 40, 530),
          ruby: { role: "RB", group: 1 },
          mcid: 0,
          paragraph: 0,
        },
        {
          ...text("アビス", 46, 546, 8),
          ruby: { role: "RT", group: 1 },
          mcid: 1,
          paragraph: 0,
        },
        { ...text("を覗く", 76, 530), mcid: 2, paragraph: 0 },
        {
          ...text("小鳥遊", 58, 482),
          ruby: { role: "RB", group: 2 },
          mcid: 3,
          paragraph: 1,
        },
        {
          ...text("たかなし", 62, 498, 8),
          ruby: { role: "RT", group: 2 },
          mcid: 4,
          paragraph: 1,
        },
        {
          ...text("一色", 58, 434),
          ruby: { role: "RB", group: 3 },
          mcid: 5,
          paragraph: 2,
        },
        {
          ...text("いっしき", 60, 450, 8),
          ruby: { role: "RT", group: 3 },
          mcid: 6,
          paragraph: 2,
        },
        {
          ...text("一色", 58, 396),
          ruby: { role: "RB", group: 4 },
          mcid: 7,
          paragraph: 3,
        },
        {
          ...text("ひといろ", 60, 412, 8),
          ruby: { role: "RT", group: 4 },
          mcid: 8,
          paragraph: 3,
        },
        { ...text("一色です", 58, 352), mcid: 9, paragraph: 4 },
        {
          ...text("生物", 58, 312),
          ruby: { role: "RB", group: 5 },
          mcid: 10,
          paragraph: 5,
        },
        {
          ...text("ナマモノ", 60, 328, 8),
          ruby: { role: "RT", group: 5 },
          mcid: 11,
          paragraph: 5,
        },
        { ...text("小鳥湖", 58, 268), mcid: 12, paragraph: 6 },
      ],
    },
    {
      lines: [
        text("深淵を覗く", 40, 530),
        text("小鳥遊", 58, 482),
        text("生物の授業", 58, 434),
        text("小鳥湖", 58, 385),
      ],
    },
    {
      lines: [
        text("深淵を覗く", 40, 530),
        text("しんえん", 42, 546, 8),
        text("読める", 58, 482),
      ],
    },
    {
      lines: [
        text("深淵を覗く", 315, 555, 18, "V"),
        text("しんえん", 331, 553, 8, "V"),
        text("小鳥遊", 265, 555, 18, "V"),
      ],
    },
  ]);
}

export function cellReadingPdf() {
  return paragraphPdf([
    {
      tagged: true,
      lines: [
        { ...text("生", 40, 530), paragraph: 0, mcid: 0, paragraphRole: "TD" },
        { ...text("物", 58, 530), paragraph: 1, mcid: 1, paragraphRole: "TD" },
        { ...text("生物の授業", 40, 425), paragraph: 2, mcid: 2 },
      ],
    },
  ]);
}
