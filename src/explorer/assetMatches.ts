import type { Asset } from "../generated/Asset";
import { normalizeSearch, searchTerms } from "./searchTerms";

export function matchingFields(
  asset: Pick<Asset, "name" | "tags" | "note">,
  query: string,
) {
  if (!query) return [];
  const terms = searchTerms(query);
  return (
    [
      ["名前", asset.name],
      ["タグ", asset.tags],
      ["メモ", asset.note],
    ] as const
  )
    .filter(([, value]) => {
      const normalized = normalizeSearch(value);
      return terms.some((term) => normalized.includes(term));
    })
    .map(([label]) => label);
}

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

/** Maps the first hit for each term back to complete original graphemes. */
export function matchExcerpt(value: string, query: string) {
  if (!query) return null;
  const normalized = normalizeSearch(value);
  const hits = searchTerms(query).flatMap((term) => {
    const start = normalized.indexOf(term);
    return start < 0 ? [] : [{ start, end: start + term.length }];
  });
  if (!hits.length) return null;

  // Keep the context around matches, even when a long note separates them.
  const fragments: { text: string; match: boolean }[] = [];
  let offset = 0;
  const left = Math.min(...hits.map(({ start }) => start));
  const right = Math.max(...hits.map(({ end }) => end));
  let gap = false;
  for (const { segment } of segmenter.segment(value)) {
    const end = offset + normalizeSearch(segment).length;
    if (offset >= right + 30) break;
    const match = hits.some((hit) => hit.start < end && hit.end > offset);
    const inContext = hits.some(
      (hit) => hit.start - 30 < end && hit.end + 30 > offset,
    );
    if (inContext) {
      if (gap) fragments.push({ text: "…", match: false });
      const last = fragments.at(-1);
      if (last?.match === match) last.text += segment;
      else fragments.push({ text: segment, match });
      gap = false;
    } else if (offset > left) {
      gap = true;
    }
    offset = end;
  }
  return fragments;
}
