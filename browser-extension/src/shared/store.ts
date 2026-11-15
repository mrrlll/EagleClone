import {
  defaultSettings,
  type CollectorFolder,
  type Settings,
  type Target,
} from "./types";

export async function loadSettings(): Promise<Settings> {
  const data = await chrome.storage.local.get("settings");
  const saved = (data.settings ?? {}) as Partial<Settings>;
  return {
    ...defaultSettings,
    ...saved,
    target: cleanTarget(saved.target ?? defaultSettings.target),
    recent: Array.isArray(saved.recent) ? saved.recent.slice(0, 8) : [],
  };
}

export async function saveSettings(patch: Partial<Settings>) {
  const settings = { ...(await loadSettings()), ...patch };
  await chrome.storage.local.set({ settings });
  return settings;
}

export function cleanTarget(target: Partial<Target> | undefined): Target {
  const list = (value: unknown) =>
    Array.isArray(value)
      ? [...new Set(value.filter((v): v is string => typeof v === "string"))]
      : [];
  return {
    folders: list(target?.folders).slice(0, 20),
    tags: [
      ...new Set(
        list(target?.tags)
          .map((t) => t.trim())
          .filter((t) => t && !t.includes(",")),
      ),
    ].slice(0, 64),
  };
}

/** Newest first, without repeats, at most 8. */
export function remember(recent: string[], used: string[]) {
  return [...new Set([...used, ...recent])].slice(0, 8);
}

/** "親 / 子" for a folder. */
export function folderPath(id: string, folders: CollectorFolder[]) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const names: string[] = [];
  let current = byId.get(id);
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    names.unshift(current.name);
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return names.join(" / ");
}

/** Folders in tree order with their depth. */
export function folderTree(folders: CollectorFolder[]) {
  const children = new Map<string | null, CollectorFolder[]>();
  const ids = new Set(folders.map((f) => f.id));
  for (const folder of folders) {
    const parent =
      folder.parent_id && ids.has(folder.parent_id) ? folder.parent_id : null;
    children.set(parent, [...(children.get(parent) ?? []), folder]);
  }
  const out: { folder: CollectorFolder; depth: number }[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const folder of children.get(parent) ?? []) {
      out.push({ folder, depth });
      if (depth < 32) visit(folder.id, depth + 1);
    }
  };
  visit(null, 0);
  return out;
}

/** What a target says in one line. */
export function describe(target: Target, folders: CollectorFolder[]) {
  const place = target.folders.length
    ? target.folders
        .map((id) => folderPath(id, folders) || "（不明なフォルダ）")
        .join("、")
    : "インポート";
  return target.tags.length
    ? `${place}・${target.tags.map((t) => "#" + t).join(" ")}`
    : place;
}
