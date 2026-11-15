// Runs in web pages: the panels for batch save, choosing a folder, selecting
// an area or element to capture, and (when allowed) the drag dock and
// Alt + right-click. Injected on demand, or always when site access is on.
// Everything is drawn in a closed shadow root so the page cannot restyle it.
import css from "./ui.css?inline";
import {
  absolute,
  backgroundUrls,
  bestSource,
  dedupe,
  formats,
  looksLikeImage,
  originalAttributes,
  passes,
  type Format,
  type ImageFacts,
} from "./shared/images";
import { h, targetPicker } from "./shared/picker";
import { folderPath, loadSettings } from "./shared/store";
import type {
  Command,
  CollectorCatalog,
  Found,
  PageCommand,
  PageMetrics,
  Region,
  ScreenshotMode,
  Settings,
  Target,
} from "./shared/types";

declare global {
  interface Window {
    __eagleclone?: true;
  }
}

if (!window.__eagleclone) {
  window.__eagleclone = true;
  main();
}

function main() {
  let shadow: ShadowRoot | null = null;
  let layer: HTMLElement;
  let settings: Settings | null = null;
  let catalog: CollectorCatalog = { folders: [], tags: [] };

  function ui() {
    if (!shadow) {
      const host = document.createElement("eagleclone-ui");
      host.style.cssText =
        "all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647;";
      // Closed, so page scripts cannot read folder names or press our buttons.
      // The end-to-end test build opens it to drive the panels.
      const test = chrome.runtime.getManifest().version_name === "e2e";
      shadow = host.attachShadow({ mode: test ? "open" : "closed" });
      const style = document.createElement("style");
      style.textContent = css;
      layer = h("div", { className: "ec-root" });
      shadow.append(style, layer);
      (document.body ?? document.documentElement).append(host);
    }
    // Something on the page may have removed it.
    if (!shadow.host.isConnected)
      (document.body ?? document.documentElement).append(shadow.host);
    return layer;
  }
  const isOurs = (node: unknown) => !!shadow && node === shadow.host;

  async function request<T>(command: Command): Promise<T> {
    const reply = (await chrome.runtime.sendMessage(command)) as
      { value: T } | { error: string } | undefined;
    if (!reply) throw Error("拡張機能から応答がありません。");
    if ("error" in reply) throw Error(reply.error.replace(/^Error: /, ""));
    return reply.value;
  }

  // --- Notices -------------------------------------------------------------
  let toast: HTMLElement | null = null;
  let toastTimer = 0;
  function notice(text: string, error = false) {
    toast?.remove();
    toast = h("div", {
      className: "ec-toast" + (error ? " ec-error" : ""),
      textContent: text,
    });
    toast.setAttribute("role", error ? "alert" : "status");
    ui().append(toast);
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast?.remove(), error ? 6000 : 3500);
  }
  /** Lets the page repaint without our panels before a capture. */
  const repainted = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() =>
        requestAnimationFrame(() => setTimeout(resolve, 30)),
      ),
    );

  // --- Finding images ------------------------------------------------------
  function facts(image: HTMLImageElement): ImageFacts {
    const attributes: Record<string, string> = {};
    for (const name of originalAttributes) {
      const value = image.getAttribute(name);
      if (value) attributes[name] = value;
    }
    const picture =
      image.parentElement?.tagName === "PICTURE" ? image.parentElement : null;
    return {
      currentSrc: image.currentSrc,
      src: image.getAttribute("src") ? image.src : "",
      srcset: image.getAttribute("srcset"),
      sources: picture
        ? [...picture.querySelectorAll("source")]
            .map((s) => s.getAttribute("srcset") ?? "")
            .filter(Boolean)
        : [],
      attributes,
      link: image.closest("a")?.getAttribute("href") ?? null,
    };
  }
  function fromImage(image: HTMLImageElement): Found | null {
    const url = bestSource(facts(image), location.href);
    if (!url) return null;
    const preview = image.currentSrc || image.src || url;
    const same = url === preview;
    return {
      url,
      preview,
      title: image.alt || image.title || "",
      width: same ? image.naturalWidth : 0,
      height: same ? image.naturalHeight : 0,
    };
  }
  /** The image at a point: an `<img>`, a CSS background, or a video poster. */
  function imageAt(x: number, y: number): Found | null {
    for (const element of document.elementsFromPoint(x, y)) {
      if (isOurs(element)) continue;
      const found = imageOf(element);
      if (found) return found;
    }
    return null;
  }
  function imageOf(element: Element): Found | null {
    if (element instanceof HTMLImageElement) return fromImage(element);
    if (element instanceof HTMLVideoElement && element.poster)
      return {
        url: element.poster,
        preview: element.poster,
        title: "",
        width: 0,
        height: 0,
      };
    if (element instanceof HTMLAnchorElement) {
      const url = absolute(element.getAttribute("href"), location.href);
      if (url && looksLikeImage(url))
        return {
          url,
          preview: url,
          title: element.textContent?.trim() ?? "",
          width: 0,
          height: 0,
        };
    }
    const background = backgroundUrls(
      getComputedStyle(element).backgroundImage,
      location.href,
    )[0];
    if (background)
      return {
        url: background,
        preview: background,
        title: "",
        width: 0,
        height: 0,
      };
    return null;
  }
  /** Every image the page offers, largest versions preferred. */
  function collect(): Found[] {
    const out: Found[] = [];
    for (const image of document.images) {
      const found = fromImage(image);
      if (found) out.push(found);
    }
    for (const source of document.querySelectorAll("video[poster]")) {
      const url = absolute(source.getAttribute("poster"), location.href);
      if (url) out.push({ url, preview: url, title: "", width: 0, height: 0 });
    }
    for (const link of document.querySelectorAll("a[href]")) {
      if (link.querySelector("img")) continue;
      const url = absolute(link.getAttribute("href"), location.href);
      if (url && looksLikeImage(url))
        out.push({
          url,
          preview: url,
          title: link.textContent?.trim() ?? "",
          width: 0,
          height: 0,
        });
    }
    for (const meta of document.querySelectorAll(
      'meta[property="og:image"], meta[name="twitter:image"]',
    )) {
      const url = absolute(meta.getAttribute("content"), location.href);
      if (url)
        out.push({
          url,
          preview: url,
          title: document.title,
          width: 0,
          height: 0,
        });
    }
    let scanned = 0;
    for (const element of document.body?.querySelectorAll("*") ?? []) {
      if (++scanned > 6000) break;
      if (element instanceof HTMLImageElement) continue;
      const css = getComputedStyle(element).backgroundImage;
      if (css === "none") continue;
      for (const url of backgroundUrls(css, location.href))
        if (!url.startsWith("data:image/svg"))
          out.push({ url, preview: url, title: "", width: 0, height: 0 });
    }
    return dedupe(out).slice(0, 1000);
  }

  // --- Choosing a folder ---------------------------------------------------
  function choose(options: {
    title: string;
    preview?: string;
    action: string;
  }): Promise<Target | null> {
    return new Promise((resolve) => {
      const current = settings!;
      const picker = targetPicker({
        catalog,
        value: current.target,
        recent: current.recent,
      });
      const cancel = h("button", { type: "button", textContent: "キャンセル" });
      const save = h("button", {
        type: "button",
        className: "ec-primary",
        textContent: options.action,
      });
      const panel = h(
        "div",
        { className: "ec-panel" },
        h("h2", { textContent: options.title }),
        options.preview
          ? h("img", { className: "ec-preview", src: options.preview, alt: "" })
          : "",
        picker.root,
        h("div", { className: "ec-actions" }, cancel, save),
      );
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", options.title);
      const back = h("div", { className: "ec-layer" }, panel);
      const done = (value: Target | null) => {
        back.remove();
        window.removeEventListener("keydown", keys, true);
        resolve(value);
      };
      const keys = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          done(null);
        }
      };
      window.addEventListener("keydown", keys, true);
      back.addEventListener("mousedown", (event) => {
        if (event.target === back) done(null);
      });
      cancel.onclick = () => done(null);
      save.onclick = () => done(picker.value());
      ui().append(back);
      save.focus();
    });
  }
  async function saveFound(items: Found[], target?: Target) {
    try {
      await request({
        type: "save",
        items: items.map((i) => ({ url: i.url, title: i.title })),
        target,
      });
    } catch (error) {
      notice(String(error).replace(/^Error: /, ""), true);
    }
  }

  // --- Batch save ----------------------------------------------------------
  let batchOpen: HTMLElement | null = null;
  function batch() {
    batchOpen?.remove();
    const current = settings!;
    const items = collect();
    const selected = new Set<string>();
    const filter = {
      minWidth: current.minWidth,
      minHeight: current.minHeight,
      formats: new Set<Format>(formats),
    };
    const number = (label: string, value: number, set: (n: number) => void) => {
      const input = h("input", {
        type: "number",
        min: "0",
        step: "50",
        value: String(value),
      });
      input.setAttribute("aria-label", label);
      input.oninput = () => {
        set(Math.max(0, Number(input.value) || 0));
        render();
      };
      return h("label", {}, label, input);
    };
    const formatChecks = formats.map((format) => {
      const check = h("input", { type: "checkbox", checked: true });
      check.onchange = () => {
        if (check.checked) filter.formats.add(format);
        else filter.formats.delete(format);
        render();
      };
      return h(
        "label",
        {},
        check,
        format === "other" ? "その他" : format.toUpperCase(),
      );
    });
    const counter = h("span", { className: "ec-muted" });
    const all = h("button", {
      type: "button",
      textContent: "表示中をすべて選ぶ",
    });
    const none = h("button", { type: "button", textContent: "選択を外す" });
    const close = h("button", { type: "button", textContent: "閉じる" });
    const grid = h("div", { className: "ec-grid" });
    grid.setAttribute("aria-label", "ページ内の画像");
    const picker = targetPicker({
      catalog,
      value: current.target,
      recent: current.recent,
    });
    const save = h("button", { type: "button", className: "ec-primary" });
    const root = h(
      "div",
      { className: "ec-batch" },
      h(
        "div",
        { className: "ec-batch-head" },
        h("h2", { textContent: "このページの画像を一括保存" }),
        number("最小の幅", filter.minWidth, (n) => (filter.minWidth = n)),
        number("最小の高さ", filter.minHeight, (n) => (filter.minHeight = n)),
        ...formatChecks,
        h("span", { className: "ec-spacer" }),
        counter,
        all,
        none,
        close,
      ),
      grid,
      h(
        "div",
        { className: "ec-side" },
        picker.root,
        h("div", { className: "ec-actions" }, save),
      ),
    );
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-label", "一括保存");
    const tiles = new Map<string, HTMLButtonElement>();
    const sizeLabel = (item: Found) =>
      item.width ? `${item.width} × ${item.height}` : "サイズ確認中…";
    for (const item of items) {
      const image = h("img", { src: item.preview, alt: "", loading: "lazy" });
      const label = h("small", { textContent: sizeLabel(item) });
      const tile = h(
        "button",
        { type: "button", className: "ec-item", title: item.url },
        h("span", { className: "ec-check", textContent: "✓" }),
        image,
        label,
      );
      tile.dataset.url = item.url;
      tile.onclick = () => {
        if (selected.has(item.url)) selected.delete(item.url);
        else selected.add(item.url);
        render();
      };
      tiles.set(item.url, tile);
      if (!item.width) {
        // Learn the real size of the (possibly larger) original.
        const probe = new Image();
        probe.onload = () => {
          item.width = probe.naturalWidth;
          item.height = probe.naturalHeight;
          label.textContent = sizeLabel(item);
          render();
        };
        probe.onerror = () => {
          label.textContent = "サイズ不明";
        };
        probe.src = item.url;
      }
    }
    function visibleItems() {
      return items.filter((item) => passes(item, filter));
    }
    function render() {
      const shown = visibleItems();
      const shownSet = new Set(shown.map((i) => i.url));
      for (const url of [...selected])
        if (!shownSet.has(url)) selected.delete(url);
      grid.replaceChildren(
        ...shown.map((item) => {
          const tile = tiles.get(item.url)!;
          tile.setAttribute("aria-pressed", String(selected.has(item.url)));
          return tile;
        }),
      );
      if (!shown.length)
        grid.append(
          h("p", {
            className: "ec-muted",
            textContent: items.length
              ? "条件に合う画像はありません。最小の大きさを小さくしてください"
              : "このページに保存できる画像はありません",
          }),
        );
      counter.textContent = `${shown.length} / ${items.length} 件を表示`;
      save.textContent = selected.size
        ? `${selected.size} 件を保存`
        : "画像を選んでください";
      save.disabled = !selected.size;
    }
    const finish = () => {
      root.remove();
      batchOpen = null;
      window.removeEventListener("keydown", keys, true);
    };
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        finish();
      }
    };
    window.addEventListener("keydown", keys, true);
    all.onclick = () => {
      for (const item of visibleItems()) selected.add(item.url);
      render();
    };
    none.onclick = () => {
      selected.clear();
      render();
    };
    close.onclick = finish;
    save.onclick = async () => {
      const chosen = items.filter((i) => selected.has(i.url));
      save.disabled = true;
      save.textContent = "保存中…";
      const target = picker.value();
      finish();
      await saveFound(chosen, target);
    };
    render();
    ui().append(root);
    batchOpen = root;
    close.focus();
  }

  // --- Screenshots ---------------------------------------------------------
  function metrics(): PageMetrics {
    const doc = document.documentElement;
    // clientWidth/Height leave out the scrollbars, which a capture shows.
    return {
      width: Math.max(
        doc.scrollWidth,
        document.body?.scrollWidth ?? 0,
        doc.clientWidth,
      ),
      height: Math.max(
        doc.scrollHeight,
        document.body?.scrollHeight ?? 0,
        doc.clientHeight,
      ),
      viewportWidth: doc.clientWidth || innerWidth,
      viewportHeight: doc.clientHeight || innerHeight,
      windowWidth: innerWidth,
      scrollX,
      scrollY,
    };
  }
  const hidden = new Map<HTMLElement, string>();
  function hideFixed(hide: boolean) {
    if (!hide) {
      for (const [element, value] of hidden) element.style.visibility = value;
      hidden.clear();
      return;
    }
    let scanned = 0;
    for (const element of document.querySelectorAll<HTMLElement>("body *")) {
      if (++scanned > 8000) break;
      if (isOurs(element)) continue;
      const position = getComputedStyle(element).position;
      if (position === "fixed" || position === "sticky") {
        hidden.set(element, element.style.visibility);
        element.style.visibility = "hidden";
      }
    }
  }
  function selectArea(): Promise<Region | null> {
    return new Promise((resolve) => {
      const cover = h("div", { className: "ec-select" });
      const hint = h("div", {
        className: "ec-hint",
        textContent: "ドラッグして範囲を選んでください（Esc でやめる）",
      });
      const box = h("div", { className: "ec-box" });
      box.hidden = true;
      let start: { x: number; y: number } | null = null;
      const done = (value: Region | null) => {
        cover.remove();
        hint.remove();
        box.remove();
        window.removeEventListener("keydown", keys, true);
        resolve(value);
      };
      const keys = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          done(null);
        }
      };
      const rect = (event: MouseEvent) => ({
        left: Math.min(start!.x, event.clientX),
        top: Math.min(start!.y, event.clientY),
        width: Math.abs(event.clientX - start!.x),
        height: Math.abs(event.clientY - start!.y),
      });
      cover.addEventListener("mousedown", (event) => {
        event.preventDefault();
        start = { x: event.clientX, y: event.clientY };
      });
      cover.addEventListener("mousemove", (event) => {
        if (!start) return;
        const r = rect(event);
        Object.assign(box.style, {
          left: r.left + "px",
          top: r.top + "px",
          width: r.width + "px",
          height: r.height + "px",
        });
        box.hidden = false;
      });
      cover.addEventListener("mouseup", (event) => {
        if (!start) return;
        const r = rect(event);
        if (r.width < 4 || r.height < 4) {
          start = null;
          box.hidden = true;
          return;
        }
        done({
          x: r.left + scrollX,
          y: r.top + scrollY,
          width: r.width,
          height: r.height,
        });
      });
      window.addEventListener("keydown", keys, true);
      ui().append(cover, box, hint);
    });
  }
  function selectElement(): Promise<Region | null> {
    return new Promise((resolve) => {
      const hint = h("div", {
        className: "ec-hint",
        textContent:
          "撮る要素をクリックしてください（↑で親の要素、Esc でやめる）",
      });
      const box = h("div", { className: "ec-box" });
      box.hidden = true;
      let current: Element | null = null;
      const show = (element: Element | null) => {
        current = element;
        if (!element) {
          box.hidden = true;
          return;
        }
        const r = element.getBoundingClientRect();
        Object.assign(box.style, {
          left: r.left + "px",
          top: r.top + "px",
          width: r.width + "px",
          height: r.height + "px",
        });
        box.hidden = false;
      };
      const move = (event: MouseEvent) => {
        const element = document
          .elementsFromPoint(event.clientX, event.clientY)
          .find((e) => !isOurs(e) && e !== document.documentElement);
        show(element ?? null);
      };
      const stop = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };
      const click = (event: MouseEvent) => {
        stop(event);
        if (!current) return;
        const r = current.getBoundingClientRect();
        done({
          x: r.left + scrollX,
          y: r.top + scrollY,
          width: r.width,
          height: r.height,
        });
      };
      const keys = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          stop(event);
          done(null);
        } else if (event.key === "ArrowUp" && current?.parentElement) {
          stop(event);
          if (current.parentElement !== document.documentElement)
            show(current.parentElement);
        }
      };
      const done = (value: Region | null) => {
        hint.remove();
        box.remove();
        window.removeEventListener("mousemove", move, true);
        window.removeEventListener("click", click, true);
        window.removeEventListener("mousedown", stop, true);
        window.removeEventListener("mouseup", stop, true);
        window.removeEventListener("keydown", keys, true);
        resolve(value);
      };
      window.addEventListener("mousemove", move, true);
      window.addEventListener("click", click, true);
      window.addEventListener("mousedown", stop, true);
      window.addEventListener("mouseup", stop, true);
      window.addEventListener("keydown", keys, true);
      ui().append(box, hint);
    });
  }
  async function screenshot(mode: ScreenshotMode, ask: boolean) {
    let region: Region | null = null;
    if (mode === "area") region = await selectArea();
    else if (mode === "element") region = await selectElement();
    else if (mode === "full") {
      const m = metrics();
      region = { x: 0, y: 0, width: m.width, height: m.height };
    }
    if (mode !== "visible" && mode !== "full" && !region) return;
    let target: Target | undefined;
    if (ask) {
      const chosen = await choose({
        title: "スクリーンショットの保存先",
        action: "撮影して保存",
      });
      if (!chosen) return;
      target = chosen;
    }
    await repainted();
    try {
      await request({ type: "shoot", region, target });
    } catch {
      // The worker shows its own notice.
    }
  }

  // --- Drag dock and Alt + right-click --------------------------------------
  let dragged: Found | null = null;
  let dock: HTMLElement | null = null;
  function showDock(item: Found) {
    dock?.remove();
    const current = settings!;
    const known = new Set(catalog.folders.map((f) => f.id));
    const zone = (label: string, sub: string, target: Target | "choose") => {
      const element = h(
        "div",
        { className: "ec-zone" },
        label,
        h("small", { textContent: sub }),
      );
      element.addEventListener("dragenter", (event) => {
        event.preventDefault();
        element.classList.add("ec-over");
      });
      element.addEventListener("dragover", (event) => {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      });
      element.addEventListener("dragleave", () =>
        element.classList.remove("ec-over"),
      );
      element.addEventListener("drop", (event) => {
        event.preventDefault();
        event.stopPropagation();
        hideDock();
        void (async () => {
          const chosen =
            target === "choose"
              ? await choose({
                  title: "保存先を選ぶ",
                  preview: item.preview,
                  action: "保存",
                })
              : target;
          if (chosen) await saveFound([item], chosen);
        })();
      });
      return element;
    };
    dock = h(
      "div",
      { className: "ec-dock" },
      zone("インポート", "フォルダなし", {
        folders: [],
        tags: current.target.tags,
      }),
      ...current.recent
        .filter((id) => known.has(id))
        .slice(0, 4)
        .map((id) =>
          zone(
            catalog.folders.find((f) => f.id === id)!.name,
            folderPath(id, catalog.folders),
            { folders: [id], tags: current.target.tags },
          ),
        ),
      zone("フォルダを選ぶ…", "ドロップ後に選択", "choose"),
    );
    dock.setAttribute("aria-label", "EagleClone に保存");
    ui().append(dock);
  }
  function hideDock() {
    dock?.remove();
    dock = null;
  }
  async function refreshPageSettings() {
    settings = await loadSettings();
    const data = (await chrome.storage.local.get("catalog")) as {
      catalog?: { data: CollectorCatalog };
    };
    if (data.catalog) catalog = data.catalog.data;
  }
  window.addEventListener(
    "dragstart",
    (event) => {
      if (!settings?.dock || !(event.target instanceof Element)) return;
      const element = event.target;
      dragged =
        element.closest("img") instanceof HTMLImageElement
          ? fromImage(element.closest("img")!)
          : element.closest("a")
            ? imageOf(element.closest("a")!)
            : imageOf(element);
      if (dragged) showDock(dragged);
    },
    true,
  );
  window.addEventListener("dragend", () => setTimeout(hideDock, 50), true);
  window.addEventListener(
    "contextmenu",
    (event) => {
      if (!settings?.altClick || !event.altKey) return;
      const item = imageAt(event.clientX, event.clientY);
      if (!item) return;
      // Sites that block the menu never see this click.
      event.preventDefault();
      event.stopImmediatePropagation();
      void (async () => {
        const chosen = settings!.ask
          ? await choose({
              title: "保存先を選ぶ",
              preview: item.preview,
              action: "保存",
            })
          : settings!.target;
        if (chosen) await saveFound([item], chosen);
      })();
    },
    true,
  );
  void refreshPageSettings();
  chrome.storage.onChanged.addListener((change, area) => {
    if (area === "local" && (change.settings || change.catalog))
      void refreshPageSettings();
  });

  // --- Requests from the worker ---------------------------------------------
  chrome.runtime.onMessage.addListener(
    (
      message: PageCommand | { type: "ping" } | { type: "best"; url: string },
      sender,
      respond,
    ) => {
      if (sender.id !== chrome.runtime.id) return;
      const take = (from: {
        settings: Settings;
        catalog: CollectorCatalog;
      }) => {
        settings = from.settings;
        catalog = from.catalog;
      };
      switch (message.type) {
        case "ping":
          respond("pong");
          return;
        case "best": {
          const image = [...document.images].find(
            (i) => i.currentSrc === message.url || i.src === message.url,
          );
          respond(image ? (fromImage(image)?.url ?? message.url) : message.url);
          return;
        }
        case "notice":
          notice(message.text, message.error);
          respond(true);
          return;
        case "metrics":
          respond(metrics());
          return;
        case "scroll":
          window.scrollTo({
            left: scrollX,
            top: message.y,
            behavior: "instant",
          });
          void repainted().then(() => respond({ x: scrollX, y: scrollY }));
          return true;
        case "quiet":
          if (shadow)
            (shadow.host as HTMLElement).style.visibility = message.hide
              ? "hidden"
              : "";
          respond(true);
          return;
        case "hide-fixed":
          hideFixed(message.hide);
          respond(true);
          return;
        case "batch":
          take(message);
          batch();
          respond(true);
          return;
        case "screenshot":
          take(message);
          respond(true);
          void screenshot(message.mode, message.ask);
          return;
        case "choose":
          take(message);
          respond(true);
          void (async () => {
            const chosen = await choose({
              title:
                message.items.length > 1
                  ? `${message.items.length}件の保存先`
                  : "保存先を選ぶ",
              preview:
                message.items.length === 1 ? message.items[0].url : undefined,
              action: "保存",
            });
            if (chosen)
              await saveFound(
                message.items.map((i) => ({
                  url: i.url,
                  preview: i.url,
                  title: i.title ?? "",
                  width: 0,
                  height: 0,
                })),
                chosen,
              );
          })();
          return;
        case "page-settings":
          take(message);
          respond(true);
          return;
      }
    },
  );
}
