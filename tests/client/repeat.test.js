import { describe, it, expect } from "vitest";
import { nextOccurrence } from "../../client/core/repeat.js";

describe("days", () => {
  it("adds n days", () => {
    expect(nextOccurrence({ kind: "days", n: 3 }, "2026-08-10")).toBe("2026-08-13");
  });
  it("crosses a month end", () => {
    expect(nextOccurrence({ kind: "days", n: 5 }, "2026-01-29")).toBe("2026-02-03");
  });
  it("treats a missing or zero n as 1", () => {
    expect(nextOccurrence({ kind: "days" }, "2026-08-10")).toBe("2026-08-11");
    expect(nextOccurrence({ kind: "days", n: 0 }, "2026-08-10")).toBe("2026-08-11");
  });
});

describe("weekdays", () => {
  it("finds the next listed weekday", () => {
    // 2026-08-10 is a Monday; next listed is Wednesday.
    expect(nextOccurrence({ kind: "weekdays", weekdays: [1, 3, 5] }, "2026-08-10")).toBe("2026-08-12");
  });
  it("wraps to next week when the current day is the last listed", () => {
    // Friday 2026-08-14 -> Monday 2026-08-17.
    expect(nextOccurrence({ kind: "weekdays", weekdays: [1, 3, 5] }, "2026-08-14")).toBe("2026-08-17");
  });
  it("handles a single listed weekday as a weekly repeat", () => {
    expect(nextOccurrence({ kind: "weekdays", weekdays: [0] }, "2026-08-09")).toBe("2026-08-16");
  });
  it("returns null when the list is empty", () => {
    expect(nextOccurrence({ kind: "weekdays", weekdays: [] }, "2026-08-10")).toBeNull();
  });
});

describe("weeks", () => {
  it("adds n weeks", () => {
    expect(nextOccurrence({ kind: "weeks", n: 2 }, "2026-08-10")).toBe("2026-08-24");
  });
});

describe("monthlyDate", () => {
  it("keeps the same day of month", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-08-10")).toBe("2026-09-10");
  });
  it("CLAMPS the 31st into February rather than overflowing into March", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-01-31")).toBe("2026-02-28");
  });
  it("clamps the 31st into a 30-day month", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-08-31")).toBe("2026-09-30");
  });
  it("clamps the 30th into February of a leap year", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2028-01-30")).toBe("2028-02-29");
  });
  it("crosses a year boundary", () => {
    expect(nextOccurrence({ kind: "monthlyDate" }, "2026-12-15")).toBe("2027-01-15");
  });
  it("advances n months (n:2) crossing a year boundary", () => {
    // 2026-11-15 + 2 months = 2027-01-15
    expect(nextOccurrence({ kind: "monthlyDate", n: 2 }, "2026-11-15")).toBe("2027-01-15");
  });
});

describe("monthlyNth", () => {
  it("finds the 2nd Tuesday of next month", () => {
    // From 2026-08-11 (2nd Tuesday of August) to 2026-09-08.
    expect(nextOccurrence({ kind: "monthlyNth", nth: 2, weekdays: [2] }, "2026-08-11")).toBe("2026-09-08");
  });
  it("finds the 2nd Tuesday of the current month if strictly after fromIso", () => {
    // 2026-08-11 is the 2nd Tuesday of August, which is strictly after 2026-08-01.
    expect(nextOccurrence({ kind: "monthlyNth", nth: 2, weekdays: [2] }, "2026-08-01")).toBe("2026-08-11");
  });
  it("SKIPS a month that has no 5th Tuesday", () => {
    // 2026-09-29 is the 5th Tuesday of September. October 2026 has only four
    // Tuesdays, so the next 5th Tuesday is 2026-12-29.
    expect(nextOccurrence({ kind: "monthlyNth", nth: 5, weekdays: [2] }, "2026-09-29")).toBe("2026-12-29");
  });
  it("finds the 1st Sunday of next month", () => {
    expect(nextOccurrence({ kind: "monthlyNth", nth: 1, weekdays: [0] }, "2026-08-02")).toBe("2026-09-06");
  });
  it("returns null when no weekday is given", () => {
    expect(nextOccurrence({ kind: "monthlyNth", nth: 1, weekdays: [] }, "2026-08-10")).toBeNull();
  });
  it("advances n months (n:2) to find 2nd Tuesday bi-monthly", () => {
    // From 2026-08-11, bi-monthly on 2nd Tuesday: 2026-08 → skip → 2026-10-13
    expect(nextOccurrence({ kind: "monthlyNth", nth: 2, weekdays: [2], n: 2 }, "2026-08-11")).toBe("2026-10-13");
  });
  it("searches far ahead with large n and skip-prone nth (yearly on 5th Tuesday)", () => {
    // From 2026-08-01, search yearly for 5th Tuesday.
    // Aug 2026: starts Sat, Tuesdays are 4,11,18,25 (no 5th) → skip
    // Aug 2027: starts Sun (1 year = 365 days later), Tuesdays are 3,10,17,24,31 (5th is 31) → found
    expect(nextOccurrence({ kind: "monthlyNth", nth: 5, weekdays: [2], n: 12 }, "2026-08-01")).toBe("2027-08-31");
  });
});

describe("yearly", () => {
  it("adds a year", () => {
    expect(nextOccurrence({ kind: "yearly" }, "2026-08-10")).toBe("2027-08-10");
  });
  it("clamps 29 February into a common year", () => {
    expect(nextOccurrence({ kind: "yearly" }, "2028-02-29")).toBe("2029-02-28");
  });
  it("adds n years (n:3)", () => {
    // 2026-08-10 + 3 years = 2029-08-10
    expect(nextOccurrence({ kind: "yearly", n: 3 }, "2026-08-10")).toBe("2029-08-10");
  });
});

describe("unknown", () => {
  it("returns null rather than throwing", () => {
    expect(nextOccurrence({ kind: "fortnightly" }, "2026-08-10")).toBeNull();
    expect(nextOccurrence(null, "2026-08-10")).toBeNull();
  });
});
