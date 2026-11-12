import type { Filter } from "./generated/Filter";
type Group = Extract<Filter, { kind: "all" | "any" }>;
export const emptyFilter: Group = { kind: "all", rules: [] };
const names: Record<string, string> = {
  text: "文字",
  tag: "タグ",
  format: "形式",
  rating: "評価",
  width: "横幅(px)",
  height: "高さ(px)",
  size: "容量(bytes)",
  aspect_ratio: "縦横比",
  date: "更新日時",
  color: "色",
  missing: "リンク切れ",
};
function initial(kind: string): Filter {
  switch (kind) {
    case "text":
    case "tag":
    case "format":
      return { kind, value: "" };
    case "rating":
      return { kind, min: 0, max: 5 };
    case "width":
    case "height":
      return { kind, min: 0, max: 1000000 };
    case "size":
    case "aspect_ratio":
      return { kind, min: 0, max: 1e12 };
    case "date":
      return { kind, after: 0, before: 8640000000000000 };
    case "color":
      return { kind, hex: "#4488cc", tolerance: 30 };
    case "missing":
      return { kind, value: true };
    default:
      return emptyFilter;
  }
}
export function FilterEditor({
  value,
  onChange,
  depth = 0,
}: {
  value: Group;
  onChange: (v: Group) => void;
  depth?: number;
}) {
  function replace(i: number, rule: Filter) {
    onChange({
      ...value,
      rules: value.rules.map((r, j) => (i === j ? rule : r)),
    });
  }
  return (
    <fieldset className="filter-group">
      <legend>
        <select
          aria-label="条件の結合"
          value={value.kind}
          onChange={(e) =>
            onChange({ ...value, kind: e.target.value as "all" | "any" })
          }
        >
          <option value="all">すべてに一致（AND）</option>
          <option value="any">いずれかに一致（OR）</option>
        </select>
      </legend>
      {value.rules.map((rule, i) => (
        <div key={i} className="filter-rule">
          {rule.kind === "all" || rule.kind === "any" ? (
            <FilterEditor
              value={rule}
              depth={depth + 1}
              onChange={(v) => replace(i, v)}
            />
          ) : (
            <>
              <select
                aria-label="条件の種類"
                value={rule.kind}
                onChange={(e) => replace(i, initial(e.target.value))}
              >
                {Object.entries(names).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
              {rule.kind === "text" ||
              rule.kind === "tag" ||
              rule.kind === "format" ? (
                <input
                  aria-label="条件の値"
                  value={rule.value}
                  onChange={(e) =>
                    replace(i, { ...rule, value: e.target.value })
                  }
                />
              ) : rule.kind === "missing" ? (
                <select
                  aria-label="リンク状態"
                  value={String(rule.value)}
                  onChange={(e) =>
                    replace(i, { ...rule, value: e.target.value === "true" })
                  }
                >
                  <option value="true">リンク切れ</option>
                  <option value="false">利用可能</option>
                </select>
              ) : rule.kind === "color" ? (
                <>
                  <input
                    aria-label="検索する色"
                    type="color"
                    value={rule.hex}
                    onChange={(e) =>
                      replace(i, { ...rule, hex: e.target.value })
                    }
                  />
                  <input
                    aria-label="色の許容差"
                    type="number"
                    min={0}
                    max={200}
                    value={rule.tolerance}
                    onChange={(e) =>
                      replace(i, { ...rule, tolerance: Number(e.target.value) })
                    }
                  />
                </>
              ) : rule.kind === "date" ? (
                <>
                  <input
                    aria-label="開始日時"
                    type="datetime-local"
                    onChange={(e) =>
                      replace(i, {
                        ...rule,
                        after: e.target.value
                          ? new Date(e.target.value).getTime()
                          : 0,
                      })
                    }
                  />
                  <span>〜</span>
                  <input
                    aria-label="終了日時"
                    type="datetime-local"
                    onChange={(e) =>
                      replace(i, {
                        ...rule,
                        before: e.target.value
                          ? new Date(e.target.value).getTime()
                          : 8640000000000000,
                      })
                    }
                  />
                </>
              ) : "min" in rule ? (
                <>
                  <input
                    aria-label="最小値"
                    type="number"
                    min={0}
                    value={rule.min}
                    onChange={(e) =>
                      replace(i, { ...rule, min: Number(e.target.value) })
                    }
                  />
                  <span>〜</span>
                  <input
                    aria-label="最大値"
                    type="number"
                    min={0}
                    value={rule.max}
                    onChange={(e) =>
                      replace(i, { ...rule, max: Number(e.target.value) })
                    }
                  />
                </>
              ) : null}
            </>
          )}
          <button
            type="button"
            aria-label="条件を削除"
            onClick={() =>
              onChange({
                ...value,
                rules: value.rules.filter((_, j) => j !== i),
              })
            }
          >
            ×
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() =>
          onChange({ ...value, rules: [...value.rules, initial("text")] })
        }
      >
        ＋ 条件
      </button>
      {depth < 3 && (
        <button
          type="button"
          onClick={() =>
            onChange({
              ...value,
              rules: [...value.rules, { kind: "any", rules: [] }],
            })
          }
        >
          ＋ 条件グループ
        </button>
      )}
    </fieldset>
  );
}
