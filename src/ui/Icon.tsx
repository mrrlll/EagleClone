import type { CSSProperties } from "react";

const paths = {
  minimize: "M4 9h10",
  maximize: "M4 4h10v10H4z",
  restore: "M6 3h9v9 M3 6h9v9H3z",
  popout: "M9 3h6v6 M15 3l-7 7 M7 4H3v11h11v-4",
  close: "m4 4 10 10 M14 4 4 14",
  music: "M7 3v10a2.5 2 0 1 1-2-2V5l9-2v9a2.5 2 0 1 1-2-2V1z",
  play: "m6 3 9 6-9 6z",
  pause: "M5 3v12 M12 3v12",
  previous: "M3 3v12 M14 3 5 9l9 6z",
  next: "M15 3v12 M4 3l9 6-9 6z",
  volume: "M2 7h3l4-4v12l-4-4H2z M12 6a5 5 0 0 1 0 6 M14 3a8 8 0 0 1 0 12",
  volumeLow: "M2 7h3l4-4v12l-4-4H2z M12 6a5 5 0 0 1 0 6",
  volumeMute: "M2 7h3l4-4v12l-4-4H2z M12 7l4 4 M16 7l-4 4",
  repeat:
    "M3 9V7.5A2.5 2.5 0 0 1 5.5 5H15 M12.5 2.5 15 5l-2.5 2.5 M15 9v1.5a2.5 2.5 0 0 1-2.5 2.5H3 M5.5 15.5 3 13l2.5-2.5",
  repeatOne:
    "M3 9V7.5A2.5 2.5 0 0 1 5.5 5H15 M12.5 2.5 15 5l-2.5 2.5 M15 9v1.5a2.5 2.5 0 0 1-2.5 2.5H3 M5.5 15.5 3 13l2.5-2.5 M8.2 8.4 9.3 7.6v3.6",
  autoplay: "M2 4h11 M2 8.5h11 M2 13h5 M10 11v5l4-2.5z",
  copy: "M6 2h10v10 M2 6h10v10H2z",
  cut: "M3 13a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M11 13a2 2 0 1 0 4 0a2 2 0 1 0-4 0 M6.5 11.5 13 2 M11.5 11.5 5 2",
  paste: "M6 3H4v13h10V3h-2 M6 2h6v3H6z M7 9h4 M7 12h4",
  bookmark: "M5 2h8v14l-4-3-4 3z",
  edit: "m3 12 8-8 3 3-8 8-4 1z M10 5l3 3",
  trash: "M2 4h14 M6 4V2h6v2 M4 4l1 12h8l1-12 M7 7v6 M11 7v6",
  library: "M3 3h4v4H3z M11 3h4v4h-4z M3 11h4v4H3z M11 11h4v4h-4z",
  tag: "M2 3h7l7 7-6 6-8-8z M5 6h.01",
  missing: "M6 5H3v8h4 M12 5h3v8h-3 M8 3l2 12",
  refresh: "M15 7a6 6 0 1 0 0 5 M15 2v5h-5",
  rotateLeft: "M3 7a6 6 0 1 1 0 5 M3 2v5h5",
  folder: "M2 5V3h5l2 2h7v10H2z",
  collection: "M3 4h12v12H3z M6 1h9 M6 8h6 M6 12h4",
  search: "M11.5 11.5 16 16 M13 7.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0",
  plus: "M9 3v12 M3 9h12",
  minus: "M3 9h12",
  down: "m3 7 6 6 6-6",
  back: "m11 3-6 6 6 6",
  up: "m3 11 6-6 6 6",
  filter: "M2 3h14l-5.5 6v5l-3 2V9z",
  chevron: "m6 3 6 6-6 6",
  grid: "M2 2h6v6H2z M11 2h6v6h-6z M2 11h6v6H2z M11 11h6v6h-6z",
  masonry: "M2 2h6v9H2z M11 2h6v5h-6z M2 14h6v3H2z M11 10h6v7h-6z",
  list: "M2 4h2 M7 4h10 M2 9h2 M7 9h10 M2 14h2 M7 14h10",
  more: "M4 9h.01 M9 9h.01 M14 9h.01",
  sliders: "M2 5h5 M11 5h6 M2 13h9 M15 13h2 M7 2v6 M11 10v6",
  settings: "M3 4h12 M3 9h12 M3 14h12 M6 2v4 M12 7v4 M7 12v4",
  star: "m9 1.5 2.3 4.8 5.3.8-3.8 3.7.9 5.2L9 13.5l-4.7 2.5.9-5.2L1.4 7.1l5.3-.8z",
  clock: "M16 9A7 7 0 1 1 2 9a7 7 0 0 1 14 0 M9 5v4l3 2",
  shuffle:
    "M2 5h3l7 8h4 M2 13h3l2-2.3 M10.5 7.3 12 5h4 M14 3l2 2-2 2 M14 11l2 2-2 2",
  check: "m3.5 9.5 3.5 3.5 7.5-8",
  sparkle:
    "M9 2.5c.6 3.4 3.1 5.9 6.5 6.5-3.4.6-5.9 3.1-6.5 6.5C8.4 12.1 5.9 9.6 2.5 9 5.9 8.4 8.4 5.9 9 2.5z",
  puzzle:
    "M3 5.5h3.2a1.8 1.8 0 1 1 3.6 0H13v3.2a1.8 1.8 0 1 1 0 3.6V15.5H9.8a1.8 1.8 0 1 0-3.6 0H3z",
  pin: "M6.5 2h5l-.7 4.5 2.7 3H4.5l2.7-3z M9 9.5V16",
  download: "M9 2v9 M5 7.5 9 11.5l4-4 M3 15.5h12",
  html: "M4 1.5h7l3 3v12H4z M11 1.5V5h3 M7.5 8 6 10l1.5 2 M10.5 8l1.5 2-1.5 2",
  code: "m6 5-4 4 4 4 M12 5l4 4-4 4 M10.5 3l-3 12",
  menu: "M3 5h12 M3 9h12 M3 13h12",
  sidebar: "M2 3h14v12H2z M7 3v12",
  inspector: "M2 3h14v12H2z M11 3v12",
  mouse: "M5 6a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0z M9 2v4",
  eye: "M1.5 9S4 4 9 4s7.5 5 7.5 5S14 14 9 14 1.5 9 1.5 9z M9 7a2 2 0 1 0 0 4 2 2 0 1 0 0-4",
  camera: "M2 5h3l1.5-2h5L13 5h3v9H2z M9 7a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5",
  keyboard:
    "M1.5 4.5h15v9h-15z M4 7.5h.01 M7 7.5h.01 M10 7.5h.01 M13 7.5h.01 M5.5 10.5h7",
  bell: "M4.5 12V8a4.5 4.5 0 0 1 9 0v4l1.5 2h-12z M7.5 16h3",
  globe:
    "M9 1.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 1 0 0-15 M1.5 9h15 M9 1.5c-3 3.5-3 11.5 0 15 M9 1.5c3 3.5 3 11.5 0 15",
  info: "M9 1.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 1 0 0-15 M9 8v5 M9 5h.01",
  database:
    "M3 4c0-1.5 12-1.5 12 0v10c0 1.5-12 1.5-12 0z M3 4c0 1.5 12 1.5 12 0 M3 9c0 1.5 12 1.5 12 0",
} as const;

export function Icon({
  name,
  style,
}: {
  name: keyof typeof paths;
  style?: CSSProperties;
}) {
  return (
    <svg
      className="icon"
      width="16"
      height="16"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={style}
    >
      <path d={paths[name]} />
    </svg>
  );
}
