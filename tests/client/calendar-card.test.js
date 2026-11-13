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

  // ---- reminders ---------------------------------------------------------
  //
  // One group, not an Overdue section and a Today section. Splitting them put
  // a heading between two rows that read as one list, and the heading carried
  // the only thing telling them apart -- so a row said nothing about itself.
  // The overdue ones carry their own due date now, and ride at the top.
  //
  // They also arrive pre-sorted (sectionReminders' own order) and this must
  // not re-sort them; the caller is the single authority on what "overdue
  // first, oldest highest" means.

  const rem = (id, due, at = null) => ({ id, title: id, due, at, notes: "" });

  it("puts reminders above the events, in the order given", () => {
    const idx = indexFor([ev("today-event", TODAY)]);
    const { rows } = upcomingRows(idx, {
      today: TODAY, days: 1, limit: 12,
      reminders: [rem("missed-monday", "2026-08-17"), rem("missed-tuesday", "2026-08-18")],
    });
    expect(rows.map((r) => r.row.title))
      .toEqual(["missed-monday", "missed-tuesday", "today-event"]);
  });

  it("heads them once, as one group, however many there are", () => {
    const idx = indexFor([]);
    const { rows } = upcomingRows(idx, {
      today: TODAY, days: 1, limit: 12,
      reminders: [rem("a", "2026-08-17"), rem("b", TODAY), rem("c", TODAY)],
    });
    expect(rows.filter((r) => r.firstOfDay).length).toBe(1);
    expect(rows[0].firstOfDay).toBe(true);
    expect(rows.every((r) => r.group === "reminders")).toBe(true);
  });

  it("marks which ones are actually overdue, so the row can show a red date", () => {
    const idx = indexFor([]);
    const { rows } = upcomingRows(idx, {
      today: TODAY, days: 1, limit: 12,
      reminders: [rem("late", "2026-08-17"), rem("due-now", TODAY)],
    });
    expect(rows[0].overdue).toBe(true);
    expect(rows[0].date).toBe("2026-08-17");
    // Due today is NOT overdue -- it has all day left to be done.
    expect(rows[1].overdue).toBe(false);
  });

  it("gives them the agenda row shape so nothing downstream special-cases them", () => {
    const idx = indexFor([]);
    const { rows } = upcomingRows(idx, {
      today: TODAY, days: 1, limit: 12,
      reminders: [rem("untimed", "2026-08-17"), rem("timed", "2026-08-18", "14:30")],
    });
    expect(rows[0].row).toMatchObject({ kind: "reminder", title: "untimed", allDay: true });
    expect(rows[1].row).toMatchObject({ kind: "reminder", title: "timed", allDay: false, start: "14:30" });
  });

  it("counts reminders toward the limit and the overflow", () => {
    const idx = indexFor([ev("a", TODAY), ev("b", TODAY)]);
    const { rows, overflow } = upcomingRows(idx, {
      today: TODAY, days: 1, limit: 2,
      reminders: [rem("x", "2026-08-17"), rem("y", "2026-08-18")],
    });
    expect(rows.map((r) => r.row.title)).toEqual(["x", "y"]);
    expect(overflow).toBe(2);
  });

  it("marks events as a day group, so they keep their Today/Tomorrow headings", () => {
    const idx = indexFor([ev("now", TODAY), ev("later", "2026-08-21")]);
    const { rows } = upcomingRows(idx, { today: TODAY, days: 1, limit: 12, reminders: [] });
    expect(rows.map((r) => r.group)).toEqual(["day", "day"]);
    expect(rows.map((r) => r.firstOfDay)).toEqual([true, true]);
  });

  it("behaves exactly as before when there are no reminders", () => {
    const idx = indexFor([ev("now", TODAY)]);
    const { rows, overflow } = upcomingRows(idx, { today: TODAY, days: 1, limit: 12, reminders: [] });
    expect(rows.map((r) => r.row.title)).toEqual(["now"]);
    expect(overflow).toBe(0);
  });
});
