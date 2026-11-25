import { expect, it } from "vitest";
import {
  annotationPoint,
  appendStrokePoint,
  annotationRectangle,
  translateAnnotation,
} from "./annotationMath";

it("bounds long strokes while retaining their beginning and newest endpoint", () => {
  let points: { x: number; y: number }[] = [];
  for (let index = 0; index < 5000; index++)
    points = appendStrokePoint(points, { x: index / 4999, y: 0.5 });
  expect(points.length).toBeLessThanOrEqual(2000);
  expect(points[0]).toEqual({ x: 0, y: 0.5 });
  expect(points.at(-1)).toEqual({ x: 1, y: 0.5 });
  expect(
    points.every(
      (point, index) => index === 0 || point.x >= points[index - 1].x,
    ),
  ).toBe(true);
});

it("maps pointer coordinates through a zoomed/panned image and clips outside points", () => {
  expect(
    annotationPoint(
      { x: 350, y: 100 },
      { left: 100, top: 50, width: 500, height: 200 },
    ),
  ).toEqual({ x: 0.5, y: 0.25 });
  expect(
    annotationPoint(
      { x: 0, y: 900 },
      { left: 100, top: 50, width: 500, height: 200 },
    ),
  ).toEqual({ x: 0, y: 1 });
});
it("supports rectangles drawn in any direction", () => {
  expect(annotationRectangle({ x: 0.8, y: 0.7 }, { x: 0.2, y: 0.1 })).toEqual({
    kind: "rectangle",
    x: 0.2,
    y: 0.1,
    width: 0.6000000000000001,
    height: 0.6,
  });
});
it("moves a rectangle or stroke as a whole without crossing image edges", () => {
  const rectangle = translateAnnotation(
    { kind: "rectangle", x: 0.2, y: 0.3, width: 0.4, height: 0.5 },
    1,
    -1,
  );
  expect(rectangle.kind).toBe("rectangle");
  if (rectangle.kind === "rectangle") {
    expect(rectangle.x).toBeCloseTo(0.6);
    expect(rectangle.y).toBe(0);
  }
  const stroke = translateAnnotation(
    {
      kind: "stroke",
      points: [
        { x: 0.1, y: 0.2 },
        { x: 0.9, y: 0.7 },
      ],
    },
    -1,
    1,
  );
  if (stroke.kind === "stroke") {
    expect(stroke.points[0].x).toBe(0);
    expect(stroke.points[1].y).toBe(1);
  }
});
