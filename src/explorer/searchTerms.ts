import type { Filter } from "../generated/Filter";

export function normalizeSearch(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

/** Whitespace separates words. A pair of double quotes keeps a phrase together. */
export function searchTerms(query: string): string[] {
  return Array.from(
    new Set(
      Array.from(
        normalizeSearch(query).matchAll(/"([^"]*)"|([^\s"]+)/gu),
        ([, phrase, word]) => (phrase ?? word).trim(),
      ).filter(Boolean),
    ),
  );
}

export function searchTextFilter(terms: string[]): Filter {
  const rules: Filter[] = terms.map((value) => ({ kind: "text", value }));
  if (rules.length === 1) return rules[0];
  // The catalog accepts up to 100 rules per group. Group large pasted queries
  // without dropping terms or changing the AND semantics.
  if (rules.length > 100) {
    const groups: Filter[] = [];
    for (let index = 0; index < terms.length; index += 100) {
      groups.push(searchTextFilter(terms.slice(index, index + 100)));
    }
    return { kind: "all", rules: groups };
  }
  return { kind: "all", rules };
}
