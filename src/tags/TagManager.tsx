import { queryKeys } from "../queryKeys";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useDragDropMonitor, type DragEndEvent } from "@dnd-kit/react";
import { invoke } from "../ipc";
import { Icon } from "../ui/Icon";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";

import type { ConfirmRequest } from "../app/ConfirmDialog";
import type { TagGroup } from "../generated/TagGroup";
import "./tags.css";
import type { createTagManagerView, TagManagerView } from "./tagManagerView";
import { compare, initial, type Sort, type Tag } from "./tagSort";
import { GroupRow, InlineEdit, TagRow } from "./TagRows";
import { TagGroupPicker } from "./TagGroupPicker";
import { MergeDialog, RenameDialog } from "./TagDialogs";

/** Eagle's nine group colours (docs/reference/eagle-tag-group-menu.png). */
const groupColors: [string, string][] = [
  ["#8b8d98", "グレー"],
  ["#e5484d", "レッド"],
  ["#f76b15", "オレンジ"],
  ["#ffc53d", "イエロー"],
  ["#46a758", "グリーン"],
  ["#12a594", "シアン"],
  ["#0090ff", "ブルー"],
  ["#6e56cf", "パープル"],
  ["#d6409f", "ピンク"],
];
type Section = {
  key: string;
  title: string;
  color?: string | null;
  tags: Tag[];
};
type Menu =
  | { kind: "tags"; names: string[]; x: number; y: number }
  | { kind: "group"; group: TagGroup; x: number; y: number }
  | { kind: "sort"; x: number; y: number };

/**
 * "すべてのタグ", following Eagle: tags as selectable rows, groups on the left,
 * everything else through right-click menus and drag and drop.
 */
export function TagManager({
  useView,
  onViewChange,
  panelId,
  tabLabelledBy,
  onOpenTag,
  onOpenTagInTab,
  onConfirm,
  onError,
}: {
  useView: ReturnType<typeof createTagManagerView>;
  onViewChange: () => void;
  panelId?: string;
  tabLabelledBy?: string;
  onOpenTag: (tag: string) => void;
  onOpenTagInTab?: (tag: string) => void;
  onConfirm: (request: ConfirmRequest) => void;
  onError: (message: string) => void;
}) {
  const qc = useQueryClient();
  const owner = useId();
  const tags = useQuery({
    queryKey: queryKeys.tags(),
    queryFn: () => invoke("list_tags"),
  });
  const tagGroups = useQuery({
    queryKey: queryKeys.tagGroups(),
    queryFn: () => invoke("tag_groups"),
  });
  const favorites = useQuery({
    queryKey: queryKeys.tagFavorites(),
    queryFn: () => invoke("tag_favorites"),
  });
  const { text, scope, sort, grouping, picked, anchor } = useView();
  function updateView(patch: Partial<TagManagerView>) {
    useView.setState(patch);
    onViewChange();
  }
  const setPicked = (change: React.SetStateAction<string[]>) => {
    const previous = useView.getState().picked;
    const next = typeof change === "function" ? change(previous) : change;
    if (next !== previous) updateView({ picked: next });
  };
  const setText = (text: string) => updateView({ text });
  const setScope = (scope: string) => updateView({ scope });
  const setSort = (sort: Sort) => updateView({ sort });
  const setGrouping = (grouping: TagManagerView["grouping"]) => updateView({ grouping });
  const body = useRef<HTMLDivElement>(null);
  const tagsRestored = useRef(false);
  useLayoutEffect(() => {
    if (body.current && tags.isSuccess && !tagsRestored.current) {
      body.current.scrollTop = useView.getState().scrollTop;
      tagsRestored.current = true;
    }
  }, [tags.isSuccess, useView]);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [merging, setMerging] = useState<string[] | null>(null);
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const [editingDescription, setEditingDescription] = useState(false);
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);

  const allTags = tags.data ?? [];
  const groups = tagGroups.data ?? [];
  const favoriteSet = useMemo(
    () => new Set(favorites.data ?? []),
    [favorites.data],
  );
  const grouped = useMemo(
    () => new Set(groups.flatMap((g) => g.tags)),
    [groups],
  );
  const current = groups.find((group) => group.id === scope);
  const effectiveScope =
    ["all", "ungrouped", "favorites"].includes(scope) || current
      ? scope
      : "all";
  const colorOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const group of groups)
      for (const tag of group.tags)
        if (group.color && !map.has(tag)) map.set(tag, group.color);
    return map;
  }, [groups]);

  const visible = useMemo(() => {
    const query = text.normalize("NFKC").toLocaleLowerCase();
    const members = current ? new Set(current.tags) : null;
    return allTags
      .filter(
        (tag) =>
          (!query ||
            tag.name.normalize("NFKC").toLocaleLowerCase().includes(query)) &&
          (effectiveScope === "all" ||
            (effectiveScope === "ungrouped"
              ? !grouped.has(tag.name)
              : effectiveScope === "favorites"
                ? favoriteSet.has(tag.name)
                : members?.has(tag.name))),
      )
      .sort(compare[sort]);
  }, [allTags, text, effectiveScope, current, grouped, favoriteSet, sort]);

  const sections = useMemo((): Section[] => {
    if (grouping === "group" && effectiveScope === "all") {
      const lookup = new Map(visible.map((tag) => [tag.name, tag]));
      const result: Section[] = groups
        .map((group) => ({
          key: group.id,
          title: group.name,
          color: group.color,
          tags: group.tags
            .map((name) => lookup.get(name))
            .filter((tag): tag is Tag => !!tag)
            .sort(compare[sort]),
        }))
        .filter((section) => section.tags.length);
      const rest = visible.filter((tag) => !grouped.has(tag.name));
      if (rest.length)
        result.push({ key: "ungrouped", title: "未分類", tags: rest });
      return result;
    }
    // Count orders read as one list; name orders get index letters.
    if (sort.startsWith("count"))
      return [{ key: "", title: "", tags: visible }];
    const map = new Map<string, Tag[]>();
    for (const tag of visible) {
      const key = initial(tag.name);
      map.set(key, [...(map.get(key) ?? []), tag]);
    }
    return [...map.entries()].map(([key, items]) => ({
      key,
      title: key,
      tags: items,
    }));
  }, [grouping, effectiveScope, visible, groups, grouped, sort]);

  // Selection follows what is on screen, in reading order.
  const order = useMemo(
    () => [
      ...new Set(
        sections.flatMap((section) => section.tags.map((t) => t.name)),
      ),
    ],
    [sections],
  );
  useEffect(() => {
    if (!tags.isSuccess) return;
    setPicked((old) => {
      const kept = old.filter((name) => order.includes(name));
      return kept.length === old.length ? old : kept;
    });
  }, [order, tags.isSuccess]);
  function pick(event: React.MouseEvent, name: string) {
    if (event.shiftKey && anchor && order.includes(anchor)) {
      const [from, to] = [
        order.indexOf(anchor),
        order.indexOf(name),
      ].sort((a, b) => a - b);
      setPicked(order.slice(from, to + 1));
      return;
    }
    updateView({ anchor: name });
    if (event.ctrlKey || event.metaKey)
      setPicked((old) =>
        old.includes(name) ? old.filter((n) => n !== name) : [...old, name],
      );
    else setPicked([name]);
  }

  async function refresh() {
    await Promise.all(
      [
        queryKeys.tags(),
        queryKeys.tagGroups(),
        queryKeys.tagFavorites(),
        queryKeys.assets(),
        queryKeys.collections(),
        queryKeys.singleAsset(),
      ].map((key) => qc.invalidateQueries({ queryKey: key })),
    );
  }
  const attempt = (task: () => Promise<unknown>) =>
    task()
      .then(refresh)
      .catch((e) => onError(String(e)));
  const assign = (group: TagGroup, names: string[], remove = false) =>
    attempt(() =>
      invoke("assign_tag_group", { id: group.id, tags: names, remove }),
    );
  function moveTo(target: TagGroup, names: string[]) {
    // Out of the group being viewed, or out of every other group otherwise.
    const sources = current
      ? [current]
      : groups.filter((g) => g.id !== target.id);
    return attempt(async () => {
      for (const source of sources)
        if (
          source.id !== target.id &&
          names.some((n) => source.tags.includes(n))
        )
          await invoke("assign_tag_group", {
            id: source.id,
            tags: names,
            remove: true,
          });
      await invoke("assign_tag_group", {
        id: target.id,
        tags: names,
        remove: false,
      });
    });
  }
  const saveGroup = (group: TagGroup, patch: Partial<TagGroup>) =>
    attempt(() => invoke("save_tag_group", { group: { ...group, ...patch } }));
  async function createGroup() {
    try {
      const group = await invoke("save_tag_group", {
        group: {
          id: "",
          name: "無題",
          color: null,
          description: "",
          tags: [],
        },
      });
      await refresh();
      setScope(group.id);
      setEditingGroup(group.id);
    } catch (e) {
      onError(String(e));
    }
  }
  function confirmDeleteTags(names: string[]) {
    onConfirm({
      title: "タグを削除",
      message:
        names.length === 1
          ? `「${names[0]}」をすべてのファイルから外します。ファイル自体は残ります。`
          : `${names.length} 個のタグをすべてのファイルから外します。ファイル自体は残ります。`,
      action: "削除する",
      run: async () => {
        for (const name of names) await invoke("delete_tag", { name });
        setPicked([]);
        await refresh();
      },
    });
  }
  function confirmDeleteGroup(group: TagGroup) {
    onConfirm({
      title: "グループを削除",
      message: `「${group.name}」を削除します。グループ内のタグとファイルはそのまま残ります。`,
      action: "削除する",
      run: async () => {
        await invoke("delete_tag_group", { id: group.id });
        if (scope === group.id) setScope("all");
        await refresh();
      },
    });
  }

  function tagMenu(names: string[]): MenuItem[][] {
    const single = names.length === 1;
    const allFavorite = names.every((n) => favoriteSet.has(n));
    const groupItems = (run: (group: TagGroup) => void, prefix: string) =>
      groups.map((group) => ({
        id: `${prefix}-${group.id}`,
        label: group.name,
        icon: "tag" as const,
        run: () => run(group),
      }));
    return [
      [
        {
          id: "open",
          label: "タグを含むファイルを表示",
          icon: "search",
          disabled: !single,
          run: () => onOpenTag(names[0]),
        },
        ...(onOpenTagInTab ? [{
          id: "open-tag-in-tab",
          label: "新しい一覧タブで開く",
          icon: "plus" as const,
          disabled: !single,
          run: () => onOpenTagInTab(names[0]),
        }] : []),
      ],
      [
        {
          id: "favorite",
          label: allFavorite ? "お気に入りから削除" : "お気に入り",
          icon: "star",
          run: () =>
            attempt(() =>
              invoke("set_tag_favorite", {
                tags: names,
                favorite: !allFavorite,
              }),
            ),
        },
        single
          ? {
              id: "rename",
              label: "タグ名の変更",
              icon: "edit",
              shortcut: "F2",
              run: () => setRenaming(names[0]),
            }
          : {
              id: "merge",
              label: `統合する ${names.length} タグ`,
              icon: "collection",
              run: () => setMerging(names),
            },
      ],
      [
        {
          id: "add-group",
          label: "グループに追加…",
          icon: "plus",
          disabled: !groups.length,
          items: groupItems((group) => void assign(group, names), "add"),
        },
        {
          id: "move-group",
          label: "グループに移動…",
          icon: "folder",
          disabled: !groups.length,
          items: groupItems((group) => void moveTo(group, names), "move"),
        },
        {
          id: "remove-group",
          label: "グループから削除",
          icon: "back",
          disabled: !current,
          run: () => {
            if (current) void assign(current, names, true);
          },
        },
      ],
      [
        {
          id: "delete",
          label: single ? "タグを削除" : `${names.length} 個のタグを削除`,
          icon: "trash",
          danger: true,
          run: () => confirmDeleteTags(names),
        },
      ],
    ];
  }
  function groupMenu(group: TagGroup): MenuItem[][] {
    return [
      [
        {
          id: "view",
          label: "タググループの項目を見る",
          icon: "tag",
          run: () => setScope(group.id),
        },
      ],
      [
        {
          id: "rename",
          label: "名前の変更",
          icon: "edit",
          shortcut: "F2",
          run: () => {
            setScope(group.id);
            setEditingGroup(group.id);
          },
        },
        {
          id: "delete",
          label: "グループを削除",
          icon: "trash",
          shortcut: "Del",
          danger: true,
          run: () => confirmDeleteGroup(group),
        },
      ],
      [
        {
          id: "color",
          label: "カラー",
          icon: "settings",
          items: [
            {
              id: "color-none",
              label: "色なし",
              shortcut: group.color === null ? "✓" : undefined,
              run: () => void saveGroup(group, { color: null }),
            },
            ...groupColors.map(([hex, label]) => ({
              id: `color-${hex}`,
              label,
              shortcut: group.color === hex ? "✓" : undefined,
              run: () => void saveGroup(group, { color: hex }),
            })),
          ],
        },
      ],
    ];
  }
  const sortMenu: MenuItem[][] = [
    (
      [
        ["az", "A > Z"],
        ["za", "Z > A"],
        ["count-desc", "カウント(高→低)"],
        ["count-asc", "カウント(低→高)"],
      ] as const
    ).map(([value, label]) => ({
      id: value,
      label,
      shortcut: sort === value ? "✓" : undefined,
      run: () => setSort(value),
    })),
    [
      {
        id: "grouping",
        label: "グループ化",
        items: (
          [
            ["alphabet", "アルファベット"],
            ["group", "タググループ"],
          ] as const
        ).map(([value, label]) => ({
          id: value,
          label,
          shortcut: grouping === value ? "✓" : undefined,
          run: () => setGrouping(value),
        })),
      },
    ],
  ];

  function dragEnd(event: DragEndEvent) {
    const source = event.operation.source?.data as
      | { kind: "tags" | "location"; names?: string[]; owner?: string }
      | { kind: "group"; id: string; owner: string }
      | undefined;
    const target = event.operation.target?.data as
      { groupId?: string; owner?: string } | undefined;
    if (event.canceled || source?.owner !== owner || target?.owner !== owner || !target.groupId) return;
    const targetGroup = groups.find((g) => g.id === target.groupId);
    if (!targetGroup) return;
    if (source.kind !== "group") {
      if (source.names) void assign(targetGroup, source.names);
      return;
    }
    if (source.id === targetGroup.id) return;
    // A group dropped on another takes that group's place in the list.
    const ids = groups.map((g) => g.id);
    const from = ids.indexOf(source.id);
    const to = ids.indexOf(targetGroup.id);
    ids.splice(from, 1);
    ids.splice(to, 0, source.id);
    void attempt(() => invoke("reorder_tag_groups", { ids }));
  }

  useDragDropMonitor({ onDragEnd: dragEnd });

  const heading =
    effectiveScope === "all"
      ? "すべて"
      : effectiveScope === "ungrouped"
        ? "未分類"
        : effectiveScope === "favorites"
          ? "よく使うタグ"
          : current?.name;
  const ungroupedCount = allTags.filter((t) => !grouped.has(t.name)).length;
  const fixedRows = [
    ["all", "tag", "すべて", allTags.length],
    ["ungrouped", "collection", "未分類", ungroupedCount],
    ["favorites", "star", "よく使うタグ", favoriteSet.size],
  ] as const;
  return (
    <>
      <section
        className="tag-manager"
        id={panelId}
        role={panelId ? "tabpanel" : undefined}
        aria-label="すべてのタグ"
        aria-labelledby={tabLabelledBy}
      >
        <nav className="tag-groups" aria-label="タググループ">
          {fixedRows.map(([value, icon, label, count]) => (
            <button
              key={value}
              className={effectiveScope === value ? "active" : ""}
              onClick={() => setScope(value)}
            >
              <Icon name={icon} />
              <span>{label}</span>
              <small>{count.toLocaleString()}</small>
            </button>
          ))}
          <div className="tag-groups-heading">
            <span>
              タググループ{groups.length ? ` (${groups.length})` : ""}
            </span>
            <button
              aria-label="タググループを作成"
              title="タググループを作成"
              onClick={() => void createGroup()}
            >
              <Icon name="plus" />
            </button>
          </div>
          {groups.map((group) => (
            <GroupRow
              key={group.id}
              group={group}
              owner={owner}
              active={effectiveScope === group.id}
              onSelect={() => setScope(group.id)}
              onMenu={(x, y) => setMenu({ kind: "group", group, x, y })}
              onRename={() => {
                setScope(group.id);
                setEditingGroup(group.id);
              }}
              onDelete={() => confirmDeleteGroup(group)}
            />
          ))}
        </nav>
        <div className="tag-manager-main">
          <div className="tag-manager-head">
            <div className="tag-manager-title">
              {current && editingGroup === current.id ? (
                <InlineEdit
                  label="グループ名"
                  value={current.name}
                  onCommit={(name) => {
                    setEditingGroup(null);
                    if (name.trim() && name.trim() !== current.name)
                      void saveGroup(current, { name: name.trim() });
                  }}
                  onCancel={() => setEditingGroup(null)}
                />
              ) : (
                <h2
                  onDoubleClick={() => current && setEditingGroup(current.id)}
                  title={current ? "ダブルクリックで名前を変更" : undefined}
                >
                  {heading}
                </h2>
              )}
              <small>({visible.length.toLocaleString()})</small>
              {current && (
                <button
                  className="tag-manager-add"
                  aria-label="グループにタグを追加"
                  title="グループにタグを追加"
                  onClick={(e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    setPicker({ x: box.left, y: box.bottom + 4 });
                  }}
                >
                  <Icon name="plus" />
                </button>
              )}
              <span className="toolbar-spacer" />
              <div className="tag-manager-search">
                <Icon name="search" />
                <input
                  aria-label="タグを検索"
                  placeholder="タグを検索"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </div>
              <button
                className="tag-manager-sort"
                aria-label="並べ替えとグループ化"
                title="並べ替えとグループ化"
                onClick={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setMenu({ kind: "sort", x: box.left, y: box.bottom + 4 });
                }}
              >
                <Icon name="sliders" />
              </button>
            </div>
            {current &&
              (editingDescription ? (
                <InlineEdit
                  label="グループの説明"
                  value={current.description}
                  onCommit={(description) => {
                    setEditingDescription(false);
                    if (description.trim() !== current.description)
                      void saveGroup(current, {
                        description: description.trim(),
                      });
                  }}
                  onCancel={() => setEditingDescription(false)}
                />
              ) : (
                <button
                  className="tag-group-description"
                  onClick={() => setEditingDescription(true)}
                >
                  {current.description || "説明を追加…"}
                </button>
              ))}
          </div>
          {(tags.isError || tagGroups.isError) && (
            <p role="alert" className="error">
              {String(tags.error ?? tagGroups.error)}
            </p>
          )}
          <div
            className="tag-manager-body"
            ref={body}
            onScroll={(event) => updateView({ scrollTop: event.currentTarget.scrollTop })}
            onClick={(e) => {
              if (e.target === e.currentTarget) setPicked([]);
            }}
          >
            {!tags.isPending && !visible.length && (
              <div className="tag-manager-empty">
                <strong>タグなし</strong>
                <p>
                  {current
                    ? "「＋」やドラッグで、このグループにタグを追加できます。"
                    : effectiveScope === "favorites"
                      ? "タグを右クリックして「お気に入り」を選ぶと、ここに表示されます。"
                      : "項目にタグを付けたら、参照または検索をやりやすくなります。"}
                </p>
              </div>
            )}
            {sections.map((section) => (
              <section
                key={section.key}
                className="tag-section"
                aria-label={section.title || "タグ"}
              >
                {section.title && (
                  <h3>
                    {section.color !== undefined && (
                      <span
                        className="group-dot"
                        style={
                          section.color
                            ? { background: section.color }
                            : undefined
                        }
                      />
                    )}
                    {section.title} <small>({section.tags.length})</small>
                  </h3>
                )}
                <div className="tag-rows">
                  {section.tags.map((tag) => (
                    <TagRow
                      key={tag.name}
                      tag={tag}
                      owner={owner}
                      color={colorOf.get(tag.name)}
                      selected={picked.includes(tag.name)}
                      dragNames={
                        picked.includes(tag.name) ? picked : [tag.name]
                      }
                      onClick={(e) => pick(e, tag.name)}
                      onOpen={() => onOpenTag(tag.name)}
                      onOpenInTab={onOpenTagInTab ? () => onOpenTagInTab(tag.name) : undefined}
                      onRename={() => setRenaming(tag.name)}
                      onMenu={(x, y) => {
                        const names = picked.includes(tag.name)
                          ? picked
                          : [tag.name];
                        if (!picked.includes(tag.name)) {
                          setPicked([tag.name]);
                          updateView({ anchor: tag.name });
                        }
                        setMenu({ kind: "tags", names, x, y });
                      }}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </div>
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            title={
              menu.kind === "tags"
                ? menu.names.length === 1
                  ? menu.names[0]
                  : `${menu.names.length} 個のタグ`
                : menu.kind === "group"
                  ? menu.group.name
                  : "並べ替え"
            }
            groups={
              menu.kind === "tags"
                ? tagMenu(menu.names)
                : menu.kind === "group"
                  ? groupMenu(menu.group)
                  : sortMenu
            }
            onClose={() => setMenu(null)}
            onError={onError}
          />
        )}
        {picker && current && (
          <TagGroupPicker
            x={picker.x}
            y={picker.y}
            tags={allTags.filter((tag) => !current.tags.includes(tag.name))}
            onPick={(name) => void assign(current, [name])}
            onClose={() => setPicker(null)}
          />
        )}
        {renaming && (
          <RenameDialog
            from={renaming}
            existing={new Set(allTags.map((t) => t.name))}
            onClose={() => setRenaming(null)}
            onRename={(to) =>
              invoke("rename_tag", { from: renaming, to }).then(refresh)
            }
          />
        )}
        {merging && (
          <MergeDialog
            names={merging}
            onClose={() => setMerging(null)}
            onMerge={async (target) => {
              for (const name of merging)
                if (name !== target)
                  await invoke("rename_tag", { from: name, to: target });
              setPicked([target]);
              await refresh();
            }}
          />
        )}
      </section>
    </>
  );
}
