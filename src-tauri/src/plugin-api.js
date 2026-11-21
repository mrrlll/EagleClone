// The API for plugin pages: <script src="/_api/eagleclone.js"></script>
// makes `eagleclone` available. Every plugin page is a frame on its plugin's
// own origin inside an outer page of the app's, which passes the requests on
// (to the app in a plugin window, to the main window in a panel).
(() => {
  if (window.eagleclone) return;
  const framed = window.parent !== window;
  const pending = new Map();
  let serial = 0;
  const listeners = new Map();

  // The app's look as the starting point (the page's own styles win): dark,
  // its colours as variables, and see-through (the outer page paints the
  // window).
  const look = document.createElement("style");
  look.textContent = `:where(:root){color-scheme:dark;--ec-bg:#1f2023;--ec-control:#2b2c2f;--ec-border:#303134;--ec-fg:#f8f9fb;--ec-fg-muted:#a1a2a5;--ec-accent:#2f8ae9;--ec-danger:#e5484d;background:transparent;color:var(--ec-fg);font:13px "Segoe UI Variable Text","Segoe UI","Yu Gothic UI",sans-serif}`;
  document.documentElement.prepend(look);

  function call(name, args) {
    if (!framed)
      return Promise.reject(
        new Error(
          "eagleclone はアプリが開いたプラグインのページでだけ使えます",
        ),
      );
    const id = ++serial;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      window.parent.postMessage(
        { eagleclone: "call", id, call: name, args: args ?? null },
        "*",
      );
    });
  }

  // Console output and uncaught errors go to the developer options' log
  // (at most 20 lines a second, so a loop cannot flood the app).
  let budget = 20;
  setInterval(() => (budget = 20), 1000);
  const text = (values) =>
    values
      .map((v) =>
        v instanceof Error
          ? v.stack || v.message
          : typeof v === "object"
            ? (() => {
                try {
                  return JSON.stringify(v);
                } catch {
                  return String(v);
                }
              })()
            : String(v),
      )
      .join(" ");
  const log = (level, values) => {
    if (budget-- <= 0) return;
    call("log", { level, text: text(values) }).catch(() => {});
  };
  for (const level of ["log", "info", "warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...values) => {
      original(...values);
      log(level, values);
    };
  }
  window.addEventListener("error", (e) => log("error", [e.error ?? e.message]));
  window.addEventListener("unhandledrejection", (e) =>
    log("error", ["Unhandled rejection:", e.reason]),
  );

  function receive(event) {
    for (const listener of listeners.get(event.type) ?? []) {
      try {
        listener(event);
      } catch (error) {
        console.error(error);
      }
    }
  }
  window.__eaglecloneReceive = receive;

  // Only the outer page (the parent) answers and sends events.
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const data = e.data;
    if (!data || typeof data !== "object") return;
    if (data.eagleclone === "result" && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if ("error" in data) reject(new Error(data.error));
      else resolve(data.value);
    } else if (data.eagleclone === "event" && data.event) {
      receive(data.event);
    }
  });

  const media =
    location.protocol === "http:"
      ? "http://media.localhost/"
      : "media://localhost/";

  const api = {
    /**
     * { plugin, selection (the first 1000 ids), count (all selected),
     *   location, theme }. location (with library.read, otherwise null) is
     * { title, view, folder, includeSubfolders, collection: { id, name },
     *   tag }.
     */
    context: () => call("context"),
    items: {
      selected: () => call("items.selected"),
      get: (ids) => call("items.get", { ids }),
      /**
       * A simple query { text, tags, formats, kinds, offset }, or the
       * library's own search request ({ filter, sort, descending, offset }).
       * Returns { items (up to 256), total }.
       */
      search: (query = {}) =>
        call(
          "items.search",
          "filter" in query || "sort" in query ? { request: query } : { query },
        ),
      /** patch: { name?, tags? (array or "a,b"), note?, rating? } */
      update: (id, patch) => call("items.update", { id, patch }),
      /**
       * The text of a text file or an SVG: { text, revision, readOnly }.
       * Needs library.read.
       */
      readText: (id) => call("items.readText", { id }),
      /**
       * Writes `text` over the original (a backup copy is kept). With the
       * `revision` from readText, a file changed meanwhile is refused.
       * Returns the new revision. Needs files.write.
       */
      writeText: (id, text, revision) =>
        call("items.writeText", { id, text, revision: revision ?? null }),
      /**
       * Draws an SVG `scale` times its size into a PNG next to it (a new
       * file, never over one) and registers it: { path, job }. Needs
       * files.write.
       */
      exportPng: (id, scale = 1) => call("items.exportPng", { id, scale }),
      /**
       * Registers files where they are (absolute paths). Returns the id of
       * the background job; "libraryChanged" follows when they are in.
       */
      add: (paths) => call("items.add", { paths: [].concat(paths) }),
      /** Need library.read. */
      fileUrl: (id) => media + encodeURIComponent(id),
      thumbnailUrl: (id) => media + encodeURIComponent(id) + "?animate=0",
    },
    tags: { list: () => call("tags.list") },
    clipboard: {
      writeText: (text) => call("clipboard.writeText", { text: String(text) }),
    },
    inspector: {
      /** Publishes plain-text rows for the currently selected file. Needs library.read. */
      setFields: (assetId, fields) =>
        call("inspector.setFields", { assetId, fields }),
    },
    collections: { list: () => call("collections.list") },
    ui: {
      notify: (text) => call("ui.notify", { text: String(text) }),
      open: (id) => call("ui.open", { id }),
      select: (ids) => call("ui.select", { ids }),
      /** Closes the format's viewer and goes back to the list. */
      closeViewer: () => call("ui.closeViewer"),
      /** Changes the height (60–800 px) of this inspector panel. */
      setPanelHeight: (px) => call("ui.setPanelHeight", { px }),
    },
    window: {
      show: () => call("window.show"),
      hide: () => call("window.hide"),
      close: () => call("window.close"),
      setSize: (width, height) => call("window.setSize", { width, height }),
    },
    storage: {
      get: () => call("storage.get"),
      set: (value) => call("storage.set", { value }),
    },
    events: {
      /** "run" | "selectionChanged" | "libraryChanged" | "locationChanged" */
      on(type, listener) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(listener);
        return () => listeners.get(type).delete(listener);
      },
    },
  };
  window.eagleclone = api;

  // Events sent before the page was ready arrive once it has loaded and its
  // own listeners are set up.
  const start = () =>
    setTimeout(() => {
      call("ready")
        .then((events) => (events ?? []).forEach(receive))
        .catch((error) => console.error(error));
    });
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
