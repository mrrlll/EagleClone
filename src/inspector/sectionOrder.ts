export const sections = [
  ["tags", "タグ"],
  ["folders", "所属フォルダ"],
  ["note", "メモ"],
  ["palette", "代表色"],
  ["info", "インフォメーション"],
  ["format", "形式別の詳細"],
  ["sources", "収集元の履歴"],
  ["links", "参照画像"],
  ["annotations", "注釈"],
  ["duplicates", "同じ内容のファイル"],
] as const;

export type Section = readonly [id: string, label: string];
export type InspectorField = "tags" | "note" | "name";

export function visibleOrder(entries: readonly Section[], order: string[]) {
  const remaining = new Map(entries);
  const result: Section[] = [];
  for (const id of order) {
    const label = remaining.get(id);
    if (label) {
      result.push([id, label]);
      remaining.delete(id);
    }
  }
  return [...result, ...remaining];
}

export function moveSection(order: string[], from: string, to: string) {
  const before = order.indexOf(from);
  const after = order.indexOf(to);
  if (before < 0 || after < 0 || before === after) return order;
  const next = order.slice();
  next.splice(before, 1);
  next.splice(after, 0, from);
  return next;
}
