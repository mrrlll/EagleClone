export type View = { scale: number; x: number; y: number };
export function fitScale(
  image: { width: number; height: number },
  viewport: { width: number; height: number },
) {
  if (
    image.width <= 0 ||
    image.height <= 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0
  )
    return 1;
  return Math.min(
    1,
    Math.max(1, viewport.width - 32) / image.width,
    Math.max(1, viewport.height - 32) / image.height,
  );
}
export function zoomAt(
  view: View,
  factor: number,
  cursor: { x: number; y: number },
): View {
  if (!Number.isFinite(factor) || factor <= 0) return view;
  const scale = Math.min(32, Math.max(0.001, view.scale * factor));
  const ratio = scale / view.scale;
  return {
    scale,
    x: cursor.x - (cursor.x - view.x) * ratio,
    y: cursor.y - (cursor.y - view.y) * ratio,
  };
}
