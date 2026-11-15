import type { CollectorCatalog } from "../../../src/generated/CollectorCatalog";
import type { CollectorFolder } from "../../../src/generated/CollectorFolder";
export type { CollectorCatalog, CollectorFolder };

/** Where a capture goes: folders (none means 「インポート」) and tags. */
export type Target = { folders: string[]; tags: string[] };

export type Settings = {
  /** The target used when nothing else is chosen. */
  target: Target;
  /** Ask for the folder and tags on every save. */
  ask: boolean;
  /** Show the drop dock while dragging an image (needs site access). */
  dock: boolean;
  /** Alt + right-click saves the image under the pointer (needs site access). */
  altClick: boolean;
  /** Batch save starts with these minimum sizes. */
  minWidth: number;
  minHeight: number;
  /** Folders used last, newest first. */
  recent: string[];
};

export const defaultSettings: Settings = {
  target: { folders: [], tags: [] },
  ask: false,
  dock: false,
  altClick: false,
  minWidth: 100,
  minHeight: 100,
  recent: [],
};

/** One image to save, as found on a page. */
export type Found = {
  url: string;
  /** Small version shown in lists (may equal `url`). */
  preview: string;
  title: string;
  width: number;
  height: number;
};

export type ScreenshotMode = "visible" | "area" | "element" | "full";

/** A part of the page in CSS pixels, relative to the document. */
export type Region = { x: number; y: number; width: number; height: number };

/** Messages from the popup, options page and content script to the worker. */
export type Command =
  | { type: "status" }
  | { type: "catalog"; refresh?: boolean }
  | { type: "retry"; id: string }
  | { type: "retry-all" }
  | { type: "discard"; id: string }
  | {
      type: "save";
      items: { url: string; title?: string }[];
      target?: Target;
      pageUrl?: string;
      pageTitle?: string;
      tabId?: number;
    }
  | { type: "start"; mode: ScreenshotMode | "batch"; tabId: number }
  | {
      type: "shoot";
      region: Region | null;
      target?: Target;
    }
  | { type: "page-access"; enable: boolean };

/** Messages from the worker to the content script. */
export type PageCommand =
  | { type: "batch"; settings: Settings; catalog: CollectorCatalog }
  | {
      type: "screenshot";
      mode: ScreenshotMode;
      ask: boolean;
      settings: Settings;
      catalog: CollectorCatalog;
    }
  | {
      type: "choose";
      items: { url: string; title?: string }[];
      settings: Settings;
      catalog: CollectorCatalog;
    }
  | { type: "notice"; text: string; error?: boolean }
  | { type: "scroll"; y: number }
  | { type: "metrics" }
  | { type: "hide-fixed"; hide: boolean }
  /** Hides our own toasts and panels while the tab is captured. */
  | { type: "quiet"; hide: boolean }
  | { type: "page-settings"; settings: Settings; catalog: CollectorCatalog };

export type PageMetrics = {
  width: number;
  height: number;
  /** What the page shows, without scrollbars. */
  viewportWidth: number;
  viewportHeight: number;
  /** The whole window width (scrollbar included), as a capture is. */
  windowWidth?: number;
  scrollX: number;
  scrollY: number;
};
