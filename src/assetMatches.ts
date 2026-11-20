import type { Asset } from "./generated/Asset";
export const normalizeSearch = (text: string) =>
  text.normalize("NFKC").toLowerCase();

export function matchingFields(
  asset: Pick<Asset, "name" | "tags" | "note">,
  query: string,
) {
  if (!query) return [];
  const search = normalizeSearch(query);
  return (
    [
      ["名前", asset.name],
      ["タグ", asset.tags],
      ["メモ", asset.note],
    ] as const
  )
    .filter(([, value]) => normalizeSearch(value).includes(search))
    .map(([label]) => label);
}

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

/** Maps the normalized hit back to complete graphemes of the original text. */
export function matchExcerpt(value: string, query: string) {
  if (!query) return null;
  const normalized = normalizeSearch(value);
  const search = normalizeSearch(query);
  const hit = normalized.indexOf(search);
  if (hit < 0) return null;
  let offset = 0;
  let start = 0;
  for (const { segment, index } of segmenter.segment(value)) {
    if (offset <= hit) start = index;
    offset += normalizeSearch(segment).length;
    if (offset >= hit + search.length) {
      const end = index + segment.length;
      return [
        value.slice(Math.max(0, start - 30), start),
        value.slice(start, end),
        value.slice(end, end + 30),
      ];
    }
  }
  return null;
}
