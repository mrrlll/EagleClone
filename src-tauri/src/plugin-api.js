// The API for plugin pages: <script src="/_api/eagleclone.js"></script>
// makes `eagleclone` available. In a plugin window it talks to the app
// directly; in an inspector or viewer panel (a frame in the main window) the
// main window passes the requests on.
(() => {
  if (window.eagleclone) return;
  const framed = window.parent !== window;
  const pending = new Map();
  let serial = 0;
  const listeners = new Map();

  function call(name, args) {
    if (!framed) {
      // The app's errors arrive as { code, message }: plugins get an Error.
      return window.__TAURI_INTERNALS__
        .invoke("plugin_call", { call: name, args: args ?? null })
        .catch((error) => {
          throw new Error(error?.message ?? String(error));
        });
    }
    const id = ++serial;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      window.parent.postMessage(
        { eagleclone: "call", id, call: name, args: args ?? null },
        "*",
      );
    });
  }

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

  if (framed) {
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
  }

  const media =
    framed || location.protocol === "http:"
      ? "http://media.localhost/"
      : "media://localhost/";

  const api = {
    /** The selected file ids and the plugin's id. */
    context: () => call("context"),
    items: {
      selected: () => call("items.selected"),
      get: (ids) => call("items.get", { ids }),
      /** Same request as the library's search (filter, sort, offset). */
      search: (request = {}) => call("items.search", { request }),
      /** patch: { name?, tags? (array or "a,b"), note?, rating? } */
      update: (id, patch) => call("items.update", { id, patch }),
      fileUrl: (id) => media + encodeURIComponent(id),
      thumbnailUrl: (id) => media + encodeURIComponent(id) + "?animate=0",
    },
    tags: { list: () => call("tags.list") },
    collections: { list: () => call("collections.list") },
    ui: {
      notify: (text) => call("ui.notify", { text: String(text) }),
      open: (id) => call("ui.open", { id }),
      select: (ids) => call("ui.select", { ids }),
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
      /** "run" | "selectionChanged" */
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
