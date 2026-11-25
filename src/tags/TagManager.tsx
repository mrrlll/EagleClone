import { queryKeys } from "../queryKeys";
import { useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DragDropProvider,
  useDraggable,
  useDroppable,
  type DragEndEvent,
} from "@dnd-kit/react";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import { ContextMenu, type MenuItem } from "../ContextMenu";
import { organizerSensors } from "../Dragging";
import type { ConfirmRequest } from "../app/ConfirmDialog";
import type { TagGroup } from "../generated/TagGroup";
import "./tags.css";

/** Heading letter for the index: A–Z, the kana row, or "#" for the rest. */
function initial(name: string): string {
  const first = name.normalize("NFKC").charAt(0).toUpperCase();
  if (/[A-Z]/.test(first)) return first;
  const kana = first.normalize("NFKD").charAt(0);
  const rows = "あかさたなはまやらわ";
  const hira = kana.replace(/[ァ-ヶ]/, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 0x60),
  );
  // Hiragana code points follow the 五十音 order, so the row is the last row
  // head at or before the character. Voiced marks were split off by NFKD.
  if (/[ぁ-ゖ]/.test(hira))
    return [...rows].filter((head) => head <= hira).at(-1) ?? "あ";
  return /[0-9]/.test(first) ? "0-9" : "#";
}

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
type Tag = { name: string; count: number };
type Sort = "az" | "za" | "count-desc" | "count-asc";
type Grouping = "alphabet" | "group";
/** "all", "ungrouped", "favorites", or a group id. */
type Scope = string;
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

const byName = (a: Tag, b: Tag) => a.name.localeCompare(b.name, "ja");
const compare: Record<Sort, (a: Tag, b: Tag) => number> = {
  az: byName,
  za: (a, b) => byName(b, a),
  "count-desc": (a, b) => b.count - a.count || byName(a, b),
  "count-asc": (a, b) => a.count - b.count || byName(a, b),
};

/**
 * "すべてのタグ", following Eagle: tags as selectable rows, groups on the left,
 * everything else through right-click menus and drag and drop.
 */
export function TagManager({
  onOpenTag,
  onConfirm,
  onError,
}: {
  onOpenTag: (tag: string) => void;
  onConfirm: (request: ConfirmRequest) => void;
  onError: (message: string) => void;
}) {
  const qc = useQueryClient();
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
  const [text, setText] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [sort, setSort] = useState<Sort>("az");
  const [grouping, setGrouping] = useState<Grouping>("alphabet");
  const [picked, setPicked] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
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
    setPicked((old) => {
      const kept = old.filter((name) => order.includes(name));
      return kept.length === old.length ? old : kept;
    });
  }, [order]);
  function pick(event: React.MouseEvent, name: string) {
    if (event.shiftKey && anchor.current && order.includes(anchor.current)) {
      const [from, to] = [
        order.indexOf(anchor.current),
        order.indexOf(name),
      ].sort((a, b) => a - b);
      setPicked(order.slice(from, to + 1));
      return;
    }
    anchor.current = name;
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
      | { kind: "tags"; names: string[] }
      | { kind: "group"; id: string }
      | undefined;
    const target = event.operation.target?.data as
      { groupId?: string } | undefined;
    if (event.canceled || !source || !target?.groupId) return;
    const targetGroup = groups.find((g) => g.id === target.groupId);
    if (!targetGroup) return;
    if (source.kind === "tags") {
      void assign(targetGroup, source.names);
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
    <DragDropProvider sensors={organizerSensors} onDragEnd={dragEnd}>
      <section className="tag-manager" aria-label="すべてのタグ">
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
                      color={colorOf.get(tag.name)}
                      selected={picked.includes(tag.name)}
                      dragNames={
                        picked.includes(tag.name) ? picked : [tag.name]
                      }
                      onClick={(e) => pick(e, tag.name)}
                      onOpen={() => onOpenTag(tag.name)}
                      onRename={() => setRenaming(tag.name)}
                      onMenu={(x, y) => {
                        const names = picked.includes(tag.name)
                          ? picked
                          : [tag.name];
                        if (!picked.includes(tag.name)) {
                          setPicked([tag.name]);
                          anchor.current = tag.name;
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
          <TagPicker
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
    </DragDropProvider>
  );
}

/** One tag: click to select, double-click to open its files, drag onto a group. */
function TagRow({
  tag,
  color,
  selected,
  dragNames,
  onClick,
  onOpen,
  onRename,
  onMenu,
}: {
  tag: Tag;
  color?: string;
  selected: boolean;
  dragNames: string[];
  onClick: (event: React.MouseEvent) => void;
  onOpen: () => void;
  onRename: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  const data = useMemo(
    () => ({ kind: "tags" as const, names: dragNames }),
    [dragNames],
  );
  const drag = useDraggable({ id: `tag:${tag.name}`, data });
  return (
    <button
      ref={drag.ref}
      className={`tag-row${selected ? " selected" : ""}`}
      aria-pressed={selected}
      data-dragging={drag.isDragging || undefined}
      title={`${tag.name}（ダブルクリックでファイルを表示）`}
      onClick={onClick}
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "F2") {
          e.preventDefault();
          onRename();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <span
        className="group-dot"
        style={color ? { background: color } : undefined}
      />
      <span className="tag-row-name">{tag.name}</span>
      <small>({tag.count.toLocaleString()})</small>
    </button>
  );
}

/** A group in the left list: a drop target for tags, draggable to reorder. */
function GroupRow({
  group,
  active,
  onSelect,
  onMenu,
  onRename,
  onDelete,
}: {
  group: TagGroup;
  active: boolean;
  onSelect: () => void;
  onMenu: (x: number, y: number) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const dragData = useMemo(
    () => ({ kind: "group" as const, id: group.id }),
    [group.id],
  );
  const dropData = useMemo(() => ({ groupId: group.id }), [group.id]);
  const drag = useDraggable({ id: `group-drag:${group.id}`, data: dragData });
  // A row being dragged moves with the pointer, so it must not count as the
  // place it is dropped on.
  const drop = useDroppable({
    id: `group:${group.id}`,
    data: dropData,
    disabled: drag.isDragging,
  });
  return (
    <button
      ref={(element) => {
        drag.ref(element);
        drop.ref(element);
      }}
      className={`tag-group-row${active ? " active" : ""}`}
      data-drop-target={drop.isDropTarget || undefined}
      data-dragging={drag.isDragging || undefined}
      onClick={onSelect}
      onDoubleClick={onRename}
      onKeyDown={(e) => {
        if (e.key === "F2") {
          e.preventDefault();
          onRename();
        } else if (e.key === "Delete") {
          e.preventDefault();
          onDelete();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <span
        className="group-mark"
        style={group.color ? { color: group.color } : undefined}
      >
        <Icon name="tag" />
      </span>
      <span>{group.name}</span>
      <small>{group.tags.length.toLocaleString()}</small>
    </button>
  );
}

/**
 * A one-line editor that commits on Enter or a click elsewhere and cancels on
 * Escape. It does not commit on blur: focus can move briefly while the field
 * appears, and that must not end the edit.
 */
function InlineEdit({
  label,
  value,
  onCommit,
  onCancel,
}: {
  label: string;
  value: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const latest = useRef({ draft, onCommit });
  latest.current = { draft, onCommit };
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.select();
    });
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node))
        latest.current.onCommit(latest.current.draft);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, []);
  return (
    <input
      ref={ref}
      className="inline-edit"
      aria-label={label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit(draft);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    />
  );
}

/** The group header's「＋」: search and add tags to the group. */
function TagPicker({
  x,
  y,
  tags,
  onPick,
  onClose,
}: {
  x: number;
  y: number;
  tags: Tag[];
  onPick: (name: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) close.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, []);
  const query = text.normalize("NFKC").toLocaleLowerCase();
  const shown = tags
    .filter(
      (tag) =>
        !query ||
        tag.name.normalize("NFKC").toLocaleLowerCase().includes(query),
    )
    .slice(0, 200);
  return (
    <div
      ref={ref}
      className="tag-picker"
      role="dialog"
      aria-label="グループにタグを追加"
      style={{ left: Math.min(x, window.innerWidth - 260), top: y }}
    >
      <div className="tag-picker-search">
        <Icon name="search" />
        <input
          autoFocus
          aria-label="追加するタグを検索"
          placeholder="検索..."
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="tag-picker-list">
        {shown.map((tag) => (
          <button key={tag.name} onClick={() => onPick(tag.name)}>
            <span className="group-dot" />
            <span>{tag.name}</span>
            <small>({tag.count.toLocaleString()})</small>
          </button>
        ))}
        {!shown.length && <p>追加できるタグはありません</p>}
      </div>
    </div>
  );
}

/** Merges several tags into one of them. */
function MergeDialog({
  names,
  onClose,
  onMerge,
}: {
  names: string[];
  onClose: () => void;
  onMerge: (target: string) => Promise<void>;
}) {
  const [target, setTarget] = useState(names[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog tag-merge-dialog">
          <Dialog.Title>{names.length} 個のタグを統合</Dialog.Title>
          <Dialog.Description>
            残すタグを選んでください。ほかのタグが付いたファイルはこのタグになり、ほかのタグはなくなります。
          </Dialog.Description>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              try {
                await onMerge(target);
                onClose();
              } catch (e) {
                setError(String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <div
              className="tag-merge-options"
              role="radiogroup"
              aria-label="残すタグ"
            >
              {names.map((name) => (
                <label key={name}>
                  <input
                    type="radio"
                    name="merge-target"
                    checked={target === name}
                    onChange={() => setTarget(name)}
                  />
                  {name}
                </label>
              ))}
            </div>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="dialog-actions">
              <button type="submit" disabled={busy}>
                {busy ? "処理中…" : "統合する"}
              </button>
              <button type="button" disabled={busy} onClick={onClose}>
                キャンセル
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Renames a tag; naming it after an existing tag merges the two. */
function RenameDialog({
  from,
  existing,
  onClose,
  onRename,
}: {
  from: string;
  existing: Set<string>;
  onClose: () => void;
  onRename: (to: string) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState(from);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const to = draft.trim();
  const merge = to !== from && existing.has(to);
  const problem = !to
    ? "タグ名を入力してください"
    : to.includes(",")
      ? "タグ名にカンマは使えません"
      : "";
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-overlay" />
        <Dialog.Content className="operation-dialog tag-rename-dialog">
          <Dialog.Title>タグ名の変更</Dialog.Title>
          <Dialog.Description>
            「{from}
            」が付いたすべてのファイルと、このタグを使うスマートフォルダが新しい名前に変わります。
          </Dialog.Description>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (problem || busy) return;
              if (to === from) return onClose();
              setBusy(true);
              setError("");
              try {
                await onRename(to);
                onClose();
              } catch (e) {
                setError(String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              新しい名前
              <input
                aria-label="新しいタグ名"
                autoFocus
                value={draft}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setDraft(e.target.value)}
              />
            </label>
            {merge && (
              <p className="tag-merge-note">
                「{to}」はすでにあります。保存すると「{from}」は「{to}
                」に統合され、なくなります。
              </p>
            )}
            {(problem || error) && (
              <p role="alert" className="error">
                {error || problem}
              </p>
            )}
            <div className="dialog-actions">
              <button type="submit" disabled={busy || !!problem}>
                {busy ? "処理中…" : merge ? "統合する" : "保存"}
              </button>
              <button type="button" disabled={busy} onClick={onClose}>
                キャンセル
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
