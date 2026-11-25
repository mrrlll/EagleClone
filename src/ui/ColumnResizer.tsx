import { useRef } from "react";
import type { ExplorerPosition } from "../generated/ExplorerPosition";
import { usePreferences } from "../store";

const panels = {
  left: {
    selector: ".sidebar",
    key: "leftWidth",
    min: 160,
    max: 400,
    initial: 220,
  },
  right: {
    selector: ".inspector",
    key: "rightWidth",
    min: 220,
    max: 450,
    initial: 290,
  },
  explorer: {
    selector: ".explorer-group",
    key: "explorerShare",
    min: 20,
    max: 80,
    initial: 40,
  },
  panes: {
    selector: ".explorer-slot",
    key: null,
    min: 20,
    max: 80,
    initial: 50,
  },
  pdf: {
    selector: ".pdf-panel",
    key: null,
    min: 160,
    max: 360,
    initial: 230,
  },
} as const;

export function ColumnResizer(
  props:
    | { side: "left" | "right" }
    | { side: "explorer"; position: ExplorerPosition }
    | { side: "pdf"; width: number; onWidthChange: (width: number) => void }
    | {
        side: "panes";
        direction: "row" | "column";
        share: number;
        onShareChange: (share: number) => void;
      },
) {
  const { side } = props;
  const { selector, key, min, max, initial } = panels[side];
  const preference = usePreferences((s) => (key ? s[key] : 0));
  const saved =
    props.side === "panes"
      ? props.share
      : props.side === "pdf"
        ? props.width
        : preference;
  const position =
    props.side === "explorer"
      ? props.position
      : props.side === "panes"
        ? props.direction === "column"
          ? "top"
          : "left"
        : side === "pdf"
          ? "left"
          : side;
  const horizontal = position === "top" || position === "bottom";
  const direction = position === "left" || position === "top" ? 1 : -1;
  const split = side === "explorer" || side === "panes";
  const drag = useRef<{
    start: number;
    size: number;
    unitsPerPixel: number;
    current: number;
    saved: number;
    root: HTMLElement;
  } | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const persist = (value: number) => {
    if (props.side === "panes") props.onShareChange(value);
    else if (props.side === "pdf") props.onWidthChange(value);
    else if (key) usePreferences.getState().set({ [key]: value });
  };
  const render = (root: HTMLElement, value: number) => {
    if (side === "panes") {
      root.style.setProperty("--pane-first", `${value}fr`);
      root.style.setProperty("--pane-second", `${100 - value}fr`);
    } else if (split) {
      root.style.setProperty("--explorer-fr", `${value}fr`);
      root.style.setProperty("--reader-fr", `${100 - value}fr`);
    } else {
      const variable =
        side === "pdf"
          ? "--pdf-panel-width"
          : side === "left"
            ? "--sidebar-width"
            : "--inspector-width";
      root.style.setProperty(variable, `${value}px`);
    }
  };
  return (
    <div
      className={
        side === "panes"
          ? "column-resizer explorer-split-resizer"
          : side === "explorer"
            ? "column-resizer explorer-resizer"
            : side === "pdf"
              ? "column-resizer pdf-panel-resizer"
              : "column-resizer"
      }
      role="separator"
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      aria-label={
        side === "panes"
          ? "一覧の境界"
          : split
            ? "一覧とビューアーの境界"
            : side === "pdf"
              ? "PDFパネルの幅"
              : side === "left"
                ? "左パネルの幅"
                : "右パネルの幅"
      }
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={saved}
      aria-valuetext={split ? `${Math.round(saved)}%` : undefined}
      tabIndex={0}
      onKeyDown={(e) => {
        const decrease = horizontal ? "ArrowUp" : "ArrowLeft";
        const increase = horizontal ? "ArrowDown" : "ArrowRight";
        if (e.key === decrease || e.key === increase || e.key === "Home") {
          e.preventDefault();
          persist(
            e.key === "Home"
              ? initial
              : clamp(
                  saved +
                    (e.key === increase ? 1 : -1) *
                      direction *
                      (split ? 5 : 16),
                ),
          );
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const separator = e.currentTarget;
        const root = separator.parentElement!;
        const panel = root.querySelector<HTMLElement>(`:scope > ${selector}`)!;
        const box = panel.getBoundingClientRect();
        const available = horizontal
          ? side === "panes"
            ? root.clientHeight - separator.offsetHeight
            : box.height +
              (root
                .querySelector(".inline-reader-pane")
                ?.getBoundingClientRect().height ?? 0)
          : root.clientWidth - separator.offsetWidth;
        const unitsPerPixel = split ? 100 / Math.max(1, available) : 1;
        drag.current = {
          start: horizontal ? e.clientY : e.clientX,
          size: (horizontal ? box.height : box.width) * unitsPerPixel,
          unitsPerPixel,
          saved,
          current: saved,
          root,
        };
        separator.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const state = drag.current;
        if (!state) return;
        const coordinate = horizontal ? e.clientY : e.clientX;
        state.current = clamp(
          state.size +
            (coordinate - state.start) * state.unitsPerPixel * direction,
        );
        render(state.root, state.current);
      }}
      onPointerUp={() => {
        const state = drag.current;
        drag.current = null;
        if (state) persist(state.current);
      }}
      onLostPointerCapture={() => {
        const state = drag.current;
        drag.current = null;
        if (state) render(state.root, state.saved);
      }}
    />
  );
}
