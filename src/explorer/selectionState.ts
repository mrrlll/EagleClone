import type { Filter } from "../generated/Filter";
import type { Selection } from "../generated/Selection";
import type { SearchRequest } from "../generated/SearchRequest";
import type { SelectionRange } from "../generated/SelectionRange";
/** Restrict explicit IDs and fixed snapshots to the result shown by the tab. */
export function constrainSelection<T extends Selection>(selection: T, filter: Filter): T {
  if (selection.kind === "query" || (selection.kind === "ids" && !selection.ids.length))
    return selection;
  return { ...selection, filter };
}

export function hasActionableSelection(
  selection: Selection,
  total: number,
  hasVisibleId: boolean,
  scopedCount?: number,
) {
  if (total === 0 || (selection.kind === "ids" && !selection.ids.length)) return false;
  if (scopedCount !== undefined) return scopedCount > 0;
  // Preserve direct Ctrl+A on the traditional list. Its query is executed
  // against the current result every time, without storing specific IDs.
  if (selection.kind === "query" && selection.ranges === null && !selection.excluded.length)
    return true;
  return hasVisibleId;
}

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
  if (selection.kind === "frozen") return selection.included.includes(id);
  return (
    selection.included.includes(id) ||
    selection.ranges === null ||
    selection.ranges.some((r) => index >= r.start && index <= r.end)
  );
}
function mergeRanges(ranges: SelectionRange[]): SelectionRange[] {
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
  frozenMember?: boolean,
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
  if (selection.kind === "frozen") {
    const included = selection.included.filter((entry) => entry !== id);
    const excluded = selection.excluded.filter((entry) => entry !== id);
    if (frozenMember) excluded.push(id);
    else included.push(id);
    return { ...state, anchor: index, selection: { ...selection, included, excluded } };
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
