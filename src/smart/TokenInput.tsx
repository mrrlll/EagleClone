import { useId, useState } from "react";

/** A chip list with free entry. Enter or a comma adds; Backspace on empty removes the last. */
export function TokenInput({
  values,
  onChange,
  suggestions = [],
  placeholder,
  label,
  normalize = (value) => value.trim(),
}: {
  values: string[];
  onChange: (values: string[]) => void;
  suggestions?: string[];
  placeholder: string;
  label: string;
  normalize?: (value: string) => string;
}) {
  const [text, setText] = useState("");
  const list = useId();
  function add(raw: string) {
    const next = raw
      .split(/[,、]/)
      .map(normalize)
      .filter((value) => value && !values.includes(value));
    if (next.length) onChange([...values, ...new Set(next)]);
    setText("");
  }
  return (
    <div className="token-input">
      {values.map((value) => (
        <span key={value} className="token">
          {value}
          <button
            type="button"
            aria-label={`${value}を外す`}
            onClick={() => onChange(values.filter((v) => v !== value))}
          >
            ×
          </button>
        </span>
      ))}
      <input
        aria-label={label}
        list={suggestions.length ? list : undefined}
        placeholder={values.length ? "" : placeholder}
        value={text}
        onChange={(e) => {
          const value = e.target.value;
          // A separator or a picked suggestion commits at once. Typed text that
          // merely equals a suggestion must not, or "poster2" could never be entered.
          const picked =
            (e.nativeEvent as InputEvent).inputType === "insertReplacementText";
          if (/[,、]/.test(value) || picked) add(value);
          else setText(value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            // Never let Enter here submit the surrounding form.
            e.preventDefault();
            if (text.trim()) add(text);
          } else if (e.key === "Backspace" && !text && values.length)
            onChange(values.slice(0, -1));
        }}
        onBlur={() => text.trim() && add(text)}
      />
      {suggestions.length > 0 && (
        <datalist id={list}>
          {suggestions
            .filter((value) => !values.includes(value))
            .slice(0, 200)
            .map((value) => (
              <option key={value} value={value} />
            ))}
        </datalist>
      )}
    </div>
  );
}
