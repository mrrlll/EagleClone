import type { AnnotationGeometry } from "../generated/AnnotationGeometry";
import type { AnnotationPoint } from "../generated/AnnotationPoint";

export const unit = (value: number) => Math.min(1, Math.max(0, value));
export function appendStrokePoint(
  points: readonly AnnotationPoint[],
  next: AnnotationPoint,
): AnnotationPoint[] {
  const retained =
    points.length < 2000
      ? points
      : points.filter((_point, index) => index % 2 === 0);
  return [...retained, next];
}
export function annotationPoint(
  client: AnnotationPoint,
  rect: { left: number; top: number; width: number; height: number },
): AnnotationPoint {
  return {
    x: unit((client.x - rect.left) / Math.max(1, rect.width)),
    y: unit((client.y - rect.top) / Math.max(1, rect.height)),
  };
}
export function annotationRectangle(
  a: AnnotationPoint,
  b: AnnotationPoint,
): AnnotationGeometry {
  return {
    kind: "rectangle",
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}
export function translateAnnotation(
  geometry: AnnotationGeometry,
  dx: number,
  dy: number,
): AnnotationGeometry {
  const points =
    geometry.kind === "stroke"
      ? geometry.points
      : geometry.kind === "rectangle"
        ? [
            { x: geometry.x, y: geometry.y },
            { x: geometry.x + geometry.width, y: geometry.y + geometry.height },
          ]
        : [{ x: geometry.x, y: geometry.y }];
  const bounds = points.reduce(
    (box, p) => ({
      minX: Math.min(box.minX, p.x),
      minY: Math.min(box.minY, p.y),
      maxX: Math.max(box.maxX, p.x),
      maxY: Math.max(box.maxY, p.y),
    }),
    { minX: 1, minY: 1, maxX: 0, maxY: 0 },
  );
  const x = Math.max(-bounds.minX, Math.min(1 - bounds.maxX, dx));
  const y = Math.max(-bounds.minY, Math.min(1 - bounds.maxY, dy));
  return geometry.kind === "stroke"
    ? {
        ...geometry,
        points: geometry.points.map((p) => ({
          x: unit(p.x + x),
          y: unit(p.y + y),
        })),
      }
    : { ...geometry, x: unit(geometry.x + x), y: unit(geometry.y + y) };
}
