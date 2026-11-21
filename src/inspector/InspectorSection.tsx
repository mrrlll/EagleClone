import { createContext, useContext, type ReactNode } from "react";

export const InspectorSectionContext = createContext<{
  order: string[];
  hidden: string[];
  expanded: Record<string, boolean>;
  reveal: string | null;
  onToggle: (id: string, open: boolean, solo: boolean) => void;
} | null>(null);

export function InspectorSection({
  id,
  title,
  startClosed = false,
  className = "",
  children,
}: {
  id: string;
  title: ReactNode;
  startClosed?: boolean;
  className?: string;
  children: ReactNode | ((open: boolean) => ReactNode);
}) {
  const context = useContext(InspectorSectionContext);
  const isRevealed = context?.reveal === id;
  const open = isRevealed || (context?.expanded[id] ?? !startClosed);
  const hidden = !isRevealed && context?.hidden.includes(id);
  const position = context?.order.indexOf(id) ?? -1;
  return (
    <details
      className={"inspector-section inspector-panel " + className}
      data-inspector-section={id}
      style={{ order: position < 0 ? 999 : 10 + position }}
      open={open}
      hidden={hidden}
    >
      <summary
        onClick={(event) => {
          if (!context) return;
          event.preventDefault();
          context.onToggle(id, !open, event.altKey);
        }}
      >
        {title}
      </summary>
      {typeof children === "function" ? children(open && !hidden) : children}
    </details>
  );
}
