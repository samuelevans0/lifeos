// The two rules he asked for after living with reminders for a fortnight:
//
//   "Reminders with a date and no time should not be reminded of any time
//    besides the day of. Those that have a time should automatically have
//    'at the time of the reminder' selected to be reminded."
//
//   "Show repeating reminders on future dates."
//
// Both are decisions rather than drawings, so both are pinned here rather than
// left to the browser harness. The second one has a wrong answer that looks
// right -- expanding everywhere, including the push pass -- and the test that
// says so is the one at the bottom of this file.
import { describe, it, expect } from "vitest";
import {
  reminderOptionsFor, reminderLockedFor, reminderAlertNote, offsetsFor, ALL_DAY_HOUR,
} from "../../client/core/reminders.js";
import { buildAgendaIndex } from "../../client/core/expand.js";
import { reminderFromFormValues } from "../../client/ui/reminder-form.js";
import { dueReminders } from "../../src/brief/reminders.js";

const NY = "America/New_York";

describe("what a reminder's alert menu offers", () => {
  it("offers an untimed reminder nothing at all", () => {
    // The whole of "should not be reminded of any time besides the day of".
    // An all-day EVENT still gets its lead times -- knowing about Friday's
    // holiday on Monday is the point of one.
    expect(reminderOptionsFor(true)).toEqual([]);
    expect(offsetsFor(true).map((o) => o.value)).toEqual([0, 1, 2, 7]);
  });

  it("says in words what happens instead, since the control is gone", () => {
    expect(reminderAlertNote(true)).toBe(`On the day, at ${ALL_DAY_HOUR}.`);
    expect(reminderAlertNote(false)).toBe("");
  });

  it("locks the due moment on for a timed reminder rather than offering it", () => {
    // It always fired -- src/brief/reminders.js adds offset 0 whatever the
    // record says. Offering it as a chip was a control that did nothing in
    // either position.
    expect(reminderLockedFor(false)).toEqual([{ value: 0, label: "At the time" }]);
    expect(reminderOptionsFor(false).map((o) => o.value)).not.toContain(0);
  });

  it("still offers the lead times before a timed reminder", () => {
    expect(reminderOptionsFor(false).map((o) => o.value))
      .toEqual([5, 10, 15, 30, 60, 120, 1440, 2880, 10080]);
  });
});

describe("saving a reminder", () => {
  const base = { title: "Wash the sleepmask", due: "2026-09-01" };

  it("drops every alert from an untimed one, even one passed in by hand", () => {
    const body = reminderFromFormValues({ ...base, timed: false, alerts: [1, 7] });
    expect(body.alerts).toEqual([]);
    expect(body.at).toBe(null);
  });

  it("keeps the chosen lead times on a timed one", () => {
    // Unsorted on purpose: ordering is the picker's job (read() runs them
    // through normaliseReminders) and the model's normalise() sorts again on
    // the way to storage. This function's contract is only which offsets
    // survive the timed/untimed decision.
    const body = reminderFromFormValues({ ...base, timed: true, at: "18:30", alerts: [30, 5] });
    expect([...body.alerts].sort((a, b) => a - b)).toEqual([5, 30]);
  });
});

const rem = (over = {}) => ({
  id: "r1", title: "Wash the sleepmask", due: "2026-08-10",
  at: null, repeat: null, alerts: [], notes: "", completedAt: null, ...over,
});

describe("repeating reminders on future dates", () => {
  it("draws only the current occurrence when it is not asked to expand", () => {
    const index = buildAgendaIndex({
      from: "2026-08-01", to: "2026-08-31",
      reminders: [rem({ repeat: { kind: "days", n: 14 } })],
    });
    expect([...index.keys()]).toEqual(["2026-08-10"]);
  });

  it("draws the future turns when it is", () => {
    const index = buildAgendaIndex({
      from: "2026-08-01", to: "2026-09-10",
      reminders: [rem({ repeat: { kind: "days", n: 14 } })],
      expandReminders: true,
    });
    expect([...index.keys()].sort()).toEqual(["2026-08-10", "2026-08-24", "2026-09-07"]);
  });

  it("marks every turn but the real one as projected", () => {
    const index = buildAgendaIndex({
      from: "2026-08-01", to: "2026-09-10",
      reminders: [rem({ repeat: { kind: "days", n: 14 } })],
      expandReminders: true,
    });
    expect(index.get("2026-08-10")[0].projected).toBe(false);
    expect(index.get("2026-08-24")[0].projected).toBe(true);
    expect(index.get("2026-09-07")[0].projected).toBe(true);
  });

  it("leaves a one-off alone whether or not it is asked to expand", () => {
    for (const expandReminders of [false, true]) {
      const index = buildAgendaIndex({
        from: "2026-08-01", to: "2026-08-31", reminders: [rem()], expandReminders,
      });
      expect([...index.keys()]).toEqual(["2026-08-10"]);
      expect(index.get("2026-08-10")[0].projected).toBe(false);
    }
  });

  it("still hides a completed one", () => {
    const index = buildAgendaIndex({
      from: "2026-08-01", to: "2026-09-10",
      reminders: [rem({ repeat: { kind: "days", n: 14 }, completedAt: 1 })],
      expandReminders: true,
    });
    expect(index.size).toBe(0);
  });
});

describe("what the push pass does with all of this", () => {
  // 2026-08-10 09:00 in New York.
  const nineAm = Date.UTC(2026, 7, 10, 13, 0, 0);

  it("fires an untimed reminder on the day and ignores a stored lead time", () => {
    // The record still carries "1 day before" -- written before the rule
    // existed, and living on every device that ever synced it. The decision
    // has to be made HERE, not by a migration that would have to find them
    // all.
    const out = dueReminders({
      now: nineAm, timezone: NY,
      reminders: [rem({ alerts: [1] })],
    });
    expect(out.map((r) => r.key)).toEqual(["r1|2026-08-10|0"]);
  });

  it("would have fired it a day early before that rule", () => {
    // The regression this pins: at 09:00 on the 9th, offset 1 is due.
    const dayBefore = Date.UTC(2026, 7, 9, 13, 0, 0);
    const out = dueReminders({
      now: dayBefore, timezone: NY,
      reminders: [rem({ alerts: [1] })],
    });
    expect(out).toEqual([]);
  });

  it("keeps a timed reminder's lead times, and adds the due moment it never asked for", () => {
    const out = dueReminders({
      now: Date.UTC(2026, 7, 10, 22, 0, 0), // 18:00 NY
      timezone: NY,
      reminders: [rem({ at: "18:00", alerts: [30] })],
    });
    expect(out.map((r) => r.key).sort())
      .toEqual(["r1|2026-08-10|0", "r1|2026-08-10|30"]);
  });

  it("does NOT buzz about a repeating reminder's future turns", () => {
    // The wrong version of "show repeating reminders on future dates" expands
    // everywhere. A daily reminder left unticked would then alert every
    // morning while still being overdue from the first one -- which turns
    // "stays until it is ticked" into a nag. Only the occurrence he has
    // actually reached is a candidate.
    const out = dueReminders({
      now: nineAm, timezone: NY,
      reminders: [rem({ repeat: { kind: "days", n: 1 } })],
    });
    expect(out.map((r) => r.key)).toEqual(["r1|2026-08-10|0"]);
  });
});
