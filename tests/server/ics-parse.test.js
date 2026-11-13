// The .ics lexer. Every case below is a real property of RFC 5545 that a
// naive split("\n") + indexOf(":") gets wrong.
import { describe, it, expect } from "vitest";
import {
  unfold, parseLine, unescapeText, parseDuration, parseIcsDate, parseVevents,
} from "../../src/lib/ics.js";

const NY = "America/New_York";

const wrap = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR\r\n`;

describe("unfold", () => {
  it("joins a continuation line to the one before it", () => {
    expect(unfold("SUMMARY:Hello\r\n  world\r\n")).toEqual(["SUMMARY:Hello world"]);
  });

  it("joins a tab continuation too", () => {
    expect(unfold("SUMMARY:Hel\r\n\tlo")).toEqual(["SUMMARY:Hello"]);
  });

  // Folds land wherever octet 75 falls, including mid-word and mid-escape.
  // Unfolding therefore has to happen before ANY other parsing.
  it("reassembles a word split across a fold", () => {
    expect(unfold("SUMMARY:Appoint\r\n ment")).toEqual(["SUMMARY:Appointment"]);
  });

  it("handles bare LF and bare CR line endings", () => {
    expect(unfold("A:1\nB:2")).toEqual(["A:1", "B:2"]);
    expect(unfold("A:1\rB:2")).toEqual(["A:1", "B:2"]);
  });
});

describe("parseLine", () => {
  it("splits name, params and value", () => {
    expect(parseLine("DTSTART;TZID=America/New_York:20260822T140000")).toEqual({
      name: "DTSTART",
      params: { TZID: "America/New_York" },
      value: "20260822T140000",
    });
  });

  it("does not split on a colon inside a quoted parameter", () => {
    const got = parseLine('ATTENDEE;CN="Smith:Jones":mailto:x@y.z');
    expect(got.name).toBe("ATTENDEE");
    expect(got.params.CN).toBe("Smith:Jones");
    expect(got.value).toBe("mailto:x@y.z");
  });

  it("uppercases the property name and the parameter name", () => {
    expect(parseLine("dtstart;value=DATE:20260822").name).toBe("DTSTART");
    expect(parseLine("dtstart;value=DATE:20260822").params.VALUE).toBe("DATE");
  });

  it("keeps a value that itself contains colons", () => {
    expect(parseLine("URL:https://example.com/a:b").value).toBe("https://example.com/a:b");
  });
});

describe("unescapeText", () => {
  it("unescapes the sequences RFC 5545 defines", () => {
    expect(unescapeText("Coffee\\, then gym")).toBe("Coffee, then gym");
    expect(unescapeText("a\\;b")).toBe("a;b");
    expect(unescapeText("a\\\\b")).toBe("a\\b");
    expect(unescapeText("line1\\nline2")).toBe("line1\nline2");
    expect(unescapeText("line1\\Nline2")).toBe("line1\nline2");
  });

  it("leaves an unknown escape as the literal character", () => {
    expect(unescapeText("a\\qb")).toBe("aqb");
  });

  it("does not choke on a trailing backslash", () => {
    expect(unescapeText("abc\\")).toBe("abc\\");
  });
});

describe("parseDuration", () => {
  it("reads weeks, days, hours and minutes", () => {
    expect(parseDuration("PT1H")).toBe(60);
    expect(parseDuration("PT30M")).toBe(30);
    expect(parseDuration("PT1H30M")).toBe(90);
    expect(parseDuration("P1D")).toBe(1440);
    expect(parseDuration("P1DT2H")).toBe(1560);
    expect(parseDuration("P1W")).toBe(10080);
  });

  it("returns null for something it cannot read", () => {
    expect(parseDuration("banana")).toBeNull();
  });
});

describe("parseIcsDate", () => {
  it("reads an all-day date", () => {
    expect(parseIcsDate("20260822", { VALUE: "DATE" }, NY))
      .toEqual({ date: "2026-08-22", time: null, allDay: true });
  });

  it("converts a UTC timestamp into his timezone", () => {
    expect(parseIcsDate("20260822T180000Z", {}, NY))
      .toEqual({ date: "2026-08-22", time: "14:00", allDay: false });
  });

  it("converts a TZID timestamp from another zone", () => {
    expect(parseIcsDate("20260822T140000", { TZID: "Europe/London" }, NY))
      .toEqual({ date: "2026-08-22", time: "09:00", allDay: false });
  });

  it("leaves a floating timestamp as wall clock", () => {
    expect(parseIcsDate("20260822T140000", {}, NY))
      .toEqual({ date: "2026-08-22", time: "14:00", allDay: false });
  });

  // A bad TZID makes Intl throw a RangeError. One unparseable zone must not
  // take the whole calendar down, so it degrades to floating.
  it("falls back to floating when the TZID is not a real zone", () => {
    expect(parseIcsDate("20260822T140000", { TZID: "Mars/Olympus" }, NY))
      .toEqual({ date: "2026-08-22", time: "14:00", allDay: false });
  });

  it("returns null for a value it cannot read", () => {
    expect(parseIcsDate("not-a-date", {}, NY)).toBeNull();
  });
});

describe("parseVevents", () => {
  it("reads a plain timed event", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:a@x", "SUMMARY:Dentist", "LOCATION:Main St",
      "DTSTART:20260822T180000Z", "DTEND:20260822T190000Z", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      uid: "a@x", title: "Dentist", location: "Main St",
      date: "2026-08-22", start: "14:00", end: "15:00", allDay: false,
    });
  });

  // THE off-by-one that every naive .ics reader ships. DTEND on an all-day
  // event is EXCLUSIVE: a one-day event on the 22nd ends on the 23rd. Read
  // it literally and every all-day event in the feed renders a day too long.
  it("treats an all-day DTEND as exclusive", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:b@x", "SUMMARY:Holiday",
      "DTSTART;VALUE=DATE:20260822", "DTEND;VALUE=DATE:20260823", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events[0]).toMatchObject({ date: "2026-08-22", endDate: "2026-08-22", allDay: true });
  });

  it("keeps a genuinely multi-day all-day event multi-day", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:c@x", "SUMMARY:Trip",
      "DTSTART;VALUE=DATE:20260822", "DTEND;VALUE=DATE:20260825", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events[0]).toMatchObject({ date: "2026-08-22", endDate: "2026-08-24" });
  });

  it("defaults endDate to the start day when DTEND is absent", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:d@x", "SUMMARY:Point",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events[0].endDate).toBe("2026-08-22");
  });

  it("computes the end from DURATION when there is no DTEND", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:e@x", "SUMMARY:Standup",
      "DTSTART:20260822T130000Z", "DURATION:PT45M", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events[0]).toMatchObject({
      start: "09:00", end: "09:45",
    });
  });

  it("unescapes text properties", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:f@x", "SUMMARY:Coffee\\, then gym",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events[0].title).toBe("Coffee, then gym");
  });

  it("drops a cancelled event", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:g@x", "SUMMARY:Off", "STATUS:CANCELLED",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events).toHaveLength(0);
  });

  it("skips nested VALARM and standalone VTIMEZONE blocks wholesale", () => {
    const ics = wrap([
      "BEGIN:VTIMEZONE", "TZID:America/New_York",
      "BEGIN:DAYLIGHT", "DTSTART:20260308T020000", "END:DAYLIGHT", "END:VTIMEZONE",
      "BEGIN:VEVENT", "UID:h@x", "SUMMARY:Real", "DTSTART;VALUE=DATE:20260822",
      "BEGIN:VALARM", "TRIGGER:-PT15M", "SUMMARY:Not this one", "END:VALARM",
      "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events).toHaveLength(1);
    expect(events[0].title).toBe("Real");
  });

  it("skips one malformed event and keeps the good ones either side", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:i@x", "SUMMARY:Before", "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
      "BEGIN:VEVENT", "UID:j@x", "SUMMARY:No start at all", "END:VEVENT",
      "BEGIN:VEVENT", "UID:k@x", "SUMMARY:After", "DTSTART;VALUE=DATE:20260824", "END:VEVENT",
    ].join("\r\n"));
    const { events, skipped } = parseVevents(ics, { timezone: NY });
    expect(events.map((e) => e.title)).toEqual(["Before", "After"]);
    expect(skipped).toBe(1);
  });

  it("carries RRULE, EXDATE and RECURRENCE-ID through untouched for Task 6", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:l@x", "SUMMARY:Weekly",
      "DTSTART;VALUE=DATE:20260822", "RRULE:FREQ=WEEKLY;COUNT=3",
      "EXDATE;VALUE=DATE:20260829", "END:VEVENT",
    ].join("\r\n"));
    const e = parseVevents(ics, { timezone: NY }).events[0];
    expect(e.rrule).toBe("FREQ=WEEKLY;COUNT=3");
    expect(e.exdates).toEqual(["2026-08-29"]);
    expect(e.recurrenceId).toBeNull();
  });

  // A hostile feed is the realistic threat model: the URL is his, but the
  // CONTENT is written by whoever creates events in that calendar. The
  // parser's job is to pass text through unchanged; keeping it out of the
  // DOM is the view's job, via textContent. Asserting the literal here is
  // what makes that contract explicit.
  it("passes hostile text through as literal text, neither executing nor mangling it", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:m@x",
      "SUMMARY:<script>alert(1)</script>",
      "LOCATION:javascript:alert(2)",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    const e = parseVevents(ics, { timezone: NY }).events[0];
    expect(e.title).toBe("<script>alert(1)</script>");
    expect(e.location).toBe("javascript:alert(2)");
  });

  it("returns nothing for empty or non-calendar input", () => {
    expect(parseVevents("", { timezone: NY }).events).toEqual([]);
    expect(parseVevents("hello world", { timezone: NY }).events).toEqual([]);
  });
});
