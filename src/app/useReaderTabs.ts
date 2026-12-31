import { createRef, useCallback, useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { isUnregistered } from "../externalAsset";
import type { Asset } from "../generated/Asset";
import { registerReaderSettingsSave, useSettings } from "../settings/settingsStore";
import {
  countNewDroppedReaderFiles, loadTabs, openDroppedReaderFile, readerFileIdentity, readerIdentityMatches, releaseReaderFile, rememberReaderFile,
  restoreReaderFile, retainReaderFile, saveTabs,
} from "../tabApi";
import { prepareReaderClose, type ReaderHandle } from "../viewer/ReaderHandle";
import { isExitSavePending, registerExitReader } from "./exitSave";
import { notifyError } from "./useNotifications";
import {
  addedReaderTabs, confirmReaderTabCount, emptyReaderTabs, movedReaderTab,
  matchingReaderTab, nextReaderTab, readReaderTabs, readerFileKey, storedReaderTabs, uniqueNewReaderTabs, withoutReaderTabs,
  type ReaderOrigin, type ReaderTab, type ReaderTabState,
} from "./readerTabs";
import { hasReaderTabs, saveReaderLayout } from "./readerSettingsTransition";

export type ReaderOpen = {
  asset: Pick<Asset, "id" | "name" | "kind" | "path">;
  origin?: ReaderOrigin;
  identity?: string | null;
};
type LegacyReader = {
  file: ReaderOpen | null;
  handle: RefObject<ReaderHandle | null>;
  busy: RefObject<boolean>;
  clear: () => void;
};

const ownerPrefix = "main-tab-" + crypto.randomUUID() + "-";
const ownerOf = (key: string) => ownerPrefix + key;
const dropRef = (tab: ReaderTab) =>
  releaseReaderFile(tab.ownerAssetId ?? tab.fileId, ownerOf(tab.key)).catch(() => {});

export function useReaderTabs(
  enabled: boolean,
  legacy: LegacyReader,
  resolveOrigin: (origin: ReaderOrigin) => Promise<ReaderOrigin>,
  captureReaderFocus: () => void,
) {
  const [state, setState] = useState(emptyReaderTabs);
  const [busy, setBusy] = useState(false);
  const [retained, setRetained] = useState(false);
  const tabs = useRef(state);
  const pending = useRef(false);
  const readerRefs = useRef(new Map<string, RefObject<ReaderHandle | null>>());
  const loaded = useRef<Promise<void> | null>(null);
  const writes = useRef<Promise<void>>(Promise.resolve());
  const [loadError, setLoadError] = useState("");
  const loadingAssets = useRef(new Set<string>());

  const persist = useCallback((next = tabs.current) => {
    const snapshot = storedReaderTabs(next);
    writes.current = writes.current.catch(() => {}).then(() => saveTabs("reader", snapshot));
    return writes.current;
  }, []);

  const commit = useCallback((next: ReaderTabState, store = true) => {
    tabs.current = next;
    setState(next);
    if (store) void persist().catch((error) => notifyError(String(error)));
  }, [persist]);

  const initialize = useCallback(() => {
    if (!loaded.current) {
      setLoadError("");
      loaded.current = loadTabs<ReaderTabState>("reader")
        .then((saved) => commit(readReaderTabs(saved), false))
        .catch((error) => {
          loaded.current = null;
          setLoadError(String(error));
          throw error;
        });
    }
    return loaded.current;
  }, [commit]);
  useEffect(() => {
    if (enabled && !pending.current) void initialize().catch(() => {});
  }, [enabled, busy, initialize]);

  const active = state.tabs.find((tab) => tab.key === state.active);
  const expanded = !state.collapsed;
  const snapshotOrigin = useEffectEvent(resolveOrigin);
  useEffect(() => {
    if ((!enabled && !retained) || pending.current || !expanded || !active || active.error ||
      active.asset || loadingAssets.current.has(active.key)) return;
    const { key, fileId } = active;
    loadingAssets.current.add(key);
    void (async () => {
      const origin = active.origin ? await snapshotOrigin(active.origin).catch((error) => {
        notifyError(String(error));
        return { ...active.origin!, order: [] };
      }) : undefined;
      const asset = await restoreReaderFile(fileId, ownerOf(key), active.identity);
      const identity = active.identity ?? (isUnregistered(asset.id) ? null : await readerFileIdentity(asset.id));
      if (tabs.current.active !== key || tabs.current.collapsed) {
        if (!tabs.current.tabs.some((tab) => tab.key === key && tab.ownerAssetId === asset.id))
          void releaseReaderFile(asset.id, ownerOf(key)).catch(() => {});
        return;
      }
      if (active.ownerAssetId && active.ownerAssetId !== asset.id)
        void dropRef(active);
      commit({
        ...tabs.current,
        tabs: tabs.current.tabs.map((tab) => tab.key === key
          ? { ...tab, asset, identity, origin, ownerAssetId: asset.id, name: asset.name, path: asset.path, kind: asset.kind }
          : tab),
      }, false);
    })()
      .catch((error) => {
        commit({
          ...tabs.current,
          tabs: tabs.current.tabs.map((tab) => tab.key === key
            ? { ...tab, error: String(error) }
            : tab),
        }, false);
      })
      .finally(() => {
        loadingAssets.current.delete(key);
        if (tabs.current.active === key && !tabs.current.collapsed && !pending.current &&
          tabs.current.tabs.some((tab) => tab.key === key && !tab.asset && !tab.error))
          commit({ ...tabs.current, tabs: tabs.current.tabs.map((tab) => tab.key === key ? { ...tab } : tab) }, false);
      });
  }, [active, busy, commit, enabled, expanded, retained]);

  function handle(key: string) {
    let ref = readerRefs.current.get(key);
    if (!ref) {
      ref = createRef<ReaderHandle>();
      readerRefs.current.set(key, ref);
    }
    return ref;
  }

  function remove(keys: ReadonlySet<string>, store = true) {
    const removed = tabs.current.tabs.filter((tab) => keys.has(tab.key));
    if (!removed.length) return;
    commit(withoutReaderTabs(tabs.current, keys), store);
    for (const tab of removed) {
      readerRefs.current.delete(tab.key);
      void dropRef(tab);
    }
  }

  async function run<T>(task: () => Promise<T>) {
    if (pending.current || isExitSavePending()) return;
    captureReaderFocus();
    pending.current = true;
    setBusy(true);
    try {
      return await task();
    } catch (error) {
      notifyError(String(error));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function flush(keys: Iterable<string>) {
    return prepareReaderClose([...keys].map((key) => readerRefs.current.get(key)?.current ?? null));
  }

  const legacyReader = useEffectEvent(() => legacy);
  useEffect(() => registerReaderSettingsSave(async (next, save) => {
    const previous = useSettings.getState().saved;
    if (hasReaderTabs(previous) === hasReaderTabs(next)) return save(next);
    const old = legacyReader();
    if (pending.current || old.busy.current || isExitSavePending())
      throw Error("ファイルビューアーの操作が終わってから設定を変更してください。");
    captureReaderFocus();
    pending.current = true;
    setBusy(true);
    const rollback = (current: ReaderTabState) => persist(current).catch((error) => notifyError(String(error)));
    try {
      if (hasReaderTabs(previous)) await initialize();
      const showing = tabs.current.collapsed ? null : tabs.current.active;
      const other = new Set(tabs.current.tabs.filter((tab) => tab.key !== showing).map((tab) => tab.key));
      return await saveReaderLayout(previous, next, save, {
        handles: () => [old.handle.current],
        stage: async () => {
          const current = loaded.current
            ? (await loaded.current, tabs.current)
            : readReaderTabs(await loadTabs<ReaderTabState>("reader"));
          const file = old.file;
          if (!file) return {
            commit: () => {
              loaded.current = Promise.resolve();
              commit(current, false);
            },
            rollback: async () => {},
          };
          const { id, path, name, kind } = file.asset;
          const identity = await readerFileIdentity(id);
          const added = addedReaderTabs(current, [{
            key: crypto.randomUUID(), fileId: id, name, path, kind, identity, origin: file.origin,
          }]);
          const nextTabs = { ...added, collapsed: false };
          await persist(nextTabs);
          return {
            commit: () => {
              loaded.current = Promise.resolve();
              commit(nextTabs, false);
              old.clear();
            },
            rollback: () => rollback(current),
          };
        },
      }, {
        handles: () => [...other].map((key) => readerRefs.current.get(key)?.current ?? null),
        stage: async () => {
          setRetained(!!showing);
          return {
            commit: () => remove(other),
            rollback: async () => { setRetained(false); },
          };
        },
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }), [captureReaderFocus, commit, initialize, persist]);

  useEffect(() => registerExitReader({
    current: {
      flush: async () => {
        if (pending.current) return false;
        if (loaded.current) {
          await loaded.current;
          await persist();
        }
        return true;
      },
    },
  }), [persist]);

  async function add(
    input: () => Promise<ReaderOpen[]>,
    { replace = false, followOrigin = false, confirm = async () => true, paths, countNew }: {
      replace?: boolean;
      followOrigin?: boolean;
      confirm?: (count: number) => Promise<boolean>;
      paths?: string[];
      countNew?: (existingIds: string[]) => Promise<number>;
    } = {},
  ) {
    return run(async () => {
      if (!hasReaderTabs(useSettings.getState().saved) && !(replace && retained)) return false;
      await initialize();
      const existingIds = tabs.current.tabs.map(readerFileKey);
      const count = paths ? await countNewDroppedReaderFiles(paths, existingIds)
        : countNew ? await countNew(existingIds) : 0;
      if (count >= confirmReaderTabCount && !(await confirm(count))) return false;
      const created: ReaderTab[] = [];
      const incoming: ReaderTab[] = [];
      const byFile = new Map<string, ReaderTab[]>();
      for (const tab of tabs.current.tabs) {
        const entries = byFile.get(tab.fileId);
        if (entries) entries.push(tab);
        else byFile.set(tab.fileId, [tab]);
      }
      const match = (fileId: string, identity: string | null | undefined) =>
        matchingReaderTab(byFile.get(fileId) ?? [], { fileId, identity }, readerIdentityMatches);
      const append = ({ asset, origin, identity }: ReaderOpen, key: string, fileId = asset.id) => {
        const tab: ReaderTab = {
          key, fileId, origin, identity, name: asset.name, path: asset.path, kind: asset.kind,
          ownerAssetId: isUnregistered(asset.id) ? asset.id : undefined,
        };
        created.push(tab);
        incoming.push(tab);
      };
      let accepted = new Set<ReaderTab>();
      try {
        if (paths) {
          for (const path of new Set(paths)) {
            const key = crypto.randomUUID();
            try {
              const asset = await openDroppedReaderFile(path, ownerOf(key));
              const identity = isUnregistered(asset.id) ? null : await readerFileIdentity(asset.id);
              append({ asset, identity }, key);
              const existing = await match(asset.id, identity);
              if (existing) incoming[incoming.length - 1] = existing;
            } catch (error) {
              notifyError(String(error));
            }
          }
        } else {
          for (const file of await input()) {
            const id = file.asset.id;
            const external = isUnregistered(id);
            const fileId = external ? await rememberReaderFile(id) : id;
            const identity = external ? null : file.identity === undefined
              ? await readerFileIdentity(id)
              : file.identity;
            const existing = await match(fileId, identity);
            if (existing) {
              incoming.push(followOrigin ? { ...existing, origin: file.origin } : existing);
              continue;
            }
            const key = crypto.randomUUID();
            if (external) await retainReaderFile(fileId, ownerOf(key));
            append({ ...file, asset: { ...file.asset, id: fileId }, identity }, key, fileId);
          }
        }
        if (!incoming.length) return false;
        const fresh = uniqueNewReaderTabs(tabs.current, incoming);
        if (fresh.length >= confirmReaderTabCount && fresh.length > count &&
          !(await confirm(fresh.length))) return false;
        const close = replace && fresh.length === 1 && tabs.current.active
          ? new Set([tabs.current.active])
          : new Set<string>();
        if (close.size && !(await flush(close))) return false;
        if (close.size) {
          const removed = tabs.current.tabs.find((tab) => close.has(tab.key));
          const position = tabs.current.tabs.findIndex((tab) => close.has(tab.key));
          const next = [...tabs.current.tabs];
          next[position] = fresh[0];
          commit({ tabs: next, active: fresh[0].key });
          if (removed) {
            readerRefs.current.delete(removed.key);
            void dropRef(removed);
          }
        } else commit({ ...addedReaderTabs(tabs.current, incoming, followOrigin), collapsed: false });
        accepted = new Set(fresh);
        return true;
      } finally {
        for (const tab of created) if (!accepted.has(tab)) void dropRef(tab);
      }
    });
  }

  function activate(key: string) {
    if (pending.current || isExitSavePending() ||
      !tabs.current.tabs.some((tab) => tab.key === key)) return;
    if (key !== tabs.current.active || tabs.current.collapsed)
      commit({ ...tabs.current, active: key, collapsed: false });
  }

  function close(keys: string[], beforeRemove?: () => Promise<unknown>) {
    return run(async () => {
      const present = new Set(keys.filter((key) => tabs.current.tabs.some((tab) => tab.key === key)));
      if (!present.size || !(await flush(present))) return;
      if (beforeRemove) await beforeRemove();
      remove(present);
      if (!tabs.current.active) setRetained(false);
      return true;
    });
  }

  function updateAsset(asset: Asset) {
    if (!tabs.current.tabs.some((tab) => tab.fileId === asset.id || tab.asset?.id === asset.id)) return;
    const refresh = isUnregistered(asset.id) ? Promise.resolve(null) : readerFileIdentity(asset.id);
    void refresh.then(async (identity) => {
      const matched = new Set<string>();
      for (const tab of tabs.current.tabs) {
        if ((tab.fileId === asset.id || tab.asset?.id === asset.id) &&
          (!tab.identity || tab.identity === identity ||
            (identity && await readerIdentityMatches(asset.id, tab.identity, identity))))
          matched.add(tab.key);
      }
      if (!matched.size) return;
      commit({
        ...tabs.current,
        tabs: tabs.current.tabs.map((tab) => {
          if (!matched.has(tab.key)) return tab;
          return { ...tab, identity: tab.identity ?? identity, name: asset.name, path: asset.path, asset: tab.asset ? asset : undefined };
        }),
      });
    }).catch((error) => notifyError(String(error)));
  }

  return {
    state, active, busy, retained, expanded, loadError, add, activate, close,
    handle, updateAsset,
    retryLoad: () => void initialize().catch(() => {}),
    collapse: () => {
      if (!pending.current && !isExitSavePending() && tabs.current.active && !tabs.current.collapsed)
        commit({ ...tabs.current, collapsed: true });
    },
    cycle: (direction: 1 | -1) => {
      const key = nextReaderTab(tabs.current, direction);
      if (key) activate(key);
    },
    reorder: (key: string, target: string) => {
      if (pending.current || isExitSavePending()) return;
      const next = movedReaderTab(tabs.current, key, target);
      if (next !== tabs.current) commit(next);
    },
  };
}
