import { expect, it } from "vitest";
import {
  backgroundUrls,
  bestSource,
  dedupe,
  formatOf,
  formats,
  largestFromSrcset,
  passes,
  type ImageFacts,
} from "./images";

const base = "https://example.test/gallery/page.html";
const image = (patch: Partial<ImageFacts>): ImageFacts => ({
  currentSrc: "https://example.test/thumb.jpg",
  src: "https://example.test/thumb.jpg",
  srcset: null,
  sources: [],
  attributes: {},
  link: null,
  ...patch,
});

it("一番大きい srcset を選び、カンマを含む URL も壊さない", () => {
  expect(
    largestFromSrcset("a-320.jpg 320w, a-1280.jpg 1280w, a-640.jpg 640w", base),
  ).toBe("https://example.test/gallery/a-1280.jpg");
  expect(largestFromSrcset("x1.png 1x, x3.png 3x, x2.png 2x", base)).toBe(
    "https://example.test/gallery/x3.png",
  );
  expect(
    largestFromSrcset(
      "https://cdn.test/i/w_200,h_100/p.jpg 200w, https://cdn.test/i/w_900,h_450/p.jpg 900w",
      base,
    ),
  ).toBe("https://cdn.test/i/w_900,h_450/p.jpg");
});

it("高解像度版は、画像へのリンク、元画像の属性、srcset、表示中の順で選ぶ", () => {
  expect(bestSource(image({ link: "/full/photo.png?x=1" }), base)).toBe(
    "https://example.test/full/photo.png?x=1",
  );
  // A link to a page (not an image) is ignored.
  expect(
    bestSource(
      image({ link: "/article/1", srcset: "big.jpg 2000w, small.jpg 200w" }),
      base,
    ),
  ).toBe("https://example.test/gallery/big.jpg");
  expect(
    bestSource(image({ attributes: { "data-original": "orig.webp" } }), base),
  ).toBe("https://example.test/gallery/orig.webp");
  // A lazy loader's data-src that repeats the shown image says nothing new.
  expect(
    bestSource(
      image({
        attributes: { "data-src": "https://example.test/thumb.jpg" },
        sources: ["pic-1600.avif 1600w"],
      }),
      base,
    ),
  ).toBe("https://example.test/gallery/pic-1600.avif");
  expect(bestSource(image({}), base)).toBe("https://example.test/thumb.jpg");
  expect(
    bestSource(
      image({ currentSrc: "", src: "", link: "javascript:alert(1)" }),
      base,
    ),
  ).toBeNull();
});

it("背景画像の URL を取り出し、ページの外の形式は捨てる", () => {
  expect(
    backgroundUrls(
      "linear-gradient(red, blue), url(\"a.png\"), url(b.jpg), url('chrome://x')",
      base,
    ),
  ).toEqual([
    "https://example.test/gallery/a.png",
    "https://example.test/gallery/b.jpg",
  ]);
});

it("形式と大きさで絞り込み、大きさが分からないものは読み込むまで残す", () => {
  const filter = { minWidth: 200, minHeight: 100, formats: new Set(formats) };
  const item = (url: string, width = 0, height = 0) => ({
    url,
    preview: url,
    title: "",
    width,
    height,
  });
  expect(passes(item("https://e.test/a.png", 300, 150), filter)).toBe(true);
  expect(passes(item("https://e.test/a.png", 100, 150), filter)).toBe(false);
  expect(passes(item("https://e.test/a.png"), filter)).toBe(true);
  filter.formats.delete("png");
  expect(passes(item("https://e.test/a.png", 300, 150), filter)).toBe(false);
  expect(formatOf("data:image/svg+xml;base64,AA")).toBe("svg");
  expect(formatOf("https://e.test/p.JPEG?q=1")).toBe("jpg");
  expect(formatOf("https://e.test/raw")).toBe("other");
  expect(
    dedupe([item("https://e.test/a.png"), item("https://e.test/a.png", 5, 5)]),
  ).toEqual([item("https://e.test/a.png", 5, 5)]);
});
