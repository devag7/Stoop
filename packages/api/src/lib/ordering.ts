/**
 * Fractional ordering for boards, lists, and any hand-sorted collection.
 *
 * Dragging a card between two neighbours writes ONE row — the moved card gets a
 * `sortOrder` midway between them. The alternative, renumbering every sibling,
 * turns one drag into N writes and N realtime broadcasts, which is what makes
 * other boards feel slow under load.
 *
 * The cost is precision. Repeatedly dropping into the same gap halves the
 * distance each time, and IEEE-754 doubles run out after roughly 50 such moves.
 * `needsRebalance` detects that before it becomes a silent collision, and
 * `rebalance` spreads the siblings out again.
 */

/** Distance between items in a freshly spread list. */
export const ORDER_STEP = 1024;

/**
 * Below this gap, two neighbours are close enough that further subdivision
 * risks collapsing to equal values. Chosen well above the point where doubles
 * actually fail, so a rebalance is always scheduled with room to spare.
 */
const MIN_GAP = 1e-6;

/**
 * Position for an item dropped between `before` and `after`.
 *
 * Pass `null` for either end: `between(null, first)` prepends,
 * `between(last, null)` appends, `between(null, null)` seeds an empty list.
 */
export function between(before: number | null, after: number | null): number {
  if (before === null && after === null) return ORDER_STEP;
  if (before === null) return (after as number) - ORDER_STEP;
  if (after === null) return before + ORDER_STEP;
  return (before + after) / 2;
}

/** Position for appending to a list whose current maximum is `last`. */
export function append(last: number | null): number {
  return last === null ? ORDER_STEP : last + ORDER_STEP;
}

/**
 * True when `before` and `after` are too close to subdivide again.
 *
 * Callers should still perform the move — `between` returns a usable value —
 * and then rebalance the affected column in a follow-up transaction. Blocking
 * the user's drag on a maintenance operation is the wrong trade.
 */
export function needsRebalance(before: number | null, after: number | null): boolean {
  if (before === null || after === null) return false;
  return Math.abs(after - before) < MIN_GAP;
}

/**
 * Evenly spaced positions for `count` items, preserving their current order.
 *
 * Apply the result index-for-index against the same sorted list it was derived
 * from, inside a transaction.
 */
export function rebalance(count: number): number[] {
  return Array.from({ length: count }, (_, i) => (i + 1) * ORDER_STEP);
}

/**
 * Resolve a requested move into a concrete position.
 *
 * `siblings` must be the target column's items in current sort order, with the
 * moved item already removed. `index` is the destination slot, clamped into
 * range so an out-of-date client cannot produce an invalid position.
 */
export function positionForIndex(
  siblings: readonly { sortOrder: number }[],
  index: number,
): { sortOrder: number; shouldRebalance: boolean } {
  const clamped = Math.max(0, Math.min(index, siblings.length));
  const before = clamped > 0 ? (siblings[clamped - 1]?.sortOrder ?? null) : null;
  const after = clamped < siblings.length ? (siblings[clamped]?.sortOrder ?? null) : null;

  return {
    sortOrder: between(before, after),
    shouldRebalance: needsRebalance(before, after),
  };
}
