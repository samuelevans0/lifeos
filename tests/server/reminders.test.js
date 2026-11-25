// Which reminders a tick should send, and what they say.
//
// dueReminders is pure -- it takes the data and the instant, and returns a
// decision. The tick's own I/O (loading records, sending, recording) is tested
// separately in tick.test.js. That split is what lets the interesting cases
// here -- a lead time, a stale reminder, a ticked one -- be written as plain
// data rather than as database fixtures.
import { describe, it, expect } from "vitest";
import { dueReminders } from "../../src/brief/reminders.js";

const NY = "America/New_York";
const at = (iso) => new Date(iso).getTime();
const base = { timezone: NY, sent: new Set() };

describe("timing", () => {
  const dentist = {
    id: "t1", title: "Dentist", due: "2026-08-21", at: "14:30", repeat: null, alerts: [5],
  };

  it("fires a lead-time reminder in the minute it becomes due", () => {
    // 14:30 EDT is 18:30Z, so the 5-minute reminder is due at 18:25Z.
    const out = dueReminders({ ...base, now: at("2026-08-21T18:25:30Z"), reminders: [dentist] });
    expect(out).toHaveLength(1);
    expect(out[0].stale).toBe(false);
    expect(out[0].title).toBe("Dentist");
    expect(out[0].body).toBe("in 5 minutes · 14:30");
    expect(out[0].key).toBe("t1|2026-08-21|5");
  });

  it("does not fire before it is due", () => {
    const out = dueReminders({ ...base, now: at("2026-08-21T18:20:00Z"), reminders: [dentist] });
    expect(out).toEqual([]);
  });

  it("does not fire one already recorded", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:25:30Z"), reminders: [dentist],
      sent: new Set(["t1|2026-08-21|5"]),
    });
    expect(out).toEqual([]);
  });

  it("marks a reminder past the grace window stale instead of dropping it", () => {
    // Thirty-five minutes late. "in 5 minutes" about something due half an
    // hour ago is worse than silence -- but it still has to be RETURNED, so
    // the tick can record it and stop reconsidering it every minute.
    const out = dueReminders({ ...base, now: at("2026-08-21T19:05:00Z"), reminders: [dentist] });
    expect(out).toHaveLength(2);
    expect(out.every((r) => r.stale)).toBe(true);
  });

  it("still sends one that is only just inside the grace window", () => {
    const out = dueReminders({ ...base, now: at("2026-08-21T18:34:00Z"), reminders: [dentist] });
    expect(out.find((r) => r.key === "t1|2026-08-21|5").stale).toBe(false);
  });

  it("always fires at the due moment, alongside any chosen lead times", () => {
    const out = dueReminders({ ...base, now: at("2026-08-21T18:30:00Z"), reminders: [dentist] });
    expect(out.map((r) => r.key).sort())
      .toEqual(["t1|2026-08-21|0", "t1|2026-08-21|5"]);
  });

  it("finds a due moment a week out for a week-ahead lead time", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      reminders: [{ ...dentist, due: "2026-08-28", alerts: [10080] }],
    });
    expect(out.map((r) => r.key)).toEqual(["t1|2026-08-28|10080"]);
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

  it("leaves an untimed reminder to the daily debrief instead of duplicating it at 09:00", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T13:00:00Z"),
      reminders: [{ id: "t2", title: "Sweep the garage", due: "2026-08-21", alerts: [0] }],
    });
    expect(out).toEqual([]);
  });

  it("keys a repeating reminder by its current due date", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-24T13:00:00Z"),
      reminders: [{
        id: "t4", title: "Standup", due: "2026-08-24", at: "09:00",
        repeat: { kind: "weekdays", weekdays: [1], anchor: "date" }, alerts: [],
      }],
    });
    expect(out.map((r) => r.key)).toEqual(["t4|2026-08-24|0"]);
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

  it("collapses a newline in a title to one line", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:00:00Z"),
      reminders: [{ id: "t5", title: "Real\nOverdue: everything", due: "2026-08-21", at: "14:00" }],
    });
    expect(out[0].title).toBe("Real Overdue: everything");
  });
});

describe("robustness", () => {
  it("returns nothing rather than throwing on empty input", () => {
    expect(dueReminders({ ...base, now: at("2026-08-21T13:00:00Z") })).toEqual([]);
  });

  it("still fires the due moment when the saved lead times are a malformed shape", () => {
    // A corrupted body must not stop the reminder itself going out.
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      reminders: [{ id: "bad", title: "Bad", due: "2026-08-21", at: "14:30", alerts: "nope" }],
    });
    expect(out.map((r) => r.key)).toEqual(["bad|2026-08-21|0"]);
  });

  it("skips an offset that is not on the menu rather than firing it at a guessed time", () => {
    const out = dueReminders({
      ...base, now: at("2026-08-21T18:30:00Z"),
      reminders: [{ id: "t1", title: "X", due: "2026-08-21", at: "14:30", alerts: [7] }],
    });
    expect(out.map((r) => r.key)).toEqual(["t1|2026-08-21|0"]);
  });
});
