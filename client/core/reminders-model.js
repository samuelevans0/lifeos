// A reminder: something with a due moment that STAYS UNTIL IT IS TICKED.
//
// That sentence is the whole feature and the reason this is a record type
// rather than a field on something else. Phase 4's alerts fire once and are
// gone -- they are a nudge attached to an appointment. A reminder is the thing
// itself: miss it and it goes overdue and sits there. Time passing is what
// MAKES it overdue; it is never what clears it.
//
// Store-backed but DOM-free, the same split habits-model.js
// use. Recurrence comes from repeat.js and alert offsets from reminders.js --
// neither is reimplemented here.

import { compare, addDays, todayCivil } from "./civil.js";
import { nextOccurrence } from "./repeat.js";
import { normaliseReminders, ReminderValidationError, ALL_DAY_HOUR } from "./reminders.js";
import { zonedToUtc } from "../../shared/civil.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

// Bounded for the same reason expandOwn is: a rule that yields nothing useful
// must stop rather than spin. Generous, because the catch-up rule below can
// legitimately need many steps to walk a daily rule past a long absence.
const MAX_STEPS = 5000;

export class ReminderRecordError extends Error {}

function toRecord(row) {
  return { id: row.id, ...row.body };
}

// BLOCKS rather than normalising, the line this codebase settled on in Phase
// 1.1: a save that quietly decides what you meant is its own kind of surprise.
export function assertValidReminder(body) {
  if (!body.title || !String(body.title).trim()) {
    throw new ReminderRecordError("A reminder needs a name.");
  }
  if (!body.due || !DATE_RE.test(body.due)) {
    throw new ReminderRecordError("A reminder needs a day. Without one it is a task.");
  }
  if (body.at && !TIME_RE.test(body.at)) {
    throw new ReminderRecordError("That time isn't a time.");
  }

  if (body.alerts !== undefined && body.alerts !== null) {
    try {
      // The unit follows the reminder: minutes when it has a time, days when
      // it does not. Same rule as everywhere else in the app.
      normaliseReminders(body.alerts, !body.at);
    } catch (err) {
      if (err instanceof ReminderValidationError) throw new ReminderRecordError(err.message);
      throw err;
    }
  }

  // The Phase 1.1 shape that makes a repeating thing stop repeating forever:
  // nextOccurrence returns null for it, which complete() reads as "the rule is
  // exhausted" and closes the reminder out permanently.
  if (body.repeat
    && body.repeat.kind === "weekdays"
    && (!Array.isArray(body.repeat.weekdays) || body.repeat.weekdays.length === 0)) {
    throw new ReminderRecordError("Pick at least one day for a weekdays repeat.");
  }
}

function normalise(fields) {
  const at = fields.at || null;
  let alerts = [];
  try {
    alerts = normaliseReminders(fields.alerts, !at);
  } catch {
    // Left as-is so assertValidReminder can report it in the owner's words;
    // normalise() runs first and must not be the thing that throws.
    alerts = Array.isArray(fields.alerts) ? fields.alerts : [];
  }
  // An untimed reminder fires on the day and at no other time -- see
  // reminderOptionsFor in reminders.js. STRIPPED here rather than rejected,
  // which is the one place this codebase's "block, never normalise" rule does
  // not apply: records written before the rule existed carry "1 day before",
  // and refusing them would make an old reminder impossible to edit at all.
  if (!at) alerts = [];

  return {
    title: String(fields.title ?? "").trim(),
    notes: String(fields.notes ?? ""),
    due: fields.due ?? null,
    at,
    repeat: fields.repeat ?? null,
    alerts,
    completedAt: fields.completedAt ?? null,
    createdAt: fields.createdAt ?? Date.now(),
    // Its place in the To-do card's list, once he has dragged it there.
    ...(Number.isFinite(fields.todoOrder) ? { todoOrder: fields.todoOrder } : {}),
  };
}

// The next due date after ticking one off. DATE-ANCHORED at the owner's
// explicit choice: it advances from `due`, not from the day he ticked it, so a
// fortnightly reminder stays on its own schedule however late it is done.
//
// THE CATCH-UP RULE. Taken literally, date-anchoring breaks on short cycles: a
// daily reminder ticked five days late would schedule the next for four days
// ago -- instantly overdue -- and he would tick five times to walk it forward
// through history. So the walk continues until the result is strictly after
// BOTH the old due date and today. The cycle stays pegged (a fortnightly one
// due on the 1st stays on the 1st and the 15th) and a missed run collapses to
// one next occurrence rather than a queue of overdue ones.
export function nextDue(repeat, due, today) {
  if (!repeat) return null;

  let cursor = due;
  for (let step = 0; step < MAX_STEPS; step += 1) {
    const next = nextOccurrence(repeat, cursor);
    // null means exhausted or unrecognised. Stop rather than spin -- the
    // caller completes the reminder instead of stranding it.
    if (!next || next === cursor) return null;
    cursor = next;
    if (compare(cursor, due) > 0 && compare(cursor, today) > 0) return cursor;
  }
  return null;
}

// A reminder is overdue when its moment has passed and it has not been ticked.
//
// A timed one turns over on the minute. An all-day one turns over when its
// whole DAY has passed -- calling an all-day reminder overdue at 00:01 on the
// morning it is due would make every one of them start the day in the red.
export function isOverdue(reminder, now, timezone) {
  if (!reminder || reminder.completedAt) return false;
  if (!reminder.due) return false;

  if (reminder.at) {
    return zonedToUtc(reminder.due, reminder.at, timezone) < now;
  }
  return compare(todayCivil(new Date(now), timezone), reminder.due) > 0;
}

// Overdue first, then today, then what is coming. Completed reminders are
// dropped entirely: the box is what removes them, and it has been ticked.
export function sectionReminders(reminders, today) {
  const out = { overdue: [], today: [], upcoming: [] };

  for (const r of reminders) {
    if (r.completedAt) continue;
    if (!r.due) continue;
    const c = compare(r.due, today);
    if (c < 0) out.overdue.push(r);
    else if (c === 0) out.today.push(r);
    else out.upcoming.push(r);
  }

  // All-day before timed, then by time, then by title -- the same order
  // expand.js sorts a day's rows into, so no two surfaces disagree.
  const byMoment = (a, b) => {
    if (a.due !== b.due) return compare(a.due, b.due);
    const at = Boolean(a.at);
    const bt = Boolean(b.at);
    if (at !== bt) return at ? 1 : -1;
    if (at && a.at !== b.at) return a.at < b.at ? -1 : 1;
    if (a.title === b.title) return 0;
    return a.title < b.title ? -1 : 1;
  };
  out.overdue.sort(byMoment);
  out.today.sort(byMoment);
  out.upcoming.sort(byMoment);

  return out;
}

// The number on the home-screen icon: what needs attention now -- overdue
// reminders plus today's reminders. Future reminders stay out of the count so
// the icon always agrees with the visible reminder list and a completed
// repeating reminder can actually reduce the number.
//
// The server (which sends the count with each push) and the client (which sets
// it while the app is open) both call this one so those two paths cannot drift.
export function remindersDueNow(reminders, today, now, timezone) {
  const sections = sectionReminders(reminders, today);
  return [...sections.overdue, ...sections.today.filter((reminder) =>
    !reminder.at || zonedToUtc(reminder.due, reminder.at, timezone) <= now)];
}

export function badgeCount(reminders, today, now = Date.now(), timezone = "UTC") {
  return remindersDueNow(reminders, today, now, timezone).length;
}

export function createRemindersModel(store) {
  return {
    async list() {
      return (await store.list("reminder")).map(toRecord);
    },

    async get(id) {
      const row = await store.get(id);
      return row && row.type === "reminder" ? toRecord(row) : undefined;
    },

    async add(fields) {
      const body = normalise(fields);
      assertValidReminder(body);
      const id = crypto.randomUUID();
      await store.put("reminder", id, body);
      return id;
    },

    async update(id, fields) {
      const existing = await store.get(id);
      if (!existing || existing.type !== "reminder") return undefined;
      const body = normalise({ ...existing.body, ...fields });
      assertValidReminder(body);
      await store.put("reminder", id, body);
      return id;
    },

    // Ticking the box. The ONLY thing that clears a reminder.
    //
    // A repeating one is never "completed" -- it rolls to its next due date and
    // stays outstanding, which is what makes "wash the sleepmask every two
    // weeks" a single row rather than an accumulating list. Returns which
    // happened, because the caller says different things about each.
    async complete(id, today) {
      const row = await store.get(id);
      if (!row || row.type !== "reminder") return undefined;
      const body = row.body;

      const next = nextDue(body.repeat, body.due, today);
      if (!next) {
        await store.put("reminder", id, { ...body, completedAt: Date.now() });
        return "completed";
      }

      // The next occurrence starts back on top of the To-do list, so its dragged
      // place goes with the one just ticked (client/core/todo-groups.js).
      const { todoOrder: _place, ...rest } = body;
      await store.put("reminder", id, { ...rest, due: next, completedAt: null });
      return "rescheduled";
    },

    // Deliberately present: a one-off ticked by accident should be undoable.
    // A repeating one has already moved on and has nothing to undo -- see the
    // spec's out-of-scope list.
    async uncomplete(id) {
      const row = await store.get(id);
      if (!row || row.type !== "reminder") return undefined;
      await store.put("reminder", id, { ...row.body, completedAt: null });
      return id;
    },

    remove: (id) => store.remove(id),
  };
}

// Re-exported so callers that only want the constant do not reach into
// reminders.js for it.
export { ALL_DAY_HOUR, addDays };
