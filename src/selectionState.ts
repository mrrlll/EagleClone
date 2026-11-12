import type { Selection } from "./generated/Selection";
import type { SearchRequest } from "./generated/SearchRequest";
import type { SelectionRange } from "./generated/SelectionRange";
export type SelectionState = {
  selection: Selection;
  anchor: number | null;
  excludedPositions: Record<string, number>;
};
export const emptySelection = (): SelectionState => ({
  selection: { kind: "ids", ids: [] },
  anchor: null,
  excludedPositions: {},
});
export function isSelected(
  selection: Selection,
  id: string,
  index: number,
): boolean {
  if (selection.kind === "ids") return selection.ids.includes(id);
  if (selection.excluded.includes(id)) return false;
  return (
    selection.included.includes(id) ||
    selection.ranges === null ||
    selection.ranges.some((r) => index >= r.start && index <= r.end)
  );
}
export function mergeRanges(ranges: SelectionRange[]): SelectionRange[] {
  const result: SelectionRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && range.start <= last.end + 1)
      last.end = Math.max(last.end, range.end);
    else result.push({ ...range });
  }
  return result;
}
export function selectAt(
  state: SelectionState,
  id: string,
  index: number,
  modifiers: { toggle: boolean; range: boolean },
  request: SearchRequest,
): SelectionState {
  const { selection, anchor, excludedPositions } = state;
  if (modifiers.range && anchor !== null) {
    const range = {
      start: Math.min(anchor, index),
      end: Math.max(anchor, index),
    };
    if (modifiers.toggle && selection.kind === "query") {
      const excluded = selection.excluded.filter(
        (id) =>
          excludedPositions[id] === undefined ||
          excludedPositions[id] < range.start ||
          excludedPositions[id] > range.end,
      );
      return {
        ...state,
        selection: {
          ...selection,
          ranges:
            selection.ranges === null
              ? null
              : mergeRanges([...selection.ranges, range]),
          excluded,
        },
      };
    }
    return {
      anchor,
      excludedPositions: {},
      selection: {
        kind: "query",
        request: { ...request, offset: 0 },
        ranges: [range],
        excluded: [],
        included:
          modifiers.toggle && selection.kind === "ids"
            ? [...selection.ids]
            : [],
      },
    };
  }
  if (!modifiers.toggle)
    return {
      anchor: index,
      excludedPositions: {},
      selection: { kind: "ids", ids: [id] },
    };
  if (selection.kind === "ids") {
    const ids = selection.ids.includes(id)
      ? selection.ids.filter((v) => v !== id)
      : [...selection.ids, id];
    return {
      anchor: index,
      excludedPositions: {},
      selection: { kind: "ids", ids },
    };
  }
  if (isSelected(selection, id, index)) {
    if (selection.included.includes(id))
      return {
        ...state,
        anchor: index,
        selection: {
          ...selection,
          included: selection.included.filter((v) => v !== id),
        },
      };
    return {
      anchor: index,
      excludedPositions: { ...excludedPositions, [id]: index },
      selection: { ...selection, excluded: [...selection.excluded, id] },
    };
  }
  const implicit =
    selection.ranges === null ||
    selection.ranges.some((r) => index >= r.start && index <= r.end);
  return {
    ...state,
    anchor: index,
    selection: {
      ...selection,
      excluded: selection.excluded.filter((v) => v !== id),
      included: implicit ? selection.included : [...selection.included, id],
    },
  };
}
