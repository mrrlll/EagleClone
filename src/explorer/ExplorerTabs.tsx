import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useDraggable, useDroppable } from "@dnd-kit/react";
import { copyText } from "../clipboard";
import { invoke } from "../ipc";
import { locationTitle } from "../app/useLibraryLocation";
import { notifyError } from "../app/useNotifications";
import { plainPath } from "../paths";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { Icon } from "../ui/Icon";
import { organizerCollision } from "./Dragging";
import {
  useExplorerStore,
  type ExplorerPaneId,
  type ExplorerTabState,
} from "./explorerStore";
import "./explorerTabs.css";

function Tab({
  paneId,
  tab,
  active,
  canClose,
  onSelect,
  onClose,
  onMenu,
}: {
  paneId: ExplorerPaneId;
  tab: ExplorerTabState;
  active: boolean;
  canClose: boolean;
  onSelect: () => void;
  onClose: () => void;
  onMenu: (event: React.MouseEvent) => void;
}) {
  const title = locationTitle(tab.location);
  const drag = useDraggable({
    id: "explorer-tab-drag:" + tab.tabId,
    type: "explorer-tab",
    data: { kind: "explorer-tab", paneId, tabId: tab.tabId },
  });
  const drop = useDroppable({
    id: "explorer-tab-drop:" + tab.tabId,
    accept: (source) =>
      source.type === "asset" ||
      source.type === "location" ||
      (source.type === "explorer-tab" && source.data.paneId === paneId),
    collisionDetector: organizerCollision,
    collisionPriority: 4,
    data: { explorerTab: { paneId, tabId: tab.tabId } },
  });
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      drop.ref(element);
    },
    [drop.ref],
  );
  return (
    <div
      ref={ref}
      role="presentation"
      className="explorer-tab"
      data-explorer-tab-id={tab.tabId}
      data-selected={active || undefined}
      data-drop-target={drop.isDropTarget || undefined}
      onContextMenu={onMenu}
    >
      <button
        ref={drag.ref}
        type="button"
        id={`explorer-tab-${tab.tabId}`}
        role="tab"
        aria-selected={active}
        aria-controls={"explorer-panel-" + paneId}
        aria-keyshortcuts="Control+Shift+Space"
        data-dragging={drag.isDragging || undefined}
        className="explorer-tab-label"
        tabIndex={active ? 0 : -1}
        title={tab.location.source ?? title}
        onClick={onSelect}
      >
        <Icon
          name={
            tab.location.source
              ? "folder"
              : tab.location.collection
                ? "collection"
                : tab.location.tag
                  ? "tag"
                  : "library"
          }
        />
        <span>{title}</span>
      </button>
      <button
        type="button"
        className="explorer-tab-close"
        aria-label={title + "のタブを閉じる"}
        title="タブを閉じる"
        disabled={!canClose}
        tabIndex={active && canClose ? 0 : -1}
        onClick={onClose}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}

export function ExplorerTabs({
  paneId,
  tabs,
  activeTabId,
  split,
  focusList,
}: {
  paneId: ExplorerPaneId;
  tabs: ExplorerTabState[];
  activeTabId: string;
  split: boolean;
  focusList: (options?: FocusOptions) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number }>();
  const closeMenu = useCallback(() => setMenu(undefined), []);
  const menuTab = tabs.find((tab) => tab.tabId === menu?.tabId);
  const drop = useDroppable({
    id: "explorer-tab-strip:" + paneId,
    accept: (source) =>
      source.type === "asset" ||
      source.type === "location" ||
      (source.type === "explorer-tab" && source.data.paneId === paneId),
    collisionDetector: organizerCollision,
    collisionPriority: 3,
    data: { explorerTab: { paneId } },
  });
  const select = (tabId: string) =>
    useExplorerStore.getState().activateTab(paneId, tabId);
  const close = (tabIds: string[]) => {
    const remaining = useExplorerStore.getState().closeTabs(paneId, tabIds);
    if (remaining)
      requestAnimationFrame(() => {
        const active = document.querySelector<HTMLButtonElement>(
          '[data-explorer-pane="' +
            remaining +
            '"] .explorer-tab-label[aria-selected="true"]',
        );
        if (active) active.focus({ preventScroll: true });
        else if (remaining === paneId) focusList({ preventScroll: true });
      });
  };
  const add = () => {
    useExplorerStore.getState().openTab(paneId);
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
        ?.focus(),
    );
  };
  useLayoutEffect(() => {
    const active = list.current?.querySelector<HTMLElement>(
      '[aria-selected="true"]',
    );
    if (active && list.current && list.current.clientWidth) {
      const strip = list.current.getBoundingClientRect();
      const tab = active.parentElement?.getBoundingClientRect();
      if (tab && tab.left < strip.left)
        list.current.scrollLeft += tab.left - strip.left;
      else if (tab && tab.right > strip.right)
        list.current.scrollLeft += tab.right - strip.right;
    }
  }, [activeTabId]);
  const groups: MenuItem[][] = [];
  if (menuTab) {
    const right = tabs.slice(tabs.indexOf(menuTab) + 1).map((tab) => tab.tabId);
    const others = tabs
      .filter((tab) => tab !== menuTab)
      .map((tab) => tab.tabId);
    groups.push([
      { id: "new", label: "新しいタブ", icon: "plus", run: add },
      {
        id: "duplicate",
        label: "タブを複製",
        icon: "copy",
        run: () => {
          useExplorerStore.getState().duplicateTab(paneId, menuTab.tabId);
          requestAnimationFrame(() =>
            list.current
              ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
              ?.focus(),
          );
        },
      },
    ]);
    const path = menuTab.location.source;
    if (path)
      groups.push([
        {
          id: "open-folder",
          label: "エクスプローラーで開く",
          icon: "folder",
          run: () => invoke("open_folder", { path }),
        },
        {
          id: "copy-path",
          label: "フォルダのパスをコピー",
          icon: "copy",
          run: () => copyText(plainPath(path)),
        },
      ]);
    groups.push([
      {
        id: "close",
        label: "タブを閉じる",
        icon: "close",
        disabled: !split && tabs.length === 1,
        run: () => close([menuTab.tabId]),
      },
      {
        id: "close-others",
        label: "他のタブを閉じる",
        disabled: !others.length,
        run: () => close(others),
      },
      {
        id: "close-right",
        label: "右側のタブを閉じる",
        disabled: !right.length,
        run: () => close(right),
      },
    ]);
  }
  return (
    <div
      className="explorer-tab-strip"
      data-explorer-tab-strip={paneId}
      ref={drop.ref}
      data-drop-target={drop.isDropTarget || undefined}
    >
      <div
        className="explorer-tab-scroll"
        role="tablist"
        aria-label="一覧のタブ"
        ref={list}
        onWheel={(event) => {
          if (!event.ctrlKey && !event.deltaX)
            event.currentTarget.scrollLeft += event.deltaY;
        }}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey ||
            event.metaKey
          )
            return;
          const current = tabs.findIndex((tab) => tab.tabId === activeTabId);
          const next =
            event.key === "Home"
              ? 0
              : event.key === "End"
                ? tabs.length - 1
                : event.key === "ArrowLeft"
                  ? (current + tabs.length - 1) % tabs.length
                  : event.key === "ArrowRight"
                    ? (current + 1) % tabs.length
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          event.stopPropagation();
          select(tabs[next].tabId);
          requestAnimationFrame(() =>
            list.current
              ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
              ?.focus(),
          );
        }}
      >
        {tabs.map((tab) => (
          <Tab
            key={tab.tabId}
            paneId={paneId}
            tab={tab}
            active={tab.tabId === activeTabId}
            canClose={split || tabs.length > 1}
            onSelect={() => select(tab.tabId)}
            onClose={() => close([tab.tabId])}
            onMenu={(event) => {
              event.preventDefault();
              const bounds = event.currentTarget.getBoundingClientRect();
              setMenu({
                tabId: tab.tabId,
                x: event.clientX || bounds.left,
                y: event.clientY || bounds.bottom,
              });
            }}
          />
        ))}
      </div>
      <button
        type="button"
        className="explorer-tab-add"
        aria-label="新しい一覧タブ"
        title="新しい一覧タブ"
        onClick={add}
      >
        <Icon name="plus" />
      </button>
      {menu && menuTab && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          title={locationTitle(menuTab.location)}
          groups={groups}
          onClose={closeMenu}
          onError={notifyError}
        />
      )}
    </div>
  );
}
