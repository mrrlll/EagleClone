import assert from "node:assert/strict";

export async function htmlPlacement(
  app,
  assetId,
  { visible = true, x = 15, y = 15 } = {},
) {
  let observed;
  await app.browser.waitUntil(
    async () => {
      const bounds = await app.browser.execute(() => {
        const surface = document.querySelector(".html-reader-surface");
        if (!surface) return null;
        const rect = surface.getBoundingClientRect();
        return [rect.x, rect.y, rect.width, rect.height].map((value) =>
          Math.round(value * devicePixelRatio),
        );
      });
      if (!bounds) return false;
      const result = await app.ipc("html_preview", {
        assetId,
        operation: "placement",
        options: { x, y },
      });
      observed = result.metrics;
      if (!visible) return !observed.visible && !observed.hit;
      if (!observed.visible || !observed.hit || observed.parent !== result.host)
        return false;
      return [observed.x, observed.y, observed.width, observed.height].every(
        (value, i) => Math.abs(value - bounds[i]) <= 2,
      );
    },
    {
      timeout: 45_000,
      timeoutMsg: "The native guest must match the visible reader surface",
    },
  );
  assert.ok(observed.child);
  return observed;
}
