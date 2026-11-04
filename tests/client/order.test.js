import { describe, it, expect } from "vitest";
import { orderBetween, renormalize, OrderPrecisionError } from "../../client/core/order.js";

describe("orderBetween", () => {
  it("returns the midpoint between two neighbours", () => {
    expect(orderBetween(1, 2)).toBe(1.5);
  });

  it("steps below the first item when dropping at the top", () => {
    expect(orderBetween(null, 5)).toBe(4);
  });

  it("steps above the last item when dropping at the bottom", () => {
    expect(orderBetween(5, null)).toBe(6);
  });

  it("returns 0 for the first item in an empty list", () => {
    expect(orderBetween(null, null)).toBe(0);
  });

  it("throws rather than silently colliding when the gap is exhausted", () => {
    // Silently returning `before` here would make two rows share an order,
    // and the list would then reorder itself unpredictably on every render.
    expect(() => orderBetween(1, 1 + 1e-10)).toThrow(OrderPrecisionError);
  });

  it("survives 30 consecutive worst-case inserts before the floor trips", () => {
    // Worst case: always dropping into the TOP of the same gap, which halves
    // the remaining space every time. From a gap of 1 that is 30 inserts
    // before MIN_GAP (1e-9) is reached -- measured, not estimated.
    //
    // 30 is the number for a pathological pattern nobody performs by hand:
    // dragging a row to the same position 30 times in a row without ever
    // touching another gap. Any realistic reordering spreads across gaps and
    // never approaches it. The renormalize fallback exists so that even this
    // case is correct rather than merely unlikely.
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i += 1) {
      const mid = orderBetween(lo, hi);
      expect(mid).toBeGreaterThan(lo);
      expect(mid).toBeLessThan(hi);
      hi = mid;
    }
    // The 31st is the one that must refuse rather than collide.
    expect(() => orderBetween(lo, hi)).toThrow(OrderPrecisionError);
  });
});

describe("renormalize", () => {
  it("respreads to integers in the existing order", () => {
    const out = renormalize([
      { id: "b", order: 1.0000001 },
      { id: "a", order: 1 },
      { id: "c", order: 5 },
    ]);
    expect(out).toEqual([
      { id: "a", order: 0 },
      { id: "b", order: 1 },
      { id: "c", order: 2 },
    ]);
  });

  it("breaks an exact order tie by id, matching shared/merge.js", () => {
    // Two devices can legitimately produce the same order value offline.
    // The tiebreak has to be deterministic or the two converge differently.
    const out = renormalize([
      { id: "z", order: 1 },
      { id: "a", order: 1 },
    ]);
    expect(out.map((x) => x.id)).toEqual(["a", "z"]);
  });
});
