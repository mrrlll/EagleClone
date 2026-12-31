import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { invoke } from "../ipc";
import type { Selection } from "../generated/Selection";
import type { SelectionSummary } from "../generated/SelectionSummary";
import { explorerSelectionSummaryOptions } from "./explorerSelectionSummary";
import { hasActionableSelection } from "./selectionState";

vi.mock("../ipc", () => ({ invoke: vi.fn() }));

it("reports unknown, one and zero without restarting delayed selection counts", async () => {
  const client = new QueryClient();
  const base: Selection = {
    kind: "frozen",
    key: "all-at-click",
    included: [],
    excluded: [],
  };
  let selection: Selection = base;
  let complete!: (summary: SelectionSummary) => void;
  vi.mocked(invoke).mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const options = () => explorerSelectionSummaryOptions(selection, true);
  const observer = new QueryObserver(client, options());
  // Same rerender/update path used by useQuery after a fetch status update.
  const stop = observer.subscribe(() => observer.setOptions(options()));
  try {
    expect(observer.getCurrentResult().data).toBeUndefined();
    complete({ count: 3, first_id: "one" });
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().data?.count).toBe(3),
    );
    expect(invoke).toHaveBeenCalledTimes(1);

    const recount = observer.refetch();
    expect(observer.getCurrentResult().isFetching).toBe(true);
    expect(observer.getCurrentResult().data?.count).toBe(3);
    complete({ count: 1, first_id: "survivor" });
    await recount;
    expect(observer.getCurrentResult().data?.count).toBe(1);
    expect(invoke).toHaveBeenCalledTimes(2);

    selection = { ...base, excluded: ["survivor"] };
    observer.setOptions(options());
    expect(observer.getCurrentResult().data).toBeUndefined();
    complete({ count: 0, first_id: null });
    await vi.waitFor(() =>
      expect(observer.getCurrentResult().data?.count).toBe(0),
    );
    expect(
      hasActionableSelection(
        selection,
        5,
        false,
        observer.getCurrentResult().data?.count,
      ),
    ).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenLastCalledWith("selection_summary", { selection });
  } finally {
    stop();
    client.clear();
  }
});
