// The model behind the Calendar card and the Calendar app -- store-backed
// but DOM-free, the same split habits.js and tasks.js use, so this file is
// directly testable and the views hold no business logic.
//
// The validation below deliberately BLOCKS rather than normalises, which is
// the line Phase 1.1 settled on for repeat rules: a save button that quietly
// decides what you meant is its own kind of surprise. Every guard lives here
// AND in the form (client/ui/event-form.js), for the reason
// assertValidRepeat gives in tasks-model.js -- the view's guard is what the
// owner sees, the model's is what makes the bad shape unpersistable by any
// caller, including a future import path.

import { normaliseReminders, ReminderValidationError } from "./reminders.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

function toRecord(row) {
  return { id: row.id, ...row.body };
}

export class EventValidationError extends Error {}

export function assertValidEvent(body) {
  if (!body.title || !String(body.title).trim()) {
    throw new EventValidationError("An event needs a title.");
  }
  if (!body.date || !DATE_RE.test(body.date)) {
    throw new EventValidationError("An event needs a date.");
  }
  if (body.endDate) {
    if (!DATE_RE.test(body.endDate)) {
      throw new EventValidationError("That end date isn't a date.");
    }
    if (body.endDate < body.date) {
      throw new EventValidationError("An event can't end before it starts.");
    }
  }
  if (body.start && !TIME_RE.test(body.start)) {
    throw new EventValidationError("That start time isn't a time.");
  }
  if (body.end && !TIME_RE.test(body.end)) {
    throw new EventValidationError("That end time isn't a time.");
  }
  // An end with no beginning. Rejected rather than defaulted: there is no
  // defensible start time to invent, and rendering "until 3pm" with no start
  // is a row that reads as broken.
  if (body.end && !body.start) {
    throw new EventValidationError("Set a start time before an end time.");
  }
  const singleDay = !body.endDate || body.endDate === body.date;
  if (singleDay && body.start && body.end && body.end < body.start) {
    throw new EventValidationError("An event can't end before it starts.");
  }
  // ALERTS: when to nudge before this event starts. Named `alerts` rather
  // than `reminders` since Phase 5, because a REMINDER is now a record type of
  // its own -- an object with a due moment that stays until it is ticked. Two
  // things called reminders in one codebase would have been a running tax on
  // reading it.
  //
  // The unit is decided by the event, not by the number: an event with no
  // start time takes whole days, one with a start time takes minutes.
  // Translated into this file's error type so a form still has exactly one
  // class to catch.
  if (body.alerts !== undefined && body.alerts !== null) {
    try {
      normaliseReminders(body.alerts, !body.start);
    } catch (err) {
      if (err instanceof ReminderValidationError) throw new EventValidationError(err.message);
      throw err;
    }
  }

  if (body.repeat) {
    // Deliberately out of scope for v1: expanding a recurrence whose
    // occurrences can overlap each other is a genuinely different algorithm,
    // and nothing the owner described needs it.
    if (body.endDate && body.endDate !== body.date) {
      throw new EventValidationError("A repeating event can't also span several days.");
    }
    // The Phase 1.1 shape that made a repeating task stop repeating forever.
    // nextOccurrence returns null for it, which expandOwn reads as
    // "exhausted" -- so the event would appear exactly once and never again,
    // with nothing to indicate why.
    if (body.repeat.kind === "weekdays"
      && (!Array.isArray(body.repeat.weekdays) || body.repeat.weekdays.length === 0)) {
      throw new EventValidationError("Pick at least one day for a weekdays repeat.");
    }
  }
}

// normalise() runs BEFORE assertValidEvent in add()/update(), so it must not be
// the thing that throws on a bad offset -- the assert is what produces the
// message the owner reads. An invalid list passes through untouched here and
// the assert rejects it a line later.
function normaliseRemindersSafely(values, allDay) {
  try {
    return normaliseReminders(values, allDay);
  } catch {
    return Array.isArray(values) ? values : [];
  }
}

function normalise(fields) {
  return {
    title: String(fields.title ?? "").trim(),
    notes: String(fields.notes ?? ""),
    date: fields.date ?? null,
    endDate: fields.endDate || null,
    start: fields.start || null,
    end: fields.end || null,
    location: String(fields.location ?? ""),
    repeat: fields.repeat ?? null,
    // Sorted and deduped here so two forms cannot disagree about the order and
    // a round trip through the store is stable.
    alerts: normaliseRemindersSafely(fields.alerts, !fields.start),
    createdAt: fields.createdAt ?? Date.now(),
  };
}

export function createEventsModel(store) {
  return {
    async list() {
      return (await store.list("event")).map(toRecord);
    },

    async get(id) {
      const row = await store.get(id);
      return row && row.type === "event" ? toRecord(row) : undefined;
    },

    async add(fields) {
      const body = normalise(fields);
      assertValidEvent(body);
      const id = crypto.randomUUID();
      await store.put("event", id, body);
      return id;
    },

    async update(id, fields) {
      const existing = await store.get(id);
      if (!existing || existing.type !== "event") return undefined;
      const body = normalise({ ...existing.body, ...fields });
      assertValidEvent(body);
      await store.put("event", id, body);
      return id;
    },

    remove: (id) => store.remove(id),
  };
}
