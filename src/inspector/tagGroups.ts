export function tagGroups(
  counts: Record<string, number | undefined>,
  total: number,
) {
  const common: string[] = [];
  const partial: [string, number][] = [];
  for (const [tag, count] of Object.entries(counts)) {
    if (!count) continue;
    if (count === total) common.push(tag);
    else partial.push([tag, count]);
  }
  common.sort((a, b) => a.localeCompare(b, "ja"));
  partial.sort(([a, ac], [b, bc]) => bc - ac || a.localeCompare(b, "ja"));
  return { common, partial };
}
