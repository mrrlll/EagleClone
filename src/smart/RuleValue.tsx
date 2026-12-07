import type { Collection } from "../generated/Collection";
import type { MediaKind } from "../generated/MediaKind";
import type { Shape } from "../generated/Shape";
import { collectionPath } from "../collectionModel";
import { TokenInput } from "./TokenInput";
import { describeLegacy, kindLabels, shapeLabels, type Row } from "./rules";

const tolerances: [number, string][] = [
  [15, "ほぼ同じ色"],
  [30, "近い色"],
  [50, "広めに探す"],
];

function dateValue(milliseconds: number) {
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The value editor for one rule row. What it shows depends on the field and operator. */
export function RuleValue({
  row,
  onChange,
  tags,
  folders,
}: {
  row: Row;
  onChange: (row: Row) => void;
  tags: string[];
  /** Ordinary folders only; a smart folder cannot be a membership condition. */
  folders: Collection[];
}) {
  const number = (key: "min" | "max", label: string, step = 1) => (
    <input
      aria-label={label}
      type="number"
      min={0}
      step={step}
      value={Number.isFinite(row[key]) ? row[key] : ""}
      onChange={(e) =>
        onChange({
          ...row,
          [key]: e.target.value === "" ? NaN : Number(e.target.value),
        })
      }
    />
  );
  switch (row.field) {
    case "legacy":
      return <span className="rule-note">{describeLegacy(row.raw!)}</span>;
    case "missing":
      return null;
    case "name":
    case "note":
    case "text":
      if (row.op === "empty" || row.op === "not_empty") return null;
      return (
        <input
          aria-label="条件の文字"
          placeholder="文字を入力"
          value={row.text}
          onChange={(e) => onChange({ ...row, text: e.target.value })}
        />
      );
    case "tags":
      if (row.op === "empty" || row.op === "not_empty") return null;
      return (
        <TokenInput
          label="条件のタグ"
          placeholder="タグを入力して Enter"
          values={row.list}
          suggestions={tags}
          onChange={(list) => onChange({ ...row, list })}
        />
      );
    case "formats":
      return (
        <TokenInput
          label="条件の拡張子"
          placeholder="例: png, jpg"
          values={row.list}
          normalize={(value) => value.trim().replace(/^\./, "").toLowerCase()}
          onChange={(list) => onChange({ ...row, list })}
        />
      );
    case "folders": {
      if (row.op === "empty" || row.op === "not_empty") return null;
      const byId = new Map(folders.map((folder) => [folder.id, folder]));
      return (
        <div className="token-input">
          {row.list.map((id) => (
            <span key={id} className="token">
              {byId.get(id)?.name ?? "削除されたフォルダ"}
              <button
                type="button"
                aria-label="フォルダを外す"
                onClick={() =>
                  onChange({ ...row, list: row.list.filter((v) => v !== id) })
                }
              >
                ×
              </button>
            </span>
          ))}
          <select
            aria-label="条件のフォルダを追加"
            value=""
            onChange={(e) =>
              e.target.value &&
              onChange({ ...row, list: [...row.list, e.target.value] })
            }
          >
            <option value="">
              {folders.length ? "フォルダを選ぶ…" : "フォルダがありません"}
            </option>
            {folders
              .filter((folder) => !row.list.includes(folder.id))
              .map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {collectionPath(folder, folders)}
                </option>
              ))}
          </select>
        </div>
      );
    }
    case "kinds":
      return (
        <div className="rule-toggles" role="group" aria-label="条件の種類">
          {(Object.keys(kindLabels) as MediaKind[]).map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={row.list.includes(kind)}
              onClick={() =>
                onChange({
                  ...row,
                  list: row.list.includes(kind)
                    ? row.list.filter((v) => v !== kind)
                    : [...row.list, kind],
                })
              }
            >
              {kindLabels[kind]}
            </button>
          ))}
        </div>
      );
    case "shape":
      return (
        <select
          aria-label="条件の形状"
          value={row.list[0]}
          onChange={(e) => onChange({ ...row, list: [e.target.value] })}
        >
          {(Object.keys(shapeLabels) as Shape[]).map((shape) => (
            <option key={shape} value={shape}>
              {shapeLabels[shape]}
            </option>
          ))}
        </select>
      );
    case "color":
      return (
        <>
          <input
            aria-label="条件の色"
            type="color"
            value={row.text || "#000000"}
            onChange={(e) => onChange({ ...row, text: e.target.value })}
          />
          <select
            aria-label="色の近さ"
            value={row.min}
            onChange={(e) => onChange({ ...row, min: Number(e.target.value) })}
          >
            {tolerances.some(([value]) => value === row.min) || (
              <option value={row.min}>許容差 {row.min}</option>
            )}
            {tolerances.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </>
      );
    case "added":
    case "modified":
      if (row.op !== "between") return number("min", "日数");
      return (
        <>
          <input
            aria-label="開始日"
            type="date"
            value={dateValue(row.min)}
            onChange={(e) =>
              onChange({
                ...row,
                min: e.target.value
                  ? new Date(e.target.value + "T00:00:00").getTime()
                  : NaN,
              })
            }
          />
          <span>〜</span>
          <input
            aria-label="終了日"
            type="date"
            value={dateValue(row.max)}
            onChange={(e) =>
              onChange({
                ...row,
                max: e.target.value
                  ? new Date(e.target.value + "T23:59:59.999").getTime()
                  : NaN,
              })
            }
          />
        </>
      );
    default: {
      const step = row.field === "size" ? 0.1 : 1;
      if (row.field === "rating" && row.op !== "between")
        return (
          <select
            aria-label="評価"
            value={Number.isFinite(row.min) ? row.min : ""}
            onChange={(e) => onChange({ ...row, min: Number(e.target.value) })}
          >
            <option value="" disabled>
              評価を選択
            </option>
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n ? "★".repeat(n) : "未評価"}
              </option>
            ))}
          </select>
        );
      return row.op === "between" ? (
        <>
          {number("min", "最小値", step)}
          <span>〜</span>
          {number("max", "最大値", step)}
        </>
      ) : (
        number("min", "値", step)
      );
    }
  }
}
