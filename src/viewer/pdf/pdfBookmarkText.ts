import type { PdfTextAnchor } from "../../generated/PdfTextAnchor";

const contextLength = 48;

function indexTextLayer(layer: HTMLElement) {
  const nodes = document.createTreeWalker(
    layer,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode: (node) =>
        node.nodeType === Node.TEXT_NODE || node.nodeName === "BR"
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP,
    },
  );
  const parts: { node: Text; start: number; end: number }[] = [];
  let raw = "";
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (node instanceof Text) {
      const start = raw.length;
      raw += node.data;
      parts.push({ node, start, end: raw.length });
    } else {
      raw += "\n";
    }
  }
  // Keep a mapping to the original DOM offsets while collapsing line breaks
  // and spaces. The PDF.js text layer can split a run for search highlighting.
  const offsets: number[] = [];
  const characters: string[] = [];
  for (const match of raw.matchAll(/\s+|\S/g)) {
    characters.push(match[0].trim() ? match[0] : " ");
    offsets.push(match.index);
  }
  offsets.push(raw.length);
  return { parts, text: characters.join(""), offsets };
}

export function capturePdfText(
  scroll: HTMLElement,
  selection: Selection,
): PdfTextAnchor[] {
  if (!selection.rangeCount || selection.isCollapsed) return [];
  const range = selection.getRangeAt(0);
  const anchors: PdfTextAnchor[] = [];
  for (const layer of scroll.querySelectorAll<HTMLElement>(".textLayer")) {
    if (!range.intersectsNode(layer)) continue;
    const page = Number(
      layer.closest<HTMLElement>(".page")?.dataset.pageNumber,
    );
    if (!page) continue;
    const anchor = capturePageText(layer, range, page);
    if (anchor) anchors.push(anchor);
  }
  return anchors.sort((a, b) => a.page - b.page);
}

function capturePageText(
  layer: HTMLElement,
  range: Range,
  page: number,
): PdfTextAnchor | undefined {
  const { parts, text, offsets } = indexTextLayer(layer);
  let from: number | undefined;
  let to: number | undefined;
  for (const part of parts) {
    if (!range.intersectsNode(part.node)) continue;
    const first = part.node === range.startContainer ? range.startOffset : 0;
    const last =
      part.node === range.endContainer ? range.endOffset : part.node.length;
    if (first >= last) continue;
    from ??= part.start + first;
    to = part.start + last;
  }
  const start = from;
  const end = to;
  if (start === undefined || end === undefined) return;
  let first = offsets.findIndex((offset) => offset >= start);
  let last = offsets.findIndex((offset) => offset >= end);
  while (first < last && text[first] === " ") first++;
  while (last > first && text[last - 1] === " ") last--;
  if (first === last) return;
  return {
    page,
    text: text.slice(first, last),
    // Offsets refer to DOM UTF-16 positions. Avoid cutting a surrogate pair
    // at either context boundary before sending the strings through IPC.
    prefix: text
      .slice(Math.max(0, first - contextLength), first)
      .replace(/^[\uDC00-\uDFFF]/, ""),
    suffix: text
      .slice(last, last + contextLength)
      .replace(/[\uD800-\uDBFF]$/, ""),
  };
}

export function findPdfText(layer: HTMLElement, anchor: PdfTextAnchor) {
  if (!anchor.text) return;
  const { parts, text, offsets } = indexTextLayer(layer);
  let best = -1;
  let bestScore = -1;
  let tied = false;
  for (
    let index = text.indexOf(anchor.text);
    index >= 0;
    index = text.indexOf(anchor.text, index + 1)
  ) {
    const end = index + anchor.text.length;
    let before = 0;
    let after = 0;
    while (
      before < anchor.prefix.length &&
      text[index - 1 - before] ===
        anchor.prefix[anchor.prefix.length - 1 - before]
    )
      before++;
    while (
      after < anchor.suffix.length &&
      text[end + after] === anchor.suffix[after]
    )
      after++;
    const score = before + after;
    if (score > bestScore) {
      best = index;
      bestScore = score;
      tied = false;
    } else if (score === bestScore) {
      tied = true;
    }
  }
  if (best < 0 || tied) return;
  const start = offsets[best];
  const end = offsets[best + anchor.text.length];
  const first = parts.find((part) => part.start <= start && start < part.end);
  const last = parts.find((part) => part.start < end && end <= part.end);
  if (!first || !last) return;
  const range = document.createRange();
  range.setStart(first.node, start - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

export function pdfBookmarkExcerpt(anchors: PdfTextAnchor[], limit: number) {
  const text = anchors.map(({ text }) => text).join(" ");
  const letters = Array.from(text.slice(0, limit * 2 + 1));
  return letters.length > limit ? letters.slice(0, limit).join("") + "…" : text;
}
