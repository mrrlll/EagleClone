/** A tag and the number of files it is on. */
export type Tag = { name: string; count: number };
export type Sort = "az" | "za" | "count-desc" | "count-asc";

/** Heading letter for the index: A–Z, the kana row, or "#" for the rest. */
export function initial(name: string): string {
  const first = name.normalize("NFKC").charAt(0).toUpperCase();
  if (/[A-Z]/.test(first)) return first;
  const kana = first.normalize("NFKD").charAt(0);
  const rows = "あかさたなはまやらわ";
  const hira = kana.replace(/[ァ-ヶ]/, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0x60),
  );
  // Hiragana code points follow the 五十音 order, so the row is the last row
  // head at or before the character. Voiced marks were split off by NFKD.
  if (/[ぁ-ゖ]/.test(hira))
    return [...rows].filter((head) => head <= hira).at(-1) ?? "あ";
  return /[0-9]/.test(first) ? "0-9" : "#";
}

const byName = (a: Tag, b: Tag) => a.name.localeCompare(b.name, "ja");
/** Orders for the tag list. */
export const compare: Record<Sort, (a: Tag, b: Tag) => number> = {
  az: byName,
  za: (a, b) => byName(b, a),
  "count-desc": (a, b) => b.count - a.count || byName(a, b),
  "count-asc": (a, b) => a.count - b.count || byName(a, b),
};
