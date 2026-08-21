// Reminder offsets: what the menus offer, what a stored value means, and the
// instant one actually fires at. Pure -- no DOM, no clock, no network. Shared
// by the forms (client/ui/reminder-picker.js) and by the server's tick pass
// (src/brief/reminders.js), because the push and the screen have to agree
// about when something is.
//
// THE UNIT OF AN OFFSET IS DECIDED BY THE OCCURRENCE, NOT BY THE NUMBER:
// minutes when it has a start time, whole days when it does not. One field, no
// sign convention.
//
// A negative-means-days encoding was designed and rejected during the spec
// review, for one concrete reason: -0 === 0 in JavaScript. "On the day" and
// "at start" would have been literally the same stored value, and every test
// written against the numbers rather than the behaviour would have passed.

import { addDays, zonedToUtc } from "../../shared/civil.js";

export class ReminderValidationError extends Error {}

// All-day reminders have no start time to count back from, so they land at a
// fixed hour. 09:00 rather than midnight: a notification at 00:00 about
// something happening today is technically correct and useless.
export const ALL_DAY_HOUR = "09:00";

// How late a reminder may be and still be worth sending. See src/brief/
// reminders.js -- anything older is recorded as sent WITHOUT being sent,
// because "in 5 minutes" about something that started half an hour ago is
// worse than silence.
export const GRACE_MS = 10 * 60 * 1000;

export const TIMED_OFFSETS = [
  { value: 0, label: "At start" },
  { value: 5, label: "5 min before" },
  { value: 10, label: "10 min before" },
  { value: 15, label: "15 min before" },
  { value: 30, label: "30 min before" },
  { value: 60, label: "1 hour before" },
  { value: 120, label: "2 hours before" },
  { value: 1440, label: "1 day before" },
  { value: 2880, label: "2 days before" },
  { value: 10080, label: "1 week before" },
];

export const ALL_DAY_OFFSETS = [
  { value: 0, label: "On the day" },
  { value: 1, label: "1 day before" },
  { value: 2, label: "2 days before" },
  { value: 7, label: "1 week before" },
];

export function offsetsFor(allDay) {
  return allDay ? ALL_DAY_OFFSETS : TIMED_OFFSETS;
}

export function reminderLabel(offset, allDay) {
  const hit = offsetsFor(allDay).find((o) => o.value === offset);
  return hit ? hit.label : `${offset}`;
}

// What the notification body says. Distinct from reminderLabel: the form asks
// you to pick "5 min before", the push tells you it is "in 5 minutes".
const TIMED_LEAD = {
  0: "now",
  5: "in 5 minutes",
  10: "in 10 minutes",
  15: "in 15 minutes",
  30: "in 30 minutes",
  60: "in an hour",
  120: "in 2 hours",
  1440: "tomorrow",
  2880: "in 2 days",
  10080: "in a week",
};

const ALL_DAY_LEAD = {
  0: "today",
  1: "tomorrow",
  2: "in 2 days",
  7: "in a week",
};

export function describeLead(offset, allDay) {
  const table = allDay ? ALL_DAY_LEAD : TIMED_LEAD;
  return Object.hasOwn(table, offset) ? table[offset] : reminderLabel(offset, allDay);
}

// Sorted, deduped, and every value checked against the menu it claims to come
// from. BLOCKS rather than normalising, the line this codebase settled on for
// repeat rules in Phase 1.1: a save that quietly decides what you meant is its
// own kind of surprise. An unknown offset here would sit in a record forever,
// firing at a time nobody chose or never firing at all.
export function normaliseReminders(values, allDay) {
  if (values === undefined || values === null) return [];
  if (!Array.isArray(values)) {
    throw new ReminderValidationError("Reminders must be a list.");
  }

  const allowed = new Set(offsetsFor(allDay).map((o) => o.value));
  const out = [];
  for (const raw of values) {
    const value = Number(raw);
    if (!Number.isInteger(value) || !allowed.has(value)) {
      throw new ReminderValidationError(
        allDay
          ? "An all-day reminder can only be set in whole days."
          : "That reminder time isn't one of the options.",
      );
    }
    if (!out.includes(value)) out.push(value);
  }
  return out.sort((a, b) => a - b);
}

// The moment a reminder should arrive, as an epoch in ms.
//
// The two branches differ deliberately, and the difference is the whole reason
// this is one function rather than an inline subtraction at the call site:
//
//   All-day: shift the DATE, then convert. "Two days before" stays 09:00 local
//   even if the clocks change in between -- it is about a time of day.
//
//   Timed: convert, then subtract real milliseconds. "One day before a 14:30
//   meeting" is 24 hours of elapsed time, which across a fallback is 13:30
//   local -- it is about how long you have, not about a clock face.
//
// zonedToUtc handles DST gaps and ambiguities and is the same function the
// calendar uses to place the occurrence itself, so a reminder can never be
// computed for a different instant than the row it belongs to.
export function fireInstant({ date, start, allDay, offset, timezone }) {
  if (allDay) {
    return zonedToUtc(addDays(date, -offset), ALL_DAY_HOUR, timezone);
  }
  return zonedToUtc(date, start, timezone) - offset * 60000;
}
