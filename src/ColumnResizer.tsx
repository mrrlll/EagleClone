import { useRef } from "react";
import { usePreferences } from "./store";
export function ColumnResizer({ side }: { side: "left" | "right" }) {
  const saved = usePreferences((s) =>
    side === "left" ? s.leftWidth : s.rightWidth,
  );
  const initial = useRef<{
    x: number;
    width: number;
    root: HTMLElement;
  } | null>(null);
  const variable = `--${side === "left" ? "sidebar" : "inspector"}-width`;
  const clamp = (n: number) =>
    Math.min(
      side === "left" ? 400 : 450,
      Math.max(side === "left" ? 160 : 220, n),
    );
  const persist = (n: number) =>
    usePreferences
      .getState()
      .set(side === "left" ? { leftWidth: n } : { rightWidth: n });
  return (
    <div
      className="column-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={side === "left" ? "左パネルの幅" : "右パネルの幅"}
      aria-valuemin={side === "left" ? 160 : 220}
      aria-valuemax={side === "left" ? 400 : 450}
      aria-valuenow={saved}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          persist(
            clamp(
              saved +
                (e.key === "ArrowRight" ? 16 : -16) *
                  (side === "left" ? 1 : -1),
            ),
          );
        } else if (e.key === "Home") {
          e.preventDefault();
          persist(side === "left" ? 220 : 290);
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const root = e.currentTarget.closest(".app") as HTMLElement;
        const panel = root.querySelector(
          side === "left" ? ".sidebar" : ".inspector",
        ) as HTMLElement;
        initial.current = {
          x: e.clientX,
          width: panel.getBoundingClientRect().width,
          root,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const start = initial.current;
        if (!start) return;
        const width = clamp(
          start.width + (e.clientX - start.x) * (side === "left" ? 1 : -1),
        );
        start.root.style.setProperty(variable, `${width}px`);
      }}
      onPointerUp={(e) => {
        const start = initial.current;
        if (!start) return;
        persist(
          clamp(
            parseFloat(start.root.style.getPropertyValue(variable)) ||
              start.width,
          ),
        );
        initial.current = null;
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        const start = initial.current;
        if (start) start.root.style.setProperty(variable, `${start.width}px`);
        initial.current = null;
      }}
    />
  );
}
