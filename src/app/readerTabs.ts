import type { Asset } from "../generated/Asset";
import type { SearchRequest } from "../generated/SearchRequest";
import type { ExplorerPaneId } from "../explorer/explorerStore";

export type ReaderOrigin = { paneId: ExplorerPaneId; request: SearchRequest; order?: string[] };

export type ReaderTab = {
  key: string;
  fileId: string;
  name: string;
  path: string;
  kind?: Asset["kind"];
  identity?: string | null;
  origin?: ReaderOrigin;
  asset?: Asset;
  ownerAssetId?: string;
  error?: string;
};

export type ReaderTabState = {
  tabs: ReaderTab[];
  active: string | null;
  collapsed?: boolean;
};

export const emptyReaderTabs: ReaderTabState = { tabs: [], active: null };
export const confirmReaderTabCount = 6;

export function readerTabKey(fileId: string) {
  return "reader-" + fileId;
}

export function readerFileKey(tab: Pick<ReaderTab, "fileId" | "identity">) {
  return JSON.stringify([tab.fileId, tab.identity ?? null]);
}

export function uniqueNewReaderTabs(state: ReaderTabState, tabs: ReaderTab[]) {
  const known = new Set(state.tabs.map(readerFileKey));
  return tabs.filter((tab) => {
    const key = readerFileKey(tab);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
}

export async function matchingReaderTab(
  candidates: readonly ReaderTab[],
  incoming: Pick<ReaderTab, "fileId" | "identity">,
  matchIdentity: (id: string, oldIdentity: string, currentIdentity: string) => Promise<boolean>,
) {
  const sameId = candidates.filter((tab) => tab.fileId === incoming.fileId);
  const exact = sameId.find((tab) => readerFileKey(tab) === readerFileKey(incoming));
  if (exact || !incoming.identity) return exact;
  for (const tab of sameId) {
    if (tab.identity && await matchIdentity(tab.fileId, tab.identity, incoming.identity)) return tab;
  }
}

export function addedReaderTabs(state: ReaderTabState, incoming: ReaderTab[], followOrigin = false) {
  const tabs = [...state.tabs];
  const known = new Map(tabs.map((tab) => [readerFileKey(tab), tab]));
  let active = state.active;
  for (const tab of incoming) {
    const identity = readerFileKey(tab);
    const existing = known.get(identity);
    if (existing) {
      active = existing.key;
      if (existing.error || (followOrigin && tab.origin && existing.origin !== tab.origin)) {
        const recovered = {
          ...existing,
          error: undefined,
          origin: followOrigin ? tab.origin ?? existing.origin : existing.origin,
        };
        tabs[tabs.indexOf(existing)] = recovered;
        known.set(identity, recovered);
      }
      continue;
    }
    tabs.push(tab);
    known.set(identity, tab);
    active = tab.key;
  }
  return { ...state, tabs, active };
}

export function withoutReaderTabs(state: ReaderTabState, keys: ReadonlySet<string>) {
  const tabs = state.tabs.filter((tab) => !keys.has(tab.key));
  if (!state.active || !keys.has(state.active)) return { ...state, tabs };
  const index = state.tabs.findIndex((tab) => tab.key === state.active);
  const next = state.tabs.slice(index + 1).find((tab) => !keys.has(tab.key));
  return { ...state, tabs, active: (next ?? tabs.at(-1))?.key ?? null };
}

export function movedReaderTab(state: ReaderTabState, key: string, target: string) {
  const from = state.tabs.findIndex((tab) => tab.key === key);
  const to = state.tabs.findIndex((tab) => tab.key === target);
  if (from === to || from < 0 || to < 0) return state;
  const tabs = [...state.tabs];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(to, 0, tab);
  return { ...state, tabs };
}

export function nextReaderTab(state: ReaderTabState, delta: 1 | -1) {
  if (!state.tabs.length) return null;
  const selected = state.tabs.findIndex((tab) => tab.key === state.active);
  const from = selected < 0 ? (delta === 1 ? -1 : 0) : selected;
  return state.tabs[(from + delta + state.tabs.length) % state.tabs.length].key;
}

export function readReaderTabs(saved: ReaderTabState | null): ReaderTabState {
  if (!saved || !Array.isArray(saved.tabs)) return emptyReaderTabs;
  const tabs = saved.tabs
    .filter((tab) => tab && typeof tab.fileId === "string" &&
      typeof tab.name === "string" && typeof tab.path === "string")
    .map(({ fileId, key, name, path, kind, identity, origin }) => ({
      fileId,
      key: typeof key === "string" ? key : readerTabKey(fileId),
      name,
      path,
      kind,
      identity,
      origin: origin && (origin.paneId === "primary" || origin.paneId === "secondary")
        && origin.request && typeof origin.request === "object" ? origin : undefined,
    }));
  const restored = addedReaderTabs(emptyReaderTabs, tabs);
  return {
    tabs: restored.tabs,
    active: restored.tabs.find((tab) => tab.key === saved.active)?.key ??
      restored.tabs[0]?.key ?? null,
    collapsed: saved.collapsed === true,
  };
}

export function storedReaderTabs(state: ReaderTabState) {
  return {
    active: state.active,
    collapsed: state.collapsed === true,
    tabs: state.tabs.map(({ key, fileId, name, path, kind, identity, origin }) => ({
      key, fileId, name, path, kind, identity,
      origin: origin && { paneId: origin.paneId, request: origin.request },
    })),
  };
}

export function readerMenuOpen(root: Pick<Document, "querySelector">) {
  return !!root.querySelector(
    '[data-context-menu-root], .image-context-menu, [role="menu"]:not([hidden]), .library-menu[open], .view-menu[open], .membership-picker[open]',
  );
}

export function readerTabShortcut(event: Pick<
  KeyboardEvent,
  "key" | "keyCode" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey" |
  "isComposing" | "repeat" | "defaultPrevented"
>) {
  if (!event.ctrlKey || event.altKey || event.metaKey || event.isComposing ||
    event.keyCode === 229 || event.defaultPrevented || event.repeat) return null;
  if (event.key === "Tab") return event.shiftKey ? -1 : 1;
  if (!event.shiftKey && event.key.toLowerCase() === "w") return "close";
  return null;
}
