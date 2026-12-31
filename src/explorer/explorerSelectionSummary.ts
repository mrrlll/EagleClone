import { queryOptions } from "@tanstack/react-query";
import type { Selection } from "../generated/Selection";
import { invoke } from "../ipc";
import { queryKeys } from "../queryKeys";

/** One owner per pane. Fetch status and returned count never control enablement. */
export function explorerSelectionSummaryOptions(
  selection: Selection,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: queryKeys.selectionSummary(selection),
    queryFn: () => invoke("selection_summary", { selection }),
    enabled,
  });
}
