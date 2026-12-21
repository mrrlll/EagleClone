import { expect, it } from "vitest";
import { htmlHeader, pageSeparator, untilAborted } from "./pdfHtml";
import selectionScript from "./pdfHtmlSelection.js?raw";
import { mappedPdfParagraphs, type SelectedPage } from "./pdfParagraphs";

function layout(lines: string[], tagged = false) {
  const source: SelectedPage = {
    items: lines.map((str, i) => ({
      str,
      transform: [10, 0, 0, 10, 50, 700 - i * 14],
      width: 200,
      height: 10,
      fontName: "F",
      vertical: false,
      eol: true,
      content: "p",
    })),
    selected: new Map(lines.map((text, i) => [i, [0, text.length]])),
    paragraphs: tagged ? new Map([["p", 0]]) : undefined,
  };
  return { source, paragraphs: mappedPdfParagraphs(source) };
}

it("keeps the HTML title inert and the export offline", () => {
  const header = htmlHeader("</title><script>test & text</script>");
  expect(header.match(/<script>/g)).toHaveLength(1);
  expect(header).toContain("&lt;/title&gt;&lt;script&gt;test &amp; text");
  expect(header).toContain("default-src 'none'");
});

it("continues a full Japanese paragraph across pages, but respects tags and gaps", () => {
  const a = layout(["あ".repeat(20), "い".repeat(20)]);
  const b = ["う".repeat(20), "え".repeat(20)];
  expect(pageSeparator(a, layout(b))).toBe("");
  expect(pageSeparator(a, layout(b, true))).toBe("\n");
  expect(pageSeparator(a, layout([]))).toBe("\n");
});

it("preserves word spacing and removes only a hyphen at a continuing page boundary", () => {
  const next = layout(["national trade", "in the harbour"]);
  expect(pageSeparator(layout(["A long voyage", "to a port of"]), next)).toBe(
    " ",
  );
  const prev = layout(["The office", "of inter-"]);
  expect(pageSeparator(prev, next)).toBe("");
  const last = prev.paragraphs.at(-1);
  expect(last?.text).toMatch(/inter$/);
  expect(last?.glyphs).toHaveLength(last?.text.length ?? 0);
});

it("allows only the fixed clipboard script", async () => {
  const script = new TextEncoder().encode(
    selectionScript.replaceAll("\r\n", "\n"),
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", script));
  const hash = btoa(String.fromCharCode(...digest));
  expect(htmlHeader("test")).toContain(`script-src 'sha256-${hash}'`);
  expect(selectionScript).not.toMatch(/<\/script/i);
});

it("unblocks a pending PDF stage and ignores its late rejection", async () => {
  const controller = new AbortController();
  let fail!: (reason: Error) => void;
  const pending = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const running = untilAborted(controller.signal, () => pending);
  await Promise.resolve();
  const reason = new Error("Range failed");
  controller.abort(reason);
  await expect(running).rejects.toBe(reason);
  fail(new Error("late PDF.js rejection"));
});
