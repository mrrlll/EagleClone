import { describe, expect, it } from "vitest";
import type { Filter } from "../generated/Filter";
import {
  describeLegacy,
  groupProblem,
  newRow,
  toFilter,
  toRows,
  withOp,
  type Row,
} from "./rules";

const roundTrip = (filter: Filter) => toFilter(toRows(filter));

describe("smart folder rules", () => {
  it("round-trips every editable condition unchanged", () => {
    const filter: Filter = {
      kind: "any",
      rules: [
        { kind: "name", op: "not_contains", value: "draft" },
        { kind: "note", op: "not_empty", value: "" },
        { kind: "text", value: "配色" },
        { kind: "tags", op: "all", values: ["red", "poster"] },
        { kind: "folders", op: "empty", ids: [] },
        { kind: "formats", op: "none", values: ["gif"] },
        { kind: "kinds", values: ["video", "audio"] },
        { kind: "not", rule: { kind: "kinds", values: ["font"] } },
        { kind: "shape", value: "portrait" },
        { kind: "not", rule: { kind: "shape", value: "square" } },
        { kind: "rating", min: 4, max: 5 },
        { kind: "width", min: 0, max: 1920 },
        { kind: "height", min: 600, max: 600 },
        { kind: "size", min: 1048576, max: 5242880 },
        { kind: "duration", min: 30000, max: 1e12 },
        { kind: "added", after: 1000, before: 2000 },
        { kind: "date", after: 1000, before: 2000 },
        { kind: "recent", field: "added", days: 7 },
        { kind: "not", rule: { kind: "recent", field: "modified", days: 30 } },
        { kind: "color", hex: "#112233", tolerance: 15 },
        { kind: "missing", value: false },
      ],
    };
    expect(roundTrip(filter)).toEqual(filter);
  });

  it("upgrades rules saved by the old editor and drops always-true shells", () => {
    const saved: Filter = {
      kind: "all",
      rules: [
        { kind: "text", value: "" },
        { kind: "all", rules: [] },
        { kind: "all", rules: [{ kind: "tag", value: "red" }] },
        { kind: "tag", value: "" },
        { kind: "format", value: "png" },
        { kind: "collection", id: "c1" },
      ],
    };
    expect(roundTrip(saved)).toEqual({
      kind: "all",
      rules: [
        { kind: "tags", op: "any", values: ["red"] },
        { kind: "tags", op: "empty", values: [] },
        { kind: "formats", op: "any", values: ["png"] },
        { kind: "folders", op: "any", ids: ["c1"] },
      ],
    });
  });

  it("keeps a differing nested group and rules it cannot edit", () => {
    const filter: Filter = {
      kind: "all",
      rules: [
        { kind: "directory", path: "C:\\refs\\Studio" },
        { kind: "aspect_ratio", min: 1, max: 2 },
        {
          kind: "any",
          rules: [
            { kind: "tags", op: "any", values: ["a"] },
            { kind: "rating", min: 5, max: 5 },
          ],
        },
      ],
    };
    expect(roundTrip(filter)).toEqual(filter);
    const rows = toRows(filter);
    expect((rows.items[0] as Row).field).toBe("legacy");
    expect(describeLegacy(filter.rules[0])).toContain("Studio");
  });

  it("keeps a whole group negated, at the top and nested", () => {
    const nested: Filter = {
      kind: "all",
      rules: [
        { kind: "tags", op: "any", values: ["a"] },
        {
          kind: "not",
          rule: { kind: "all", rules: [{ kind: "rating", min: 5, max: 5 }] },
        },
      ],
    };
    expect(roundTrip(nested)).toEqual(nested);
    const top: Filter = {
      kind: "not",
      rule: {
        kind: "any",
        rules: [
          { kind: "tags", op: "any", values: ["a"] },
          { kind: "rating", min: 5, max: 5 },
        ],
      },
    };
    expect(roundTrip(top)).toEqual(top);
    expect(toRows(top)).toMatchObject({ match: "any", negate: true });
  });

  it("uses display units for size and duration", () => {
    const rows = toRows({
      kind: "all",
      rules: [
        { kind: "size", min: 2097152, max: 1e15 },
        { kind: "duration", min: 0, max: 90000 },
      ],
    });
    expect(rows.items).toMatchObject([
      { field: "size", op: "gte", min: 2 },
      { field: "duration", op: "lte", min: 90 },
    ]);
  });

  it("reports incomplete rows and resets date values when the operator changes meaning", () => {
    const tags = newRow("tags");
    expect(
      groupProblem({ type: "group", match: "all", items: [tags] }),
    ).not.toBeNull();
    expect(
      groupProblem({
        type: "group",
        match: "all",
        items: [
          { ...tags, op: "empty" },
          { ...tags, list: ["a"] },
        ],
      }),
    ).toBeNull();
    const added = newRow("added");
    expect(added).toMatchObject({ op: "within", min: 7 });
    const range = withOp(added, "between");
    expect(range.min).toBeLessThan(range.max);
    expect(withOp(added, "older").min).toBe(7);
  });
});
