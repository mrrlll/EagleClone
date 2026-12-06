import type { MenuItem } from "./ContextMenu";

export function normalizeMenuText(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u3041-\u3096\u309d-\u309e]/g, (kana) =>
      String.fromCharCode(kana.charCodeAt(0) + 0x60),
    )
    .trim();
}

export function matchesMenuText(query: string, ...labels: string[]) {
  const text = normalizeMenuText(labels.join(" "));
  return normalizeMenuText(query)
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function matchesMenuItem(item: MenuItem, query: string): boolean {
  return (
    matchesMenuText(query, item.label) ||
    !!item.items?.some((child) => matchesMenuItem(child, query))
  );
}

export function flattenMenuActions(
  items: MenuItem[],
  parents: string[] = [],
): MenuItem[] {
  return items.flatMap((item) => {
    if (item.disabled) return [];
    const path = [...parents, item.paletteLabel ?? item.label];
    if (item.items) return flattenMenuActions(item.items, path);
    return item.run ? [{ ...item, label: path.join(" › ") }] : [];
  });
}

export function runMenuAction(
  item: MenuItem,
  onError: (error: string) => void,
) {
  try {
    void Promise.resolve(item.run?.()).catch((error) => onError(String(error)));
  } catch (error) {
    onError(String(error));
  }
}
