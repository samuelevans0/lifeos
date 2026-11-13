// The month grid's shape, anchored to real dates rather than to whatever
// the implementation happens to produce. 2026-08-01 is a Saturday and
// 2026-06-01 is a Monday, which is what makes the padding cases real.
import { describe, it, expect } from "vitest";
import { monthGrid } from "../../client/core/calendar-grid.js";

describe("monthGrid", () => {
  it("pads back to the Monday before the first of the month", () => {
    const g = monthGrid(2026, 8);
    expect(g[0][0]).toBe("2026-07-27");
    expect(g[0][5]).toBe("2026-08-01");
  });

  it("is always six rows of seven, whatever the month", () => {
    for (const [y, m] of [[2026, 2], [2026, 8], [2024, 2], [2026, 6]]) {
      const g = monthGrid(y, m);
      expect(g).toHaveLength(6);
      for (const week of g) expect(week).toHaveLength(7);
    }
  });

  // 2026-06-01 IS a Monday: no leading padding at all. The six-row rule
  // still holds, so the grid runs well past the end of June.
  it("adds no leading padding when the month starts on a Monday", () => {
    const g = monthGrid(2026, 6);
    expect(g[0][0]).toBe("2026-06-01");
    expect(g[5][6]).toBe("2026-07-12");
  });

  it("runs contiguously with no gaps or repeats", () => {
    const flat = monthGrid(2026, 2).flat();
    expect(flat).toHaveLength(42);
    expect(new Set(flat).size).toBe(42);
    expect(flat[0]).toBe("2026-01-26");
    expect(flat[41]).toBe("2026-03-08");
  });

  it("handles a leap February", () => {
    const flat = monthGrid(2024, 2).flat();
    expect(flat).toContain("2024-02-29");
  });

  it("crosses a year boundary", () => {
    const g = monthGrid(2026, 12);
    expect(g.flat()).toContain("2027-01-01");
  });
});
