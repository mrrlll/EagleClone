/** A reveal aligns the row below the sticky heading. A restore uses the saved offset. */
export function explorerScrollTop(
  rowTop: number,
  stickyHeading: number,
  restoredOffset?: number,
) {
  return Math.max(0, rowTop - (restoredOffset ?? stickyHeading));
}
