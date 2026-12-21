/// <reference types="vite/client" />

import ambiguousIpadic from "../../../crates/catalog/pdf-readings/ambiguous-ipadic.txt?raw";
import type { PdfReadingEntry } from "../../generated/PdfReadingEntry";
import type { PdfReadingPosition } from "../../generated/PdfReadingPosition";
import type { PdfReadingToken } from "../../generated/PdfReadingToken";
import {
  graphemes,
  readingRegion,
  han,
  type IndexedReading,
  type ReadingParagraph,
} from "./pdfReadingLayout";

const words = new Intl.Segmenter("ja", { granularity: "word" });
export type ReadingCandidate = { reading: string; source: string };
export type { IndexedReading } from "./pdfReadingLayout";
export type ResolvedReading = {
  start: number;
  end: number;
  reading?: string;
  source?: string;
  original?: string;
  candidates?: ReadingCandidate[];
  entryId?: string;
  needsContext?: boolean;
};

type Span = Pick<ResolvedReading, "start" | "end">;
const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
const ambiguousSurfaces = new Set(ambiguousIpadic.trimEnd().split(/\r?\n/));
const kanaFold = (text: string) =>
  text
    // Only normalize compatibility forms of kana for pronunciation comparison.
    .replace(/[\uFF66-\uFF9F]+/g, (kana) => kana.normalize("NFKC"))
    .normalize("NFC")
    .replace(/[ァ-ヶヽヾ]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x60),
    );
const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;

export async function readingPosition(
  page: number,
  offset: number,
  text: string,
  start: number,
  end: number,
): Promise<PdfReadingPosition> {
  const context = JSON.stringify([
    text.slice(Math.max(0, start - 32), start),
    text.slice(start, end),
    text.slice(end, end + 32),
  ]);
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(context.normalize("NFC")),
  );
  return {
    page,
    start: offset + start,
    context: Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join(""),
  };
}

export function wordSpans(text: string) {
  return Array.from(words.segment(text))
    .filter((word) => word.isWordLike)
    .map(({ index, segment }) => ({
      start: index,
      end: index + segment.length,
    }));
}

function regionalWordSpans(row: ReadingParagraph) {
  const boundaries = [0, ...(row.boundaries ?? []), row.text.length];
  return boundaries
    .slice(0, -1)
    .flatMap((offset, i) =>
      wordSpans(row.text.slice(offset, boundaries[i + 1])).map(
        ({ start, end }) => ({ start: start + offset, end: end + offset }),
      ),
    );
}

export function hoverReadingSpan(
  row: ReadingParagraph,
  at: number,
  spans: readonly Span[],
) {
  const contains = ({ start, end }: Span) => start <= at && at < end;
  const known = spans.find(
    (span) => contains(span) && readingRegion(row, span.start, span.end),
  );
  if (known) return known;
  const region = readingRegion(row, at, at + 1);
  if (!region) return undefined;
  // Segment the part in this column or cell independently. Otherwise a word
  // like 生物 is suggested even when 生 and 物 belong to different cells.
  return wordSpans(row.text.slice(region.start, region.end))
    .map(({ start, end }) => ({
      start: start + region.start,
      end: end + region.start,
    }))
    .find(contains);
}

function candidateResult(
  span: Span,
  candidates: ReadingCandidate[],
): ResolvedReading {
  const { start, end } = span;
  const distinct = new Set(candidates.map(({ reading }) => reading));
  return distinct.size === 1
    ? { start, end, ...candidates[0] }
    : { start, end, candidates };
}

/** NFC may join multiple UTF-16 units. Keep the original glyph boundaries. */
function comparisonText(text: string) {
  const normalized = text.normalize("NFC");
  if (normalized === text)
    return {
      text,
      original: (index: number) => index,
      comparable: (index: number) => index,
    };
  const toOriginal = new Map([[0, 0]]);
  const toComparable = new Map([[0, 0]]);
  let end = 0;
  for (const { index, segment } of graphemes.segment(text)) {
    end += segment.normalize("NFC").length;
    toOriginal.set(end, index + segment.length);
    toComparable.set(index + segment.length, end);
  }
  return {
    text: normalized,
    original: (index: number) => toOriginal.get(index),
    comparable: (index: number) => toComparable.get(index),
  };
}

export async function localReadingSpans(
  text: string,
  page: number,
  offset: number,
  entries: readonly PdfReadingEntry[],
) {
  const comparison = comparisonText(text);
  const local = entries.filter((entry) => entry.position?.page === page);
  const matches = await Promise.all(
    local.map(async (entry) => {
      const start = entry.position!.start - offset;
      const comparableStart = comparison.comparable(start);
      if (
        start < 0 ||
        comparableStart === undefined ||
        !comparison.text.startsWith(entry.surface, comparableStart)
      )
        return null;
      const end = comparison.original(comparableStart + entry.surface.length);
      if (end === undefined || end > text.length) return null;
      const position = await readingPosition(page, offset, text, start, end);
      if (position.context !== entry.position!.context) return null;
      return { start, end, reading: entry.reading, entryId: entry.id };
    }),
  );
  return matches.filter((match) => match !== null);
}

export async function resolveReadings(
  row: ReadingParagraph,
  page: number,
  offset: number,
  entries: readonly PdfReadingEntry[],
  index: readonly IndexedReading[],
  tokens: readonly PdfReadingToken[] = [],
  incompleteIndex = false,
): Promise<ResolvedReading[]> {
  const out: ResolvedReading[] = [];
  const { text } = row;
  const comparison = comparisonText(text);
  const append = (spans: ResolvedReading[]) => {
    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    for (const span of spans) {
      if (!readingRegion(row, span.start, span.end)) continue;
      let lo = 0;
      let hi = out.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (out[mid].end <= span.start) lo = mid + 1;
        else hi = mid;
      }
      if (lo === out.length || out[lo].start >= span.end)
        out.splice(lo, 0, span);
    }
  };
  const substitutions = await localReadingSpans(text, page, offset, entries);
  const originals = row.ruby.map(({ start, end, reading, tagged }) => ({
    start,
    end,
    reading,
    source: tagged ? "原文のルビ" : "原文のルビ候補",
  }));
  const group = (spans: (Span & ReadingCandidate & { entryId?: string })[]) => {
    const groups = new Map<
      string,
      (Span & ReadingCandidate & { entryId?: string })[]
    >();
    for (const span of spans) {
      const key = `${span.start}:${span.end}`;
      const members = groups.get(key) ?? [];
      members.push(span);
      groups.set(key, members);
    }
    return Array.from(groups.values(), (members) => ({
      ...candidateResult(
        members[0],
        members.map(({ reading, source }) => ({ reading, source })),
      ),
      entryId: members.length === 1 ? members[0].entryId : undefined,
    }));
  };
  append(
    group(
      substitutions
        .filter((item) => item !== null)
        .map((item) => ({ ...item, source: "ここだけの修正" })),
    ).map((item) => ({
      ...item,
      original: originals.find((original) => overlaps(original, item))?.reading,
    })),
  );
  append(group(originals));

  const manual = new Map<string, PdfReadingEntry[]>();
  for (const entry of entries) {
    if (entry.position) continue;
    const members = manual.get(entry.surface) ?? [];
    members.push(entry);
    manual.set(entry.surface, members);
  }
  // The higher-priority sources must pick the same ranges before and after the
  // analyzer is ready. Only inferred readings depend on analyzer boundaries.
  const spans = regionalWordSpans(row);
  const starts = new Set(spans.map(({ start }) => start));
  const ends = new Set(spans.map(({ end }) => end));
  function* matchingSpans(surface: string) {
    for (
      let at = comparison.text.indexOf(surface);
      at !== -1;
      at = comparison.text.indexOf(surface, at + 1)
    ) {
      const start = comparison.original(at);
      const end = comparison.original(at + surface.length);
      if (
        start !== undefined &&
        end !== undefined &&
        starts.has(start) &&
        ends.has(end) &&
        !row.boundaries?.some((boundary) => start < boundary && boundary < end)
      )
        yield { start, end };
    }
  }
  const manualMatches: ResolvedReading[] = [];
  for (const [surface, entries] of manual) {
    const preferred = entries.find((entry) => entry.preferred);
    const candidates = (preferred ? [preferred] : entries).map(
      ({ reading }) => ({ reading, source: "このPDFの辞書" }),
    );
    for (const span of matchingSpans(surface))
      manualMatches.push(candidateResult(span, candidates));
  }
  append(manualMatches);

  // Each reading keeps one representative source, preferring this page.
  // Group evidence before walking the text so repeated ruby is cheap to use.
  const indexed = new Map<string, Map<string, IndexedReading>>();
  for (const item of index) {
    const readings =
      indexed.get(item.surface) ?? new Map<string, IndexedReading>();
    const normalized = kanaFold(item.reading);
    const existing = readings.get(normalized);
    if (!existing || (existing.page !== page && item.page === page))
      readings.set(normalized, item);
    indexed.set(item.surface, readings);
  }
  const context = new Map(tokens.map((token) => [token.start, token]));
  const indexedMatches: ResolvedReading[] = [];
  for (const [surface, readings] of indexed) {
    const candidates = Array.from(
      readings.values(),
      ({ reading, page: sourcePage }) => ({
        reading,
        source:
          sourcePage === page
            ? "同じページの別箇所のルビ"
            : `${sourcePage}ページのルビ`,
      }),
    );
    for (const span of matchingSpans(surface)) {
      const token = context.get(span.start);
      const suggested = candidates[0].reading;
      const ordinary =
        token?.end === span.end && !token.ambiguous ? token.reading : null;
      const ambiguous = ambiguousSurfaces.has(surface);
      const conflicting =
        ambiguous && !!ordinary && kanaFold(ordinary) !== kanaFold(suggested);
      if (incompleteIndex || candidates.length > 1 || conflicting) {
        indexedMatches.push({
          ...span,
          candidates:
            conflicting && candidates.length === 1
              ? [...candidates, { reading: ordinary, source: "文脈からの推定" }]
              : candidates,
        });
      } else if (ambiguous && !ordinary) {
        indexedMatches.push({
          ...span,
          candidates,
          needsContext: !tokens.length,
        });
      } else {
        indexedMatches.push(candidateResult(span, candidates));
      }
    }
  }
  append(indexedMatches);
  // An incomplete index can hide an alternate reading for any unannotated word.
  if (incompleteIndex) return out.sort((a, b) => a.start - b.start);
  append(
    tokens
      .filter((token) => {
        const textPart = text.slice(token.start, token.end);
        if (!token.reading || token.ambiguous || !han.test(textPart))
          return false;
        for (let unit = token.start; unit < token.end; unit++)
          if (row.uncertain.has(unit)) return false;
        return true;
      })
      .map(({ start, end, reading }) => ({
        start,
        end,
        reading: reading ?? undefined,
        source: "推定",
      })),
  );
  return out.sort((a, b) => a.start - b.start);
}

/** Find all alignments of the printed kana in the reading. Insert only if
 * one alignment leaves a nonempty reading for every kanji group. */
export function withFurigana(surface: string, reading: string) {
  const whole = `${surface}（${reading}）`;
  const parts = Array.from(
    graphemes.segment(surface),
    ({ segment }) => segment,
  ).reduce<string[]>((groups, part) => {
    const prior = groups.at(-1);
    if (prior && han.test(prior) === han.test(part))
      groups[groups.length - 1] += part;
    else groups.push(part);
    return groups;
  }, []);
  if (
    parts.length < 2 ||
    parts.length > 16 ||
    reading.length > 128 ||
    parts.some((part) => !han.test(part) && !kana.test(part))
  )
    return whole;
  const folded = kanaFold(reading);
  // The alignment slices the original ruby by UTF-16 offset. If folding
  // composed voiced kana, keep the original spelling on the whole word.
  if (folded.length !== reading.length) return whole;
  const slices: string[] = [];
  let budget = 512;
  function align(part: number, at: number, result: string) {
    if (slices.length > 1 || --budget <= 0) return;
    if (part === parts.length) {
      if (at === reading.length) slices.push(result);
      return;
    }
    const value = parts[part];
    if (!han.test(value)) {
      const foldedValue = kanaFold(value);
      if (folded.startsWith(foldedValue, at))
        align(part + 1, at + foldedValue.length, result + value);
      return;
    }
    const minEnd = part === parts.length - 1 ? reading.length : at + 1;
    for (let end = minEnd; end <= reading.length && end > at; end++)
      align(part + 1, end, `${result}${value}（${reading.slice(at, end)}）`);
  }
  align(0, 0, "");
  return slices.length === 1 && budget > 0 ? slices[0] : whole;
}

export function hasInlineReading(text: string, end: number) {
  return /^[（(][\p{Script=Hiragana}\p{Script=Katakana}ー・\s]+[）)]/u.test(
    text.slice(end),
  );
}
