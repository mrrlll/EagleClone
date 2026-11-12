// Installed before page scripts only by an explicit test-support/debug launch.
(() => {
  const state = (window.__eaglePerf = {
    startEpochMs: window.__EAGLE_START_MS,
    navigationEpochMs: performance.timeOrigin,
    ready: null,
    error: null,
    longTasks: [],
  });
  if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
    const observer = new PerformanceObserver((list) => {
      for (const task of list.getEntries()) {
        if (state.longTasks.length < 100) {
          state.longTasks.push({
            startMs: task.startTime,
            durationMs: task.duration,
          });
        }
      }
    });
    observer.observe({ type: "longtask", buffered: true });
  }
  let last = "",
    stable = 0;
  const deadline = performance.now() + 30_000;
  function check() {
    const canvas = document.querySelector(".canvas");
    const total = Number(
      document
        .querySelector("main header small")
        ?.textContent.replace(/[^0-9]/g, "") || 0,
    );
    if (canvas && total) {
      const viewport = canvas.getBoundingClientRect();
      const tiles = [...canvas.querySelectorAll(".tile")].filter((tile) => {
        const rect = tile.getBoundingClientRect();
        return (
          rect.bottom > viewport.top &&
          rect.top < viewport.bottom &&
          rect.right > viewport.left &&
          rect.left < viewport.right
        );
      });
      const signature = tiles.map((tile) => tile.dataset.assetId).join(",");
      const loaded =
        tiles.length > 0 &&
        tiles.every((tile) => {
          const img = tile.querySelector("img");
          return img && img.complete && img.naturalWidth > 0;
        });
      stable = loaded && signature === last ? stable + 1 : 0;
      last = signature;
      if (stable >= 2) {
        const epochMs = Date.now();
        state.ready = {
          epochMs,
          fromMainMs: epochMs - state.startEpochMs,
          fromNavigationMs: performance.now(),
          total,
          visibleImages: tiles.length,
          mountedTiles: canvas.querySelectorAll(".tile").length,
          width: innerWidth,
          height: innerHeight,
          dpr: devicePixelRatio,
          visibility: document.visibilityState,
          focused: document.hasFocus(),
        };
        return;
      }
    }
    if (performance.now() >= deadline) {
      state.error = {
        message: "First visible images did not become ready",
        total,
        visibility: document.visibilityState,
      };
      return;
    }
    requestAnimationFrame(check);
  }
  requestAnimationFrame(check);
})();
