// The Today view's geometry. The overlap cases are the reason this is a pure
// function at all: "which events share a row, and how wide is each" is the one
// genuinely fiddly computation in the view, and it is not something a
// screenshot can tell you is subtly wrong.
import { describe, it, expect } from "vitest";
import {
  layoutDay, layoutWeek, MIN_BLOCK_MINUTES, DEFAULT_RANGE, WEEK_DAYS,
} from "../../client/core/day-timeline.js";

const timed = (title, start, end) => ({
  kind: "event", id: title, title, allDay: false, start, end, location: "",
});

describe("layoutDay", () => {
  it("separates all-day rows from timed ones", () => {
    const birthday = { kind: "event", id: "b", title: "Birthday", allDay: true, start: null, end: null };
    const { blocks, allDay } = layoutDay([birthday, timed("Standup", "09:30", "09:45")]);
    expect(allDay.map((r) => r.title)).toEqual(["Birthday"]);
    expect(blocks.map((b) => b.row.title)).toEqual(["Standup"]);
  });

  it("positions a block by minutes from the range start", () => {
    const { blocks, range } = layoutDay([timed("Standup", "09:30", "10:30")]);
    expect(range.startMinutes).toBe(DEFAULT_RANGE.startMinutes);
    expect(blocks[0].topMinutes).toBe(9 * 60 + 30 - DEFAULT_RANGE.startMinutes);
    expect(blocks[0].heightMinutes).toBe(60);
  });

  it("gives a zero-length or end-less event a minimum height", () => {
    const { blocks } = layoutDay([timed("Ping", "09:00", null)]);
    expect(blocks[0].heightMinutes).toBe(MIN_BLOCK_MINUTES);
  });

  it("splits two overlapping events into two columns", () => {
    const { blocks } = layoutDay([
      timed("Standup", "09:00", "10:00"),
      timed("Call", "09:30", "10:30"),
    ]);
    expect(blocks.every((b) => b.columns === 2)).toBe(true);
    expect(blocks.map((b) => b.column).sort()).toEqual([0, 1]);
  });

  it("does not split events that merely touch", () => {
    const { blocks } = layoutDay([
      timed("First", "09:00", "10:00"),
      timed("Second", "10:00", "11:00"),
    ]);
    expect(blocks.every((b) => b.columns === 1)).toBe(true);
  });

  it("reuses a freed column rather than widening the whole cluster", () => {
    // A and B overlap; C starts after A ends but still overlaps B, so C can
    // sit back in A's column. Three events, still only two columns wide.
    const { blocks } = layoutDay([
      timed("A", "09:00", "10:00"),
      timed("B", "09:30", "12:00"),
      timed("C", "10:30", "11:30"),
    ]);
    const byTitle = Object.fromEntries(blocks.map((b) => [b.row.title, b]));
    expect(byTitle.A.column).toBe(0);
    expect(byTitle.B.column).toBe(1);
    expect(byTitle.C.column).toBe(0);
    expect(blocks.every((b) => b.columns === 2)).toBe(true);
  });

  it("clusters on drawn height, not nominal end", () => {
    // Two 5-minute meetings 10 minutes apart do not overlap by the data, but
    // both are drawn MIN_BLOCK_MINUTES tall, so they DO overlap on screen.
    // Clustering on the nominal end would stack them on top of each other.
    const { blocks } = layoutDay([
      timed("Quick", "09:00", "09:05"),
      timed("Quicker", "09:10", "09:15"),
    ]);
    expect(blocks.every((b) => b.columns === 2)).toBe(true);
  });

  it("falls back to a default window when the day has no timed rows", () => {
    const { range, blocks } = layoutDay([]);
    expect(blocks).toEqual([]);
    expect(range).toEqual({ startMinutes: 420, endMinutes: 1320 });
  });

  it("never returns a range that clips a block", () => {
    const { blocks, range } = layoutDay([timed("Dawn", "04:00", "05:00")]);
    expect(range.startMinutes).toBeLessThanOrEqual(4 * 60);
    expect(blocks[0].topMinutes).toBeGreaterThanOrEqual(0);
    expect(range.endMinutes).toBeGreaterThanOrEqual(5 * 60);
  });

  it("widens for a late event without narrowing the default window", () => {
    const { range } = layoutDay([timed("Late", "23:00", "23:59")]);
    expect(range.startMinutes).toBe(DEFAULT_RANGE.startMinutes);
    expect(range.endMinutes).toBe(24 * 60);
  });

  it("treats a row with an unparseable time as all-day rather than dropping it", () => {
    // A task row arrives with start: null; a corrupted body could arrive with
    // anything. Neither may vanish from the day silently.
    const { blocks, allDay } = layoutDay([
      { kind: "task", id: "t", title: "Sweep", allDay: false, start: null, end: null },
    ]);
    expect(blocks).toEqual([]);
    expect(allDay.map((r) => r.title)).toEqual(["Sweep"]);
  });

  it("orders blocks by start, then title, so the layout is deterministic", () => {
    const { blocks } = layoutDay([
      timed("Zebra", "09:00", "10:00"),
      timed("Apple", "09:00", "10:00"),
    ]);
    expect(blocks.map((b) => b.row.title)).toEqual(["Apple", "Zebra"]);
  });
});

// The week view is N days sharing ONE clock. If each column computed its own
// range, 09:00 in Monday's column would sit at a different height from 09:00
// in Tuesday's -- which defeats the entire point of putting them side by side.
describe("layoutWeek", () => {
  const timed = (title, start, end) => ({
    kind: "event", id: title, title, allDay: false, start, end, location: "",
  });

  it("gives every column the same range", () => {
    const { columns, range } = layoutWeek([
      { date: "2026-08-21", rows: [timed("Early", "05:00", "06:00")] },
      { date: "2026-08-22", rows: [timed("Late", "23:00", "23:45")] },
      { date: "2026-08-23", rows: [] },
    ]);
    expect(columns).toHaveLength(3);
    for (const col of columns) expect(col.range).toEqual(range);
  });

  it("widens the shared range to fit the earliest and latest across the week", () => {
    const { range } = layoutWeek([
      { date: "2026-08-21", rows: [timed("Early", "05:00", "06:00")] },
      { date: "2026-08-22", rows: [timed("Late", "23:00", "23:45")] },
    ]);
    expect(range.startMinutes).toBeLessThanOrEqual(4 * 60);
    expect(range.endMinutes).toBe(24 * 60);
  });

  it("positions the same clock time identically in every column", () => {
    // The invariant the whole view rests on.
    const { columns } = layoutWeek([
      { date: "2026-08-21", rows: [timed("A", "09:00", "10:00")] },
      { date: "2026-08-22", rows: [timed("B", "09:00", "10:00"), timed("C", "20:00", "21:00")] },
    ]);
    expect(columns[0].blocks[0].topMinutes).toBe(columns[1].blocks[0].topMinutes);
  });

  it("keeps each day's all-day rows with that day", () => {
    const holiday = { kind: "event", id: "h", title: "Holiday", allDay: true, start: null, end: null };
    const { columns } = layoutWeek([
      { date: "2026-08-21", rows: [holiday] },
      { date: "2026-08-22", rows: [] },
    ]);
    expect(columns[0].allDay.map((r) => r.title)).toEqual(["Holiday"]);
    expect(columns[1].allDay).toEqual([]);
  });

  it("still splits overlaps WITHIN a column, not across the week", () => {
    const { columns } = layoutWeek([
      { date: "2026-08-21", rows: [timed("A", "09:00", "10:00"), timed("B", "09:30", "10:30")] },
      { date: "2026-08-22", rows: [timed("C", "09:00", "10:00")] },
    ]);
    expect(columns[0].blocks.every((b) => b.columns === 2)).toBe(true);
    expect(columns[1].blocks.every((b) => b.columns === 1)).toBe(true);
  });

  it("falls back to the default window for an empty week", () => {
    const { range, columns } = layoutWeek([
      { date: "2026-08-21", rows: [] },
      { date: "2026-08-22", rows: [] },
    ]);
    expect(range).toEqual({ startMinutes: 420, endMinutes: 1320 });
    expect(columns.every((c) => c.blocks.length === 0)).toBe(true);
  });

  it("handles no days at all rather than throwing", () => {
    expect(layoutWeek([])).toEqual({ columns: [], range: { startMinutes: 420, endMinutes: 1320 } });
  });

  it("shows six days -- today plus five", () => {
    expect(WEEK_DAYS).toBe(6);
  });
});
