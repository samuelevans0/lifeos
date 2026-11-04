import { describe, it, expect } from "vitest";
import { todayCivil, addDays, diffDays, weekdayOf, daysInMonth, compare } from "../../client/core/civil.js";

describe("addDays / diffDays", () => {
  it("crosses a month boundary", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
  });
  it("crosses a year boundary", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
  it("goes backwards", () => {
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
  it("handles a leap day", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });
  it("diffs across a DST spring-forward without losing a day", () => {
    expect(diffDays("2026-03-09", "2026-03-08")).toBe(1);
  });
  it("diffs across a DST fall-back without gaining a day", () => {
    expect(diffDays("2026-11-02", "2026-11-01")).toBe(1);
  });
  it("diffs a long span", () => {
    expect(diffDays("2027-01-01", "2026-01-01")).toBe(365);
  });
});

describe("weekdayOf", () => {
  it("knows 2026-08-10 is a Monday", () => {
    expect(weekdayOf("2026-08-10")).toBe(1);
  });
  it("is unaffected by DST", () => {
    expect(weekdayOf("2026-03-08")).toBe(0);
    expect(weekdayOf("2026-03-09")).toBe(1);
  });
});

describe("daysInMonth", () => {
  it("February in a common year", () => expect(daysInMonth(2026, 2)).toBe(28));
  it("February in a leap year", () => expect(daysInMonth(2028, 2)).toBe(29));
  it("February in 2100, not a leap year", () => expect(daysInMonth(2100, 2)).toBe(28));
  it("February in 2000, a leap year", () => expect(daysInMonth(2000, 2)).toBe(29));
  it("April", () => expect(daysInMonth(2026, 4)).toBe(30));
});

describe("todayCivil", () => {
  const TZ = "America/New_York";

  it("returns the local date at midday", () => {
    expect(todayCivil(new Date("2026-08-10T16:00:00Z"), TZ, "00:00")).toBe("2026-08-10");
  });

  it("uses local time, not UTC, late in the evening", () => {
    // 2026-08-11T01:30Z is 2026-08-10 21:30 in New York.
    expect(todayCivil(new Date("2026-08-11T01:30:00Z"), TZ, "00:00")).toBe("2026-08-10");
  });

  it("counts 01:00 local as the previous day under an 03:00 boundary", () => {
    // 2026-08-11T05:00Z is 2026-08-11 01:00 in New York, before the 03:00 boundary.
    expect(todayCivil(new Date("2026-08-11T05:00:00Z"), TZ, "03:00")).toBe("2026-08-10");
  });

  it("counts 04:00 local as the current day under an 03:00 boundary", () => {
    expect(todayCivil(new Date("2026-08-11T08:00:00Z"), TZ, "03:00")).toBe("2026-08-11");
  });

  it("is stable across the spring-forward transition", () => {
    // 2026-03-08 02:00 EST does not exist; 06:30Z is 01:30 EST, still the 8th.
    expect(todayCivil(new Date("2026-03-08T06:30:00Z"), TZ, "00:00")).toBe("2026-03-08");
    // 07:30Z is 03:30 EDT, still the 8th.
    expect(todayCivil(new Date("2026-03-08T07:30:00Z"), TZ, "00:00")).toBe("2026-03-08");
  });

  it("is stable across the fall-back transition, where 01:30 local happens twice", () => {
    expect(todayCivil(new Date("2026-11-01T05:30:00Z"), TZ, "00:00")).toBe("2026-11-01");
    expect(todayCivil(new Date("2026-11-01T06:30:00Z"), TZ, "00:00")).toBe("2026-11-01");
  });
});

describe("compare", () => {
  it("orders dates", () => {
    expect(compare("2026-01-01", "2026-01-02")).toBe(-1);
    expect(compare("2026-01-02", "2026-01-01")).toBe(1);
    expect(compare("2026-01-01", "2026-01-01")).toBe(0);
  });
});
