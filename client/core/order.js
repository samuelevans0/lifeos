// Fractional ordering for manually-arranged lists.
//
// A drop writes ONE record -- the midpoint between its new neighbours --
// instead of renumbering the whole list. That matters here specifically
// because this app is local-first and synced: a renumber writes N records
// per drag, and two devices reordering the same list while offline produce
// interleaved renumberings that last-write-wins cannot sensibly merge.
// Fractional values from two devices both stay valid, and the merge is
// deterministic (order, then id -- the same tiebreak discipline
// shared/merge.js uses for device_id).
//
// Pure arithmetic. No DOM, no store, no imports.

const MIN_GAP = 1e-9;

export class OrderPrecisionError extends Error {}

export function orderBetween(before, after) {
  if (before === null && after === null) return 0;
  if (before === null) return after - 1;
  if (after === null) return before + 1;
  if (after - before < MIN_GAP) {
    throw new OrderPrecisionError(
      `gap between ${before} and ${after} is exhausted; renormalize first`,
    );
  }
  return before + (after - before) / 2;
}

// The fallback when a gap runs out: respread ONE sibling group to integers.
// Each midpoint halves the remaining gap, so roughly 50 consecutive drops
// into the same gap are needed to reach this. It exists to make the failure
// impossible rather than merely unlikely.
export function renormalize(items) {
  return [...items]
    .sort((a, b) => (a.order - b.order) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((item, index) => ({ id: item.id, order: index }));
}
