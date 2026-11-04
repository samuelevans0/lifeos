// Expansion and the day index the grid and agenda both read.
//
// The "reaches a window far in the future" case is the reason expandOwn has
// two separate limits: an event started three years ago needs ~1,100 steps
// just to arrive at today, so a single 400-cap on steps would make it
// silently vanish from the calendar.
import { describe, it, expect } from "vitest";
import { expandOwn, buildAgendaIndex, MAX_OCCURRENCES } from "../../client/core/expand.js";

const ev = (over = {}) => ({
  id: "e1", title: "Thing", date: "2026-08-10",
  endDate: null, start: null, end: null, location: "", repeat: null, ...over,
});

describe("expandOwn", () => {
  it("returns a one-off inside the window", () => {
    expect(expandOwn(ev(), "2026-08-01", "2026-08-31")).toEqual(["2026-08-10"]);
  });

  it("returns nothing for a one-off outside the window", () => {
    expect(expandOwn(ev(), "2026-09-01", "2026-09-30")).toEqual([]);
  });

  it("expands a daily rule across the window only", () => {
    const got = expandOwn(ev({ repeat: { kind: "days", n: 1 } }), "2026-08-12", "2026-08-15");
    expect(got).toEqual(["2026-08-12", "2026-08-13", "2026-08-14", "2026-08-15"]);
  });

  it("expands a weekly rule", () => {
    const got = expandOwn(ev({ repeat: { kind: "weeks", n: 1 } }), "2026-08-01", "2026-08-31");
    expect(got).toEqual(["2026-08-10", "2026-08-17", "2026-08-24", "2026-08-31"]);
  });

  it("expands specific weekdays", () => {
    // 2026-08-10 is a Monday. Mondays and Fridays only.
    const got = expandOwn(ev({ repeat: { kind: "weekdays", weekdays: [1, 5] } }), "2026-08-10", "2026-08-21");
    expect(got).toEqual(["2026-08-10", "2026-08-14", "2026-08-17", "2026-08-21"]);
  });

  it("reaches a window far in the future from an old start date", () => {
    const old = ev({ date: "2023-08-10", repeat: { kind: "days", n: 1 } });
    const got = expandOwn(old, "2026-08-10", "2026-08-12");
    expect(got).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
  });

  it("caps collected occurrences rather than running forever", () => {
    const daily = ev({ repeat: { kind: "days", n: 1 } });
    const got = expandOwn(daily, "2026-08-10", "2036-08-10");
    expect(got).toHaveLength(MAX_OCCURRENCES);
  });

  it("returns nothing for an event with no date", () => {
    expect(expandOwn(ev({ date: null }), "2026-08-01", "2026-08-31")).toEqual([]);
  });
});

describe("buildAgendaIndex", () => {
  const window = { from: "2026-08-10", to: "2026-08-16" };

  it("places an own event on its day", () => {
    const idx = buildAgendaIndex({ ...window, events: [ev({ start: "09:00" })] });
    expect(idx.get("2026-08-10").map((r) => r.kind)).toEqual(["event"]);
    expect(idx.get("2026-08-10")[0].title).toBe("Thing");
  });

  it("spreads a multi-day event across every day it covers", () => {
    const idx = buildAgendaIndex({
      ...window,
      events: [ev({ date: "2026-08-11", endDate: "2026-08-13" })],
    });
    expect(idx.has("2026-08-10")).toBe(false);
    expect(idx.get("2026-08-11")).toHaveLength(1);
    expect(idx.get("2026-08-12")).toHaveLength(1);
    expect(idx.get("2026-08-13")).toHaveLength(1);
    expect(idx.has("2026-08-14")).toBe(false);
  });

  it("clips a multi-day event to the window", () => {
    const idx = buildAgendaIndex({
      ...window,
      events: [ev({ date: "2026-08-01", endDate: "2026-08-11" })],
    });
    expect(idx.get("2026-08-10")).toHaveLength(1);
    expect(idx.get("2026-08-11")).toHaveLength(1);
  });

  it("marks feed events as kind feed", () => {
    const idx = buildAgendaIndex({
      ...window,
      feedEvents: [{ uid: "u1", title: "Standup", date: "2026-08-10", start: "09:30", allDay: false }],
    });
    expect(idx.get("2026-08-10")[0]).toMatchObject({ kind: "feed", title: "Standup" });
  });

  it("sorts all-day first, then by start time, then by title", () => {
    const idx = buildAgendaIndex({
      ...window,
      events: [
        ev({ id: "a", title: "Late", start: "17:00" }),
        ev({ id: "b", title: "Early", start: "08:00" }),
        ev({ id: "c", title: "Zulu allday" }),
        ev({ id: "d", title: "Alpha allday" }),
      ],
    });
    expect(idx.get("2026-08-10").map((r) => r.title))
      .toEqual(["Alpha allday", "Zulu allday", "Early", "Late"]);
  });

  it("returns an empty map for an empty window", () => {
    expect(buildAgendaIndex({ from: "2026-08-10", to: "2026-08-16" }).size).toBe(0);
  });
});

// Reminders replaced tasks on the calendar in Phase 5: a task has no date any
// more, so it is not on a calendar at all. A reminder is.
describe("reminders on the calendar", () => {
  const window = { from: "2026-08-21", to: "2026-08-23" };

  it("places a reminder on its due date as a timed row when it has a time", () => {
    const index = buildAgendaIndex({
      ...window,
      reminders: [{ id: "r1", title: "Crock pot", due: "2026-08-21", at: "07:30" }],
    });
    const [row] = index.get("2026-08-21");
    expect(row.kind).toBe("reminder");
    expect(row.allDay).toBe(false);
    expect(row.start).toBe("07:30");
  });

  it("places one without a time as an all-day row", () => {
    const index = buildAgendaIndex({
      ...window,
      reminders: [{ id: "r2", title: "Wash the sleepmask", due: "2026-08-21" }],
    });
    expect(index.get("2026-08-21")[0].allDay).toBe(true);
  });

  it("drops a ticked reminder -- the box is what removes it", () => {
    const index = buildAgendaIndex({
      ...window,
      reminders: [{ id: "r3", title: "Done", due: "2026-08-21", completedAt: 1 }],
    });
    expect(index.get("2026-08-21")).toBeUndefined();
  });

  it("KEEPS an overdue one on the day it was due", () => {
    // The whole point: its moment passing does not remove it. Only ticking
    // does, and this one has not been ticked.
    const index = buildAgendaIndex({
      from: "2026-08-01", to: "2026-08-23",
      reminders: [{ id: "r4", title: "Missed it", due: "2026-08-02", at: "09:00" }],
    });
    expect(index.get("2026-08-02").map((r) => r.title)).toEqual(["Missed it"]);
  });

  it("sorts a timed reminder among the day's timed rows", () => {
    const index = buildAgendaIndex({
      ...window,
      events: [ev({ id: "e1", title: "Standup", date: "2026-08-21", start: "09:30" })],
      reminders: [{ id: "r5", title: "Crock pot", due: "2026-08-21", at: "07:30" }],
    });
    expect(index.get("2026-08-21").map((r) => r.title)).toEqual(["Crock pot", "Standup"]);
  });

  it("ignores one outside the window", () => {
    const index = buildAgendaIndex({
      ...window,
      reminders: [{ id: "r6", title: "Later", due: "2026-09-01" }],
    });
    expect(index.size).toBe(0);
  });
});
