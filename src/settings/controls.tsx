// Small form pieces in the look of Eagle's 環境設定: a rounded group with a
// bold heading, check boxes, radio rows and a switch at the heading's end.
import { useId, type ReactNode } from "react";

export function Group({
  title,
  aside,
  children,
}: {
  title: string;
  /** Shown at the heading's right end (a switch). */
  aside?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="settings-group" aria-label={title}>
      <div className="settings-group-heading">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Check({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="settings-check">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="settings-switch"
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

/** A label on the left and the choices in columns, as in Eagle. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div className="settings-row" role="radiogroup" aria-label={label}>
      <span className="settings-row-label">{label}</span>
      <div className="settings-options">
        {options.map((option) => (
          <label key={option.value} className="settings-radio">
            <input
              type="radio"
              name={name}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export function Select<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="settings-row">
      <span className="settings-row-label">{label}</span>
      <select
        aria-label={label}
        value={String(value)}
        onChange={(e) =>
          onChange(
            options.find((o) => String(o.value) === e.target.value)!.value,
          )
        }
      >
        {options.map((option) => (
          <option key={String(option.value)} value={String(option.value)}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
