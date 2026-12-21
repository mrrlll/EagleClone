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
        { ...text("小鳥遊", 58, 482), mcid: 3, paragraph: 1 },
      ],
    },
    { lines: [text("深淵を覗く", 40, 530), text("小鳥遊", 58, 482)] },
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
