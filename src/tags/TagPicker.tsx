import { queryKeys } from "../queryKeys";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { invoke } from "../ipc";
import { Icon } from "../Icon";
import { useRecentTags } from "./recentTags";

/** Case- and kana-insensitive form used for matching (ひらがな = カタカナ). */
function fold(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) + 0x60),
    );
}

/**
 * The tags of one file: chips with ×, and a + that opens the tag picker.
 * Clicking the empty part of the field opens the picker too.
 */
export function TagField({
  values,
  onChange,
}: {
  values: string[];
  onChange: (values: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  return (
    <>
      <div
        ref={anchor}
        className="tag-field"
        data-open={open || undefined}
        onClick={(event) => {
          if (event.target === event.currentTarget) setOpen(true);
        }}
      >
        {values.map((tag) => (
          <span key={tag} className="tag-chip">
            {tag}
            <button
              type="button"
              aria-label={`${tag}を外す`}
              onClick={() => onChange(values.filter((t) => t !== tag))}
            >
              ×
            </button>
          </span>
        ))}
        <button
          type="button"
          className="tag-add"
          aria-label="タグを追加"
          title="タグを追加"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Icon name="plus" />
        </button>
      </div>
      {open && (
        <TagPicker
          anchor={anchor.current}
          values={values}
          onChange={onChange}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

type Item =
  | { kind: "tag"; tag: string; section: string; suggested?: boolean }
  | { kind: "create"; tag: string };

/**
 * Eagle-style tag picker: a search box, then recent, favourite and suggested
 * tags; typing filters every tag in the library and offers to create a new
 * one. Clicking or Enter toggles a tag and the picker stays open for more.
 */
export function TagPicker({
  anchor,
  values,
  onChange,
  onClose,
}: {
  anchor: HTMLElement | null;
  values: string[];
  onChange: (values: string[]) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const recent = useRecentTags((state) => state.tags);
  const useTag = useRecentTags((state) => state.use);
  const all = useQuery({
    queryKey: queryKeys.tags(),
    queryFn: () => invoke("list_tags"),
  });
  const favorites = useQuery({
    queryKey: queryKeys.tagFavorites(),
    queryFn: () => invoke("tag_favorites"),
  });
  // Suggestions follow the tags the file had when the picker opened, so the
  // list does not jump around while tags are being toggled.
  const [basis] = useState(values);
  const related = useQuery({
    queryKey: queryKeys.relatedTags(basis.join(",")),
    queryFn: () => invoke("related_tags", { tags: basis }),
    staleTime: 30_000,
  });
  const query = text.trim();
  const items = useMemo<Item[]>(() => {
    if (query) {
      const needle = fold(query);
      const matches = (all.data ?? [])
        .filter((t) => fold(t.name).includes(needle))
        .sort(
          (a, b) =>
            Number(fold(b.name).startsWith(needle)) -
              Number(fold(a.name).startsWith(needle)) ||
            b.count - a.count ||
            a.name.localeCompare(b.name),
        )
        .slice(0, 60)
        .map((t): Item => ({ kind: "tag", tag: t.name, section: "一致" }));
      const exists = (all.data ?? []).some((t) => fold(t.name) === needle);
      const created: Item[] =
        exists || values.includes(query) || /[,、]/.test(query)
          ? []
          : [{ kind: "create", tag: query }];
      return [...matches, ...created];
    }
    const seen = new Set<string>();
    const section = (name: string, tags: string[], suggested = false) =>
      tags
        .filter((tag) => !seen.has(tag) && seen.add(tag))
        .map((tag): Item => ({ kind: "tag", tag, section: name, suggested }));
    return [
      ...section("最近", recent),
      ...section("よく使うタグ", favorites.data ?? []),
      ...section("おすすめ", (related.data ?? []).slice(0, 9), true),
    ];
  }, [query, all.data, recent, favorites.data, related.data, values]);
  useEffect(() => setActive(0), [query]);
  const activeIndex = Math.min(active, items.length - 1);

  function toggle(tag: string) {
    const name = tag.trim();
    if (!name) return;
    if (values.includes(name)) onChange(values.filter((t) => t !== name));
    else {
      onChange([...values, name]);
      useTag(name);
    }
    if (query) setText("");
  }

  // Close on a click outside (the field itself toggles via its + button).
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!box.current?.contains(target) && !anchor?.contains(target))
        close.current();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [anchor]);
  // Below the field, kept inside the window.
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 420 });
  useLayoutEffect(() => {
    function place() {
      const rect = anchor?.getBoundingClientRect();
      if (!rect) return;
      const width = 320;
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const below = window.innerHeight - rect.bottom - 14;
      const top = below >= 220 ? rect.bottom + 6 : Math.max(8, rect.top - 426);
      setPosition({ left, top, maxHeight: Math.min(420, Math.max(220, below)) });
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, values.length]);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current
      ?.querySelector(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const sections: { name: string; items: { item: Item; index: number }[] }[] = [];
  items.forEach((item, index) => {
    const name = item.kind === "create" ? "" : item.section;
    const last = sections.at(-1);
    if (last && last.name === name) last.items.push({ item, index });
    else sections.push({ name, items: [{ item, index }] });
  });

  return createPortal(
    <div
      ref={box}
      className="tag-picker"
      role="dialog"
      aria-label="タグを選ぶ"
      style={position}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="tag-picker-search">
        <Icon name="search" />
        <input
          autoFocus
          aria-label="タグを検索"
          placeholder="検索または新しいタグ…"
          value={text}
          onChange={(event) => {
            const value = event.target.value;
            // Pasting "a, b, c" adds them all at once.
            if (/[,、]/.test(value)) {
              const parts = value.split(/[,、]/).map((p) => p.trim()).filter(Boolean);
              const added = parts.filter((p) => !values.includes(p));
              if (added.length) {
                onChange([...values, ...new Set(added)]);
                added.forEach(useTag);
              }
              setText("");
            } else setText(value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((items.length + activeIndex + step) % Math.max(1, items.length));
            } else if (event.key === "Enter") {
              event.preventDefault();
              const item = items[activeIndex];
              if (item) toggle(item.tag);
              else if (query) toggle(query);
            } else if (event.key === "Backspace" && !text && values.length)
              onChange(values.slice(0, -1));
          }}
        />
        {text && (
          <button
            type="button"
            className="tag-picker-clear"
            aria-label="検索を消す"
            onClick={() => setText("")}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
      <div className="tag-picker-list" ref={list} role="listbox" aria-label="タグ">
        {sections.map((section) => (
          <section key={section.name || "create"}>
            {section.name && section.name !== "一致" && (
              <h4>
                {section.name} <small>({section.items.length})</small>
              </h4>
            )}
            <div className={section.name === "一致" || !section.name ? "tag-picker-rows" : "tag-picker-grid"}>
              {section.items.map(({ item, index }) => {
                const selected = item.kind === "tag" && values.includes(item.tag);
                return (
                  <button
                    key={item.kind + item.tag}
                    type="button"
                    role="option"
                    data-index={index}
                    aria-selected={selected}
                    data-active={index === activeIndex || undefined}
                    className={item.kind === "create" ? "tag-picker-create" : "tag-picker-item"}
                    title={item.tag}
                    onMouseMove={() => setActive(index)}
                    onClick={() => toggle(item.tag)}
                  >
                    <Icon
                      name={
                        item.kind === "create"
                          ? "plus"
                          : selected
                            ? "check"
                            : item.suggested
                              ? "sparkle"
                              : "tag"
                      }
                    />
                    <span>
                      {item.kind === "create" ? (
                        <>
                          作成 <strong>“{item.tag}”</strong>
                        </>
                      ) : (
                        item.tag
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {!items.length && (
          <p className="tag-picker-empty">
            {all.isPending
              ? "読み込み中…"
              : "タグ名を入力して Enter で追加できます"}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}
