import type { Collection } from "./generated/Collection";

export function collectionPath(
  item: Collection,
  collections: readonly Collection[],
): string {
  const byId = new Map(collections.map((c) => [c.id, c]));
  const names = [item.name];
  const seen = new Set([item.id]);
  let parent = item.parent_id;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    const entry = byId.get(parent);
    if (!entry) break;
    names.unshift(entry.name);
    parent = entry.parent_id;
  }
  return names.join(" / ");
}

export function collectionParents(
  collections: readonly Collection[],
  itemId: string,
): Collection[] {
  const excluded = new Set([itemId]);
  let previous = -1;
  while (previous !== excluded.size) {
    previous = excluded.size;
    for (const c of collections)
      if (c.parent_id && excluded.has(c.parent_id)) excluded.add(c.id);
  }
  return collections.filter((c) => !c.filter && !excluded.has(c.id));
}
