// The inverse of what civil.js already did: wall clock -> UTC instant. The
// .ics parser needs it to read DTSTART;TZID=America/New_York:20260822T140000,
// and the two DST cases below are the whole reason it is not one line.
import { describe, it, expect } from "vitest";
import { zonedToUtc, utcToZoned } from "../../client/core/civil.js";

const NY = "America/New_York";

describe("zonedToUtc", () => {
  it("converts a plain winter time (EST, UTC-5)", () => {
    expect(zonedToUtc("2026-01-15", "14:00", NY)).toBe(Date.UTC(2026, 0, 15, 19, 0));
  });

  it("converts a plain summer time (EDT, UTC-4)", () => {
    expect(zonedToUtc("2026-08-20", "14:00", NY)).toBe(Date.UTC(2026, 7, 20, 18, 0));
  });

  it("handles a half-hour offset zone", () => {
    expect(zonedToUtc("2026-08-20", "14:00", "Asia/Kolkata")).toBe(Date.UTC(2026, 7, 20, 8, 30));
  });

  // 2026-03-08 is the US spring-forward date: 02:30 local never happens.
  // Every real calendar library resolves it forward rather than throwing,
  // because a feed CAN legally contain it and blowing up would lose the
  // whole calendar over one event.
  it("resolves a nonexistent local time forward instead of throwing", () => {
    expect(zonedToUtc("2026-03-08", "02:30", NY)).toBe(Date.UTC(2026, 2, 8, 7, 30));
  });

  // 2026-11-01 is the US fall-back date: 01:30 local happens twice.
  // We take the FIRST (still-EDT) occurrence.
  it("resolves an ambiguous local time to the first occurrence", () => {
    expect(zonedToUtc("2026-11-01", "01:30", NY)).toBe(Date.UTC(2026, 10, 1, 5, 30));
  });

  it("round-trips through utcToZoned", () => {
    const ms = zonedToUtc("2026-08-20", "09:15", NY);
    expect(utcToZoned(ms, NY)).toEqual({ date: "2026-08-20", time: "09:15" });
  });

  it("crosses a date boundary correctly", () => {
    const ms = zonedToUtc("2026-08-20", "23:30", NY);
    expect(utcToZoned(ms, "UTC")).toEqual({ date: "2026-08-21", time: "03:30" });
  });
});
