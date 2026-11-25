import type { ReactNode } from "react";

export type TabItem<Id> = {
  id: Id;
  label: ReactNode;
  className?: string;
};

/**
 * A row of `role="tab"` buttons. `idPrefix` gives each tab the id
 * `${idPrefix}-${id}`; with `arrowKeys`, only the selected tab is in the tab
 * order and ←/→ select and focus the neighbouring tab.
 */
export function Tabs<Id extends string | number>({
  className,
  label,
  value,
  onChange,
  items,
  buttonType,
  idPrefix,
  controls,
  arrowKeys = false,
  children,
}: {
  className: string;
  label?: string;
  value: Id;
  onChange: (id: Id) => void;
  items: readonly TabItem<Id>[];
  /** Sets the buttons' `type` (left unset by default). */
  buttonType?: "button";
  idPrefix?: string;
  /** The id of the panel the tabs control. */
  controls?: string;
  arrowKeys?: boolean;
  /** Placed after the tabs, inside the tab list. */
  children?: ReactNode;
}) {
  const tabId = (id: Id) => (idPrefix ? `${idPrefix}-${id}` : undefined);
  return (
    <div className={className} role="tablist" aria-label={label}>
      {items.map((item, index) => (
        <button
          key={item.id}
          id={tabId(item.id)}
          type={buttonType}
          role="tab"
          aria-controls={controls}
          aria-selected={item.id === value}
          tabIndex={arrowKeys ? (item.id === value ? 0 : -1) : undefined}
          className={item.className}
          onClick={() => onChange(item.id)}
          onKeyDown={
            arrowKeys
              ? (event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                    return;
                  event.preventDefault();
                  const step = event.key === "ArrowRight" ? 1 : -1;
                  const next =
                    items[(index + step + items.length) % items.length].id;
                  onChange(next);
                  const id = tabId(next);
                  if (id) window.document.getElementById(id)?.focus();
                }
              : undefined
          }
        >
          {item.label}
        </button>
      ))}
      {children}
    </div>
  );
}
