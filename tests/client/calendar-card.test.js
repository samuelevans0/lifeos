// Only the pure selection function. The card's DOM is verified by driving
// the real app in Task 15, this codebase's standing convention.
import { describe, it, expect } from "vitest";
import { buildAgendaIndex } from "../../client/core/expand.js";
import { upcomingRows } from "../../client/ui/calendar-card.js";

const TODAY = "2026-08-20";
const ev = (id, date, over = {}) => ({
  id, title: id, date, endDate: null, start: null, end: null,
  location: "", repeat: null, ...over,
});

const indexFor = (events) =>
  buildAgendaIndex({ from: TODAY, to: "2026-09-30", events });

describe("upcomingRows", () => {
  it("puts today first, then the days after it", () => {
    const idx = indexFor([ev("later", "2026-08-22"), ev("now", TODAY)]);
    const { rows } = upcomingRows(idx, { today: TODAY, days: 7, limit: 12 });
    expect(rows.map((r) => r.row.title)).toEqual(["now", "later"]);
  });

  it("stops at the day horizon", () => {
    const idx = indexFor([ev("inside", "2026-08-26"), ev("outside", "2026-09-20")]);
    const { rows } = upcomingRows(idx, { today: TODAY, days: 7, limit: 12 });
    expect(rows.map((r) => r.row.title)).toEqual(["inside"]);
  });

  it("caps the list and reports how many it left out", () => {
    const many = Array.from({ length: 20 }, (_, i) => ev(`e${i}`, TODAY));
    const { rows, overflow } = upcomingRows(indexFor(many), { today: TODAY, days: 7, limit: 5 });
    expect(rows).toHaveLength(5);
    expect(overflow).toBe(15);
  });

  it("marks the first row of each new day so the view can print a heading", () => {
    const idx = indexFor([ev("a", TODAY), ev("b", TODAY), ev("c", "2026-08-21")]);
    const { rows } = upcomingRows(idx, { today: TODAY, days: 7, limit: 12 });
    expect(rows.map((r) => r.firstOfDay)).toEqual([true, false, true]);
  });

  it("returns nothing, and no overflow, for an empty calendar", () => {
    expect(upcomingRows(new Map(), { today: TODAY, days: 7, limit: 12 }))
      .toEqual({ rows: [], overflow: 0 });
  });

  it("counts overflow across days, not just within one", () => {
    const idx = indexFor([
      ev("a", TODAY), ev("b", TODAY),
      ev("c", "2026-08-21"), ev("d", "2026-08-22"),
    ]);
    const { rows, overflow } = upcomingRows(idx, { today: TODAY, days: 7, limit: 3 });
    expect(rows).toHaveLength(3);
    expect(overflow).toBe(1);
  });
});
