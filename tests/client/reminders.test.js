// Reminder offsets, their labels, and the instant one actually fires at.
//
// The DST cases are the point of this file. Phase 3 spent real time on
// zonedToUtc resolving a spring-forward gap the wrong way; a reminder computed
// by a second, naive route would disagree with the agenda row it belongs to,
// and nothing on screen would say why.
import { describe, it, expect } from "vitest";
import {
  offsetsFor, normaliseReminders, fireInstant, describeLead, reminderLabel,
  ReminderValidationError, ALL_DAY_HOUR, GRACE_MS,
} from "../../client/core/reminders.js";

const NY = "America/New_York";

describe("the menus", () => {
  it("offers minutes for a timed occurrence, starting at the start", () => {
    expect(offsetsFor(false).map((o) => o.value))
      .toEqual([0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080]);
  });

  it("offers whole days for an all-day occurrence", () => {
    expect(offsetsFor(true).map((o) => o.value)).toEqual([0, 1, 2, 7]);
  });

  it("does not confuse 'at start' with 'on the day' -- they share the value 0", () => {
    // The unit is decided by the occurrence, never by the sign of the number.
    // A negative-means-days encoding was designed and rejected exactly here:
    // -0 === 0 in JavaScript, so the two would have been the same value.
    expect(describeLead(0, false)).toBe("now");
    expect(describeLead(0, true)).toBe("today");
    expect(reminderLabel(0, false)).toBe("At start");
    expect(reminderLabel(0, true)).toBe("On the day");
  });

  it("reads back every offset it offers", () => {
    for (const allDay of [true, false]) {
      for (const { value } of offsetsFor(allDay)) {
        expect(reminderLabel(value, allDay)).toBeTruthy();
        expect(describeLead(value, allDay)).toBeTruthy();
      }
    }
  });
});

describe("normaliseReminders", () => {
  it("sorts and dedupes", () => {
    expect(normaliseReminders([30, 0, 30, 5], false)).toEqual([0, 5, 30]);
  });

  it("refuses an offset that is not on the menu", () => {
    expect(() => normaliseReminders([7], false)).toThrow(ReminderValidationError);
  });

  it("refuses a minutes offset on an all-day occurrence", () => {
    expect(() => normaliseReminders([30], true)).toThrow(ReminderValidationError);
  });

  it("treats an empty or absent list as no reminders", () => {
    expect(normaliseReminders([], false)).toEqual([]);
    expect(normaliseReminders(undefined, false)).toEqual([]);
    expect(normaliseReminders(null, false)).toEqual([]);
  });

  it("refuses a non-list rather than coercing one", () => {
    expect(() => normaliseReminders(5, false)).toThrow(ReminderValidationError);
    expect(() => normaliseReminders("0", false)).toThrow(ReminderValidationError);
  });
});

describe("fireInstant", () => {
  it("fires at the start for offset 0", () => {
    const at = fireInstant({ date: "2026-08-21", start: "14:30", allDay: false, offset: 0, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-08-21T18:30:00.000Z"); // EDT, UTC-4
  });

  it("subtracts the offset in minutes", () => {
    const at = fireInstant({ date: "2026-08-21", start: "14:30", allDay: false, offset: 5, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-08-21T18:25:00.000Z");
  });

  it("fires an all-day reminder at 09:00 local, N days earlier", () => {
    const at = fireInstant({ date: "2026-08-21", start: null, allDay: true, offset: 2, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-08-19T13:00:00.000Z"); // 09:00 EDT
    expect(ALL_DAY_HOUR).toBe("09:00");
  });

  it("resolves an event inside a spring-forward gap the way the calendar does", () => {
    // 2026-03-08 02:30 America/New_York does not exist. zonedToUtc settles it
    // with the pre-transition offset, and this must agree -- the reminder and
    // the agenda row have to be the same moment.
    const at = fireInstant({ date: "2026-03-08", start: "02:30", allDay: false, offset: 0, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });

  it("keeps every all-day reminder at 09:00 local across a DST change", () => {
    // The clocks go back on 2026-11-01. Both of these fire at 09:00 in New
    // York -- one before the change and one after -- so their UTC instants
    // differ by an hour more than the calendar days between them.
    //
    // That only holds because fireInstant shifts the DATE and then converts.
    // Converting first and subtracting whole days of milliseconds would drift
    // the earlier one to 08:00 local.
    const twoDays = fireInstant({ date: "2026-11-03", start: null, allDay: true, offset: 2, timezone: NY });
    const aWeek = fireInstant({ date: "2026-11-03", start: null, allDay: true, offset: 7, timezone: NY });
    expect(new Date(twoDays).toISOString()).toBe("2026-11-01T14:00:00.000Z"); // 09:00 EST
    expect(new Date(aWeek).toISOString()).toBe("2026-10-27T13:00:00.000Z"); // 09:00 EDT
  });

  it("treats a timed 1-day offset as 24 real hours, not as the same clock time", () => {
    // Deliberately the opposite of the all-day case above. A 14:30 meeting on
    // 2026-11-01 (EST) reminded "1 day before" fires at 15:30 on 31 October
    // (EDT) -- because what that offset means is how much time you have left,
    // not a time of day.
    const start = fireInstant({ date: "2026-11-01", start: "14:30", allDay: false, offset: 0, timezone: NY });
    const dayBefore = fireInstant({ date: "2026-11-01", start: "14:30", allDay: false, offset: 1440, timezone: NY });
    expect(new Date(dayBefore).toISOString()).toBe("2026-10-31T19:30:00.000Z");
    expect(start - dayBefore).toBe(24 * 60 * 60 * 1000);
  });

  it("exposes a grace window of ten minutes", () => {
    expect(GRACE_MS).toBe(10 * 60 * 1000);
  });
});
