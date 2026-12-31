import type { Filter } from "../generated/Filter";
import type { Selection } from "../generated/Selection";
import { discardTabSelection, freezeTabSelection } from "../tabApi";
import { constrainSelection } from "./selectionState";

type ConsumeSelection = (selection: Selection) => unknown | Promise<unknown>;

/** Each drag owns one snapshot until its drop is consumed or cancelled. */
export function captureDragSelection(
  selection: Selection,
  filter: Filter,
  tabsEnabled: boolean,
  reportCleanupError: (error: unknown) => void,
) {
  const temporary = tabsEnabled || selection.kind !== "ids";
  const snapshot = temporary
    ? freezeTabSelection(constrainSelection(selection, filter), true)
    : Promise.resolve(constrainSelection(selection, filter));
  // The user may still be dragging when the IPC fails.
  void snapshot.catch(() => {});
  let finished: Promise<void> | undefined;

  return (consume?: ConsumeSelection) => {
    finished ??= (async () => {
      const captured = await snapshot;
      if (
        temporary &&
        captured.kind === "frozen" &&
        selection.kind === "frozen" &&
        captured.key === selection.key
      ) {
        throw Error("ドラッグ用の選択を固定できませんでした");
      }
      try {
        await consume?.(captured);
      } finally {
        if (temporary && captured.kind === "frozen") {
          await discardTabSelection(captured.key).catch(reportCleanupError);
        }
      }
    })();
    return finished;
  };
}
