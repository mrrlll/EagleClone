// Compare text-layer character boundaries with the known PDF text advances.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { root, studies, withApp } from "./support/app.mjs";

const japanese = "あ、。あ、。 あ、。あ、。 あ、。あ、。 あ、。あ、。";
const pdf = await readFile(join(root, "tests/fixtures/pdf-spacing.pdf"));
await withApp(
  "pdf-reader",
  {
    build: (folder) =>
      new Map([...studies(folder, 1), [join(folder, "文字位置.pdf"), pdf]]),
  },
  async (app) => {
    const { browser, run } = app;
    await app.waitTiles(1);
    await app.search("文字位置");
    await browser.waitUntil(
      async () => (await browser.$$(".tile")).length === 1,
    );
    await browser.$(".tile").doubleClick();
    await browser.$(".pdf-reader").waitForDisplayed();
    await browser.waitUntil(() =>
      browser.execute(() =>
        [...document.querySelectorAll(".textLayer span")].some((s) =>
          s.textContent.includes("あ、。"),
        ),
      ),
    );
    const check = async (label, rotated = false) => {
      const result = await browser.execute(
        (text, rotated) => {
          const span = [...document.querySelectorAll(".textLayer span")].find(
            (s) => s.textContent === text && s.matches('[role="presentation"]'),
          );
          if (!span) return null;
          const page = span.closest(".page").getBoundingClientRect();
          const factor = page.width / (rotated ? 300 : 900);
          let position = rotated ? 0 : 30;
          let first;
          // Text spans may hold letter-spaced runs (pdfTextRuns.ts).
          const point = (element, index) => {
            const walker = document.createTreeWalker(
              element,
              NodeFilter.SHOW_TEXT,
            );
            let last;
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (index < node.data.length) return [node, index];
              index -= node.data.length;
              last = node;
            }
            return [last, last.data.length];
          };
          const errors = [...text].map((char, i) => {
            const range = document.createRange();
            range.setStart(...point(span, i));
            range.setEnd(...point(span, i + 1));
            const bounds = range.getBoundingClientRect();
            const actual = rotated ? bounds.top : bounds.left;
            first ??= actual;
            const error =
              (actual - (rotated ? first : page.left)) / factor - position;
            position += char === " " ? 5.54 : 20;
            return error;
          });
          return {
            max: Math.max(...errors.map(Math.abs)),
            errors,
            // Either the punctuation fix or the letter-spaced runs.
            adjusted:
              span.hasAttribute("data-pdf-spacing-adjusted") ||
              span.hasAttribute("data-pdf-runs"),
          };
        },
        japanese,
        rotated,
      );
      assert.ok(result, `${label}: text layer available`);
      assert.equal(result.adjusted, true);
      assert.ok(
        result.max < 2,
        `${label}: maximum boundary error ${result.max.toFixed(2)} PDF points`,
      );
    };
    await browser
      .$('[aria-label="PDFの倍率"]')
      .selectByAttribute("value", "1.5");
    await browser.waitUntil(() =>
      browser.execute(
        () =>
          document.querySelector(
            "[data-pdf-spacing-adjusted], [data-pdf-runs]",
          ) !== null,
      ),
    );
    await check("150%");
    const english = await browser.execute(() => {
      const span = [...document.querySelectorAll(".textLayer span")].find((s) =>
        s.textContent.startsWith("This is, English."),
      );
      return {
        adjusted: span.hasAttribute("data-pdf-spacing-adjusted"),
        transform: getComputedStyle(span).transform,
      };
    });
    assert.equal(english.adjusted, false);
    assert.notEqual(english.transform, "none");
    await browser.saveScreenshot(join(run, "pdf-spacing.png"));
    await browser
      .$('[aria-label="PDFの倍率"]')
      .selectByAttribute("value", "0.75");
    await browser.pause(300);
    await check("75%");
    const endpoints = await browser.execute((text) => {
      const span = [...document.querySelectorAll(".textLayer span")].find(
        (element) =>
          element.textContent === text &&
          element.matches('[role="presentation"]'),
      );
      // Text spans may hold letter-spaced runs (pdfTextRuns.ts).
      const point = (element, index) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let last;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (index < node.data.length) return [node, index];
          index -= node.data.length;
          last = node;
        }
        return [last, last.data.length];
      };
      const range = document.createRange();
      range.setStart(...point(span, 0));
      range.setEnd(...point(span, 2));
      const rect = range.getBoundingClientRect();
      return {
        start: rect.left + 1,
        end: rect.right - 1,
        y: (rect.top + rect.bottom) / 2,
      };
    }, japanese);
    await browser
      .action("pointer")
      .move({ x: Math.round(endpoints.start), y: Math.round(endpoints.y) })
      .down()
      .move({
        x: Math.round(endpoints.end),
        y: Math.round(endpoints.y),
        duration: 200,
      })
      .up()
      .perform();
    assert.ok(
      (await browser.execute(() => window.getSelection().toString())).includes(
        "あ、",
      ),
    );
    await browser.saveScreenshot(join(run, "pdf-spacing-selected.png"));
    await browser.$('[aria-label="4ペインに切り替える"]').click();
    await browser.pause(300);
    await check("four panes");
    await browser.execute(() => document.querySelector(".pdf-scroll").focus());
    await browser.keys(["Control", "]"]);
    await browser.waitUntil(() =>
      browser.execute(
        () =>
          document.querySelector(".textLayer")?.dataset.mainRotation === "90",
      ),
    );
    await check("90 degrees", true);
    app.check(
      "Japanese punctuation and spaces align with known PDF character advances after zoom and pane resizing",
    );
  },
);
