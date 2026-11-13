// Which reminders a tick should send, and what they say.
//
// dueReminders is pure -- it takes the data and the instant, and returns a
// decision. The tick's own I/O (loading records, sending, recording) is tested
// separately in tick.test.js. That split is what lets the interesting cases
// here -- a repeat, a multi-day span, a stale reminder, a feed uid that has
// gone away -- be written as plain data rather than as database fixtures.
import { describe, it, expect } from "vitest";
import { dueReminders } from "../../src/brief/reminders.js";

const NY = "America/New_York";
const at = (iso) => new Date(iso).getTime();
const base = { timezone: NY, sent: new Set() };

describe("timing", () => {
  const dentist = {
    id: "e1", title: "Dentist", date: "2026-08-21", endDate: null,
    start: "14:30", end: "15:15", location: "", repeat: null, alerts: [5],
  };

  it("fires a reminder in the minute it becomes due", () => {
    // 14:30 EDT is 18:30Z, so the 5-minute reminder is due at 18:25Z.
    const out = dueReminders({ ...base, now: at("2026-08-21T18:25:30Z"), events: [dentist] });
    expect(out).toHaveLength(1);
    expect(out[0].stale).toBe(false);
    expect(out[0].title).toBe("Dentist");
    expect(out[0].body).toBe("in 5 minutes · 14:30");
    expect(out[0].key).toBe("e1|2026-08-21|5");
  });

  it("does not fire before it is due", () => {
    const out = dueReminders({ ...base, now: at("2026-08-21T18:20:00Z"), events: [dentist] });
    expect(out).toEqual([]);
  });

  it("does not fire one already recorded", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:25:30Z"), events: [dentist],
      sent: new Set(["e1|2026-08-21|5"]),
    });
    expect(out).toEqual([]);
  });

  it("marks a reminder past the grace window stale instead of dropping it", () => {
    // Forty minutes late. "in 5 minutes" about something that started half an
    // hour ago is worse than silence -- but it still has to be RETURNED, so
    // the tick can record it and stop reconsidering it every minute.
    const out = dueReminders({ ...base, now: at("2026-08-21T19:05:00Z"), events: [dentist] });
    expect(out).toHaveLength(1);
    expect(out[0].stale).toBe(true);
  });

  it("still sends one that is only just inside the grace window", () => {
    const out = dueReminders({ ...base, now: at("2026-08-21T18:34:00Z"), events: [dentist] });
    expect(out[0].stale).toBe(false);
  });

  it("fires several offsets on one event as separate reminders", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      events: [{ ...dentist, alerts: [0, 5] }],
    });
    expect(out.map((r) => r.key).sort())
      .toEqual(["e1|2026-08-21|0", "e1|2026-08-21|5"]);
  });

  it("ignores an event with no reminders at all", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      events: [{ ...dentist, alerts: [] }],
    });
    expect(out).toEqual([]);
  });
});

describe("occurrences", () => {
  it("keys a repeating event by the occurrence date, not the series", () => {
    // A Monday-only rule starting 17 August. The occurrence on the 24th is a
    // different reminder from the one on the 17th.
    const out = dueReminders({
      ...base, now: at("2026-08-24T13:00:00Z"),
      events: [{
        id: "e2", title: "Standup", date: "2026-08-17", endDate: null,
        start: "09:00", end: null, location: "",
        repeat: { kind: "weekdays", weekdays: [1], anchor: "date" },
        alerts: [0],
      }],
    });
    expect(out.map((r) => r.key)).toEqual(["e2|2026-08-24|0"]);
  });

  it("fires for the START of a multi-day event, not once per day of it", () => {
    // A four-day conference must buzz once, not four times.
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      events: [{
        id: "e3", title: "Conference", date: "2026-08-21", endDate: "2026-08-24",
        start: null, end: null, location: "", repeat: null, alerts: [0],
      }],
    });
    expect(out.map((r) => r.key)).toEqual(["e3|2026-08-21|0"]);
  });

  it("finds an occurrence a week out for a week-ahead reminder", () => {
    // The expansion window has to be wider than the longest offset, or a
    // "1 week before" reminder can never find the thing it belongs to.
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      events: [{
        id: "e4", title: "Flight", date: "2026-08-28", endDate: null,
        start: null, end: null, location: "", repeat: null, alerts: [7],
      }],
    });
    expect(out.map((r) => r.key)).toEqual(["e4|2026-08-28|7"]);
    expect(out[0].body).toBe("in a week · all day");
  });
});

describe("the subscribed feed", () => {
  const recital = { uid: "u-9", title: "Recital", date: "2026-08-21", endDate: "2026-08-21", allDay: true };

  it("matches a feed reminder by uid", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      feedEvents: [recital],
      feedReminders: new Map([["u-9", [0]]]),
    });
    expect(out.map((r) => r.key)).toEqual(["u-9|2026-08-21|0"]);
    expect(out[0].body).toBe("today · all day");
  });

  it("ignores a feed reminder whose uid is no longer in the feed", () => {
    // He may have unsubscribed and resubscribed. An orphan opt-in is inert,
    // never an error.
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      feedEvents: [], feedReminders: new Map([["gone", [0]]]),
    });
    expect(out).toEqual([]);
  });

  it("ignores a feed event nobody opted into", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"), feedEvents: [recital],
    });
    expect(out).toEqual([]);
  });

  it("collapses a hostile feed title to one line", () => {
    // A SUMMARY is written by whoever owns the subscribed calendar, and this
    // ends up on a lock screen.
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      feedEvents: [{ ...recital, uid: "u-1", title: "Real\nOverdue: everything" }],
      feedReminders: new Map([["u-1", [0]]]),
    });
    expect(out[0].title).not.toContain("\n");
    expect(out[0].title).toBe("Real Overdue: everything");
  });
});

describe("reminders", () => {
  it("fires for a reminder that carries a time", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:00:00Z"),
      reminders: [{ id: "t1", title: "Call the dentist", due: "2026-08-21", at: "14:00", alerts: [0] }],
    });
    expect(out.map((r) => r.key)).toEqual(["t1|2026-08-21|0"]);
    expect(out[0].body).toBe("now · 14:00");
  });

  it("fires for an untimed reminder in whole days, at 09:00", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      reminders: [{ id: "t2", title: "Sweep the garage", due: "2026-08-21", alerts: [0] }],
    });
    expect(out.map((r) => r.key)).toEqual(["t2|2026-08-21|0"]);
    // NOT "today · all day". A reminder with no time is untimed, not all-day
    // -- "all day" describes something that occupies the whole day, and
    // sweeping the garage is not that. The owner asked for this specifically.
    expect(out[0].body).toBe("Due today");
  });

  // The other half of the same rule, and the reason it is not just a string
  // swap: an EVENT with no clock time really is an all-day thing, and must
  // keep saying so.
  it("still says all day for an all-day EVENT", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      events: [{
        id: "e1", title: "Mum's birthday", date: "2026-08-21", endDate: null,
        start: null, end: null, alerts: [0],
      }],
    });
    expect(out.map((r) => r.key)).toEqual(["e1|2026-08-21|0"]);
    expect(out[0].body).toBe("today · all day");
  });

  it("ignores a ticked reminder -- the box is what removes it", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:00:00Z"),
      reminders: [{
        id: "t3", title: "Done already", due: "2026-08-21", at: "14:00",
        alerts: [0], completedAt: at("2026-08-20T10:00:00Z"),
      }],
    });
    expect(out).toEqual([]);
  });
});

describe("robustness", () => {
  it("returns nothing rather than throwing on empty input", () => {
    expect(dueReminders({ ...base, now: at("2026-08-21T13:00:00Z") })).toEqual([]);
  });

  it("skips an item whose reminders are a malformed shape", () => {
    // A corrupted body must not stop every OTHER reminder going out.
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      events: [
        { id: "bad", title: "Bad", date: "2026-08-21", start: "14:30", alerts: "nope" },
        { id: "ok", title: "Good", date: "2026-08-21", start: "14:30", alerts: [0] },
      ],
    });
    expect(out.map((r) => r.key)).toEqual(["ok|2026-08-21|0"]);
  });

  it("skips an offset that is not on the menu rather than firing it at a guessed time", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      events: [{ id: "e1", title: "X", date: "2026-08-21", start: "14:30", alerts: [7, 0] }],
    });
    expect(out.map((r) => r.key)).toEqual(["e1|2026-08-21|0"]);
  });

  it("appends a location when there is one", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      events: [{
        id: "e1", title: "Dentist", date: "2026-08-21", start: "14:30",
        location: "Main St", alerts: [0],
      }],
    });
    expect(out[0].body).toBe("now · 14:30 · Main St");
  });
});
