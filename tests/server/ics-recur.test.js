// Recurrence expansion. Every expected date below was worked out against a
// real calendar: 2026-08-10 is a Monday, 2026-01-13 is the second Tuesday of
// January, and 2026-01-30 is the last Friday of January.
import { describe, it, expect } from "vitest";
import { parseRrule, expandRrule, parseIcs } from "../../src/lib/ics.js";

const NY = "America/New_York";
const wrap = (body) => `BEGIN:VCALENDAR\r\n${body}\r\nEND:VCALENDAR\r\n`;
const WINDOW = { from: "2026-01-01", to: "2026-12-31" };
const expand = (rule, start, over = {}) =>
  expandRrule(parseRrule(rule), start, { ...WINDOW, max: 500, ...over });

describe("parseRrule", () => {
  it("reads the common parts", () => {
    expect(parseRrule("FREQ=WEEKLY;INTERVAL=2;COUNT=5;BYDAY=MO,WE")).toMatchObject({
      freq: "WEEKLY", interval: 2, count: 5, byday: ["MO", "WE"], unsupported: [],
    });
  });

  it("defaults INTERVAL to 1", () => {
    expect(parseRrule("FREQ=DAILY").interval).toBe(1);
  });

  it("reads UNTIL in both date and date-time form", () => {
    expect(parseRrule("FREQ=DAILY;UNTIL=20260310").until).toBe("2026-03-10");
    expect(parseRrule("FREQ=DAILY;UNTIL=20260310T235959Z").until).toBe("2026-03-10");
  });

  it("names the parts it does not support", () => {
    expect(parseRrule("FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO").unsupported).toContain("BYSETPOS");
    expect(parseRrule("FREQ=YEARLY;BYWEEKNO=3").unsupported).toContain("BYWEEKNO");
  });

  // Crying wolf is its own failure. A single BYMONTH on a yearly rule just
  // restates the start date's month; reporting it would train him to ignore
  // the warning that matters.
  it("does not report a single BYMONTH, which only restates the start date", () => {
    expect(parseRrule("FREQ=YEARLY;BYMONTH=8").unsupported).toEqual([]);
  });

  // Several months in one rule IS genuinely under-expanded, and that is
  // detectable without knowing the start date.
  it("does report a multi-value BYMONTH, which really is under-expanded", () => {
    expect(parseRrule("FREQ=YEARLY;BYMONTH=3,6,9,12").unsupported).toContain("BYMONTH");
  });
});

describe("expandRrule", () => {
  it("expands daily with an interval", () => {
    expect(expand("FREQ=DAILY;INTERVAL=3;COUNT=4", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-13", "2026-08-16", "2026-08-19"]);
  });

  it("stops at UNTIL", () => {
    expect(expand("FREQ=DAILY;UNTIL=20260812", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
  });

  it("expands weekly on named days", () => {
    expect(expand("FREQ=WEEKLY;BYDAY=MO,FR;COUNT=4", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-14", "2026-08-17", "2026-08-21"]);
  });

  it("expands every other week on named days", () => {
    expect(expand("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=3", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-24", "2026-09-07"]);
  });

  it("expands weekly with no BYDAY from the start date's weekday", () => {
    expect(expand("FREQ=WEEKLY;COUNT=3", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-17", "2026-08-24"]);
  });

  it("expands monthly on the same day number", () => {
    expect(expand("FREQ=MONTHLY;COUNT=3", "2026-01-15"))
      .toEqual(["2026-01-15", "2026-02-15", "2026-03-15"]);
  });

  // A 31st does not exist in February. RFC 5545 says skip, not clamp --
  // clamping would silently move rent to the 28th.
  it("skips months that have no such day number", () => {
    expect(expand("FREQ=MONTHLY;COUNT=3", "2026-01-31"))
      .toEqual(["2026-01-31", "2026-03-31", "2026-05-31"]);
  });

  it("expands monthly on an ordinal weekday", () => {
    expect(expand("FREQ=MONTHLY;BYDAY=2TU;COUNT=3", "2026-01-13"))
      .toEqual(["2026-01-13", "2026-02-10", "2026-03-10"]);
  });

  it("expands monthly on the last weekday of the month", () => {
    expect(expand("FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", "2026-01-30"))
      .toEqual(["2026-01-30", "2026-02-27", "2026-03-27"]);
  });

  it("expands monthly on BYMONTHDAY", () => {
    expect(expand("FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3", "2026-01-01"))
      .toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
  });

  it("expands yearly", () => {
    expect(expand("FREQ=YEARLY;COUNT=3", "2026-08-22", { to: "2029-12-31" }))
      .toEqual(["2026-08-22", "2027-08-22", "2028-08-22"]);
  });

  it("skips non-leap years for a 29 February yearly rule", () => {
    expect(expand("FREQ=YEARLY;COUNT=2", "2024-02-29", { from: "2024-01-01", to: "2033-12-31" }))
      .toEqual(["2024-02-29", "2028-02-29"]);
  });

  it("returns only what falls inside the window", () => {
    const got = expand("FREQ=DAILY", "2020-01-01", { from: "2026-08-10", to: "2026-08-12" });
    expect(got).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
  });

  it("respects the max cap on an unterminated rule", () => {
    expect(expand("FREQ=DAILY", "2026-01-01", { max: 10 })).toHaveLength(10);
  });

  it("returns nothing for a rule with no FREQ", () => {
    expect(expand("COUNT=3", "2026-08-10")).toEqual([]);
  });

  it("returns nothing rather than spinning when BYDAY is unreadable", () => {
    expect(expand("FREQ=WEEKLY;BYDAY=XX,YY;COUNT=3", "2026-08-10")).toEqual([]);
  });
});

describe("parseIcs", () => {
  const withEvent = (lines) => wrap(["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n"));

  it("expands a recurring event into one entry per occurrence", () => {
    const ics = withEvent([
      "UID:a@x", "SUMMARY:Standup", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=DAILY;COUNT=3",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events.map((e) => e.date)).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
    expect(events.every((e) => e.title === "Standup")).toBe(true);
  });

  it("drops occurrences named by EXDATE", () => {
    const ics = withEvent([
      "UID:b@x", "SUMMARY:Weekly", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=DAILY;COUNT=3", "EXDATE;VALUE=DATE:20260811",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events.map((e) => e.date)).toEqual(["2026-08-10", "2026-08-12"]);
  });

  // Without this, moving one instance of a weekly meeting shows it TWICE --
  // once at the old time from the parent series, once at the new time.
  it("lets a RECURRENCE-ID override replace the occurrence it moves", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:c@x", "SUMMARY:Weekly", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=DAILY;COUNT=3", "END:VEVENT",
      "BEGIN:VEVENT", "UID:c@x", "SUMMARY:Weekly (moved)",
      "RECURRENCE-ID;VALUE=DATE:20260811", "DTSTART;VALUE=DATE:20260815", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    const byDate = Object.fromEntries(events.map((e) => [e.date, e.title]));
    expect(byDate["2026-08-11"]).toBeUndefined();
    expect(byDate["2026-08-15"]).toBe("Weekly (moved)");
    expect(events).toHaveLength(3);
  });

  it("carries the multi-day span onto every occurrence", () => {
    const ics = withEvent([
      "UID:d@x", "SUMMARY:Long", "DTSTART;VALUE=DATE:20260810",
      "DTEND;VALUE=DATE:20260812", "RRULE:FREQ=WEEKLY;COUNT=2",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events[0]).toMatchObject({ date: "2026-08-10", endDate: "2026-08-11" });
    expect(events[1]).toMatchObject({ date: "2026-08-17", endDate: "2026-08-18" });
  });

  it("still shows an event whose rule it only partly understands, and names it", () => {
    const ics = withEvent([
      "UID:e@x", "SUMMARY:Odd one", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO;COUNT=2",
    ]);
    const { events, unsupported } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events.length).toBeGreaterThan(0);
    expect(unsupported).toEqual([{ uid: "e@x", title: "Odd one", parts: ["BYSETPOS"] }]);
  });

  it("leaves a one-off outside the window out of the results", () => {
    const ics = withEvent(["UID:f@x", "SUMMARY:Old", "DTSTART;VALUE=DATE:20200101"]);
    expect(parseIcs(ics, { timezone: NY, ...WINDOW }).events).toEqual([]);
  });

  // FREQ=DAILY with neither COUNT nor UNTIL is legal .ics and expands
  // forever. The cap is what stops one such event filling the response.
  it("caps the total across the whole feed", () => {
    const ics = withEvent([
      "UID:g@x", "SUMMARY:Forever", "DTSTART;VALUE=DATE:20260101", "RRULE:FREQ=DAILY",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW, maxTotal: 50 });
    expect(events).toHaveLength(50);
  });

  it("reports skipped malformed events alongside good ones", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:h@x", "SUMMARY:Good", "DTSTART;VALUE=DATE:20260810", "END:VEVENT",
      "BEGIN:VEVENT", "UID:i@x", "SUMMARY:Bad", "END:VEVENT",
    ].join("\r\n"));
    const got = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(got.events).toHaveLength(1);
    expect(got.skipped).toBe(1);
  });
});
