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

  it("places a task on its due date, and prefers due over scheduled", () => {
    const idx = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t1", title: "Rent", due: "2026-08-12", scheduled: "2026-08-15" }],
    });
    expect(idx.get("2026-08-12")[0]).toMatchObject({ kind: "task", title: "Rent" });
    expect(idx.has("2026-08-15")).toBe(false);
  });

  it("falls back to a task's scheduled date when there is no due date", () => {
    const idx = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t1", title: "Plants", due: null, scheduled: "2026-08-15" }],
    });
    expect(idx.get("2026-08-15")[0].kind).toBe("task");
  });

  it("leaves completed tasks out", () => {
    const idx = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t1", title: "Done", due: "2026-08-12", completedAt: 1 }],
    });
    expect(idx.has("2026-08-12")).toBe(false);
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

// Phase 4: a task may carry a time, which makes it a timed row rather than an
// all-day one. `at` attaches to whichever date the task shows on -- the same
// due-beats-scheduled rule this file already applies -- so a task cannot read
// 14:00 on one surface and midnight on another.
describe("a task with a time", () => {
  const window = { from: "2026-08-21", to: "2026-08-21" };

  it("places a task with a time as a timed row", () => {
    const index = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t1", title: "Call the dentist", scheduled: "2026-08-21", at: "14:00" }],
    });
    const [row] = index.get("2026-08-21");
    expect(row.allDay).toBe(false);
    expect(row.start).toBe("14:00");
  });

  it("keeps a task without a time as an all-day row", () => {
    const index = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t2", title: "Sweep the garage", scheduled: "2026-08-21" }],
    });
    expect(index.get("2026-08-21")[0].allDay).toBe(true);
    expect(index.get("2026-08-21")[0].start).toBe(null);
  });

  it("sorts a timed task among the day's timed rows", () => {
    const index = buildAgendaIndex({
      ...window,
      events: [{
        id: "e1", title: "Standup", date: "2026-08-21", endDate: null,
        start: "09:30", end: null, location: "", repeat: null,
      }],
      tasks: [{ id: "t1", title: "Dentist", scheduled: "2026-08-21", at: "08:00" }],
    });
    expect(index.get("2026-08-21").map((r) => r.title)).toEqual(["Dentist", "Standup"]);
  });

  it("still puts an untimed task above every timed row", () => {
    const index = buildAgendaIndex({
      ...window,
      events: [{
        id: "e1", title: "Standup", date: "2026-08-21", endDate: null,
        start: "09:30", end: null, location: "", repeat: null,
      }],
      tasks: [{ id: "t2", title: "Undated chore", due: "2026-08-21" }],
    });
    expect(index.get("2026-08-21").map((r) => r.title)).toEqual(["Undated chore", "Standup"]);
  });

  it("uses the DUE date's time when a task has both dates", () => {
    const index = buildAgendaIndex({
      from: "2026-08-21", to: "2026-08-23",
      tasks: [{ id: "t3", title: "Report", due: "2026-08-23", scheduled: "2026-08-21", at: "16:00" }],
    });
    expect(index.get("2026-08-21")).toBeUndefined();
    expect(index.get("2026-08-23")[0].start).toBe("16:00");
  });
});
