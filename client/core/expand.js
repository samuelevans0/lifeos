// The single pure function the month grid and the agenda both read. One
// index, built once for the visible window and keyed by civil date -- so
// paging a month does 42 map lookups rather than 42 recurrence expansions.
//
// Nothing here touches the DOM, the clock, or the network.

import { addDays, compare, diffDays } from "./civil.js";
import { nextOccurrence } from "./repeat.js";

// Two limits, guarding two different failures. MAX_OCCURRENCES bounds what
// we COLLECT (a decade of a daily rule is not a useful agenda). MAX_STEPS
// bounds how far we WALK, because an event that started years before the
// window needs many steps just to reach it -- capping the walk at 400 would
// make an old daily event silently disappear from today's calendar.
export const MAX_OCCURRENCES = 400;
const MAX_STEPS = 5000;

// A span is clipped to the window anyway; this only stops a typo like
// endDate 2226-01-01 from allocating a million rows first.
const MAX_SPAN_DAYS = 366;

export function expandOwn(event, fromIso, toIso) {
  const out = [];
  const first = event.date;
  if (!first) return out;

  const inWindow = (d) => compare(d, fromIso) >= 0 && compare(d, toIso) <= 0;

  if (!event.repeat) {
    if (inWindow(first)) out.push(first);
    return out;
  }

  let cursor = first;
  if (inWindow(cursor)) out.push(cursor);

  for (let step = 0; step < MAX_STEPS && out.length < MAX_OCCURRENCES; step += 1) {
    const next = nextOccurrence(event.repeat, cursor);
    // null means the rule yields nothing further -- an exhausted or
    // unrecognised rule. Stop rather than spin.
    if (!next) break;
    cursor = next;
    if (compare(cursor, toIso) > 0) break;
    if (compare(cursor, fromIso) >= 0) out.push(cursor);
  }

  return out;
}

// Inclusive list of civil dates from startIso to endIso, clipped to the
// window. Returns [] when the span misses the window entirely, which is what
// lets every caller below treat single-day and multi-day identically.
function spanWithin(startIso, endIso, fromIso, toIso) {
  const begin = compare(startIso, fromIso) > 0 ? startIso : fromIso;
  const finish = compare(endIso, toIso) < 0 ? endIso : toIso;
  if (compare(begin, finish) > 0) return [];
  const days = [];
  let cursor = begin;
  for (let i = 0; i < MAX_SPAN_DAYS; i += 1) {
    days.push(cursor);
    if (cursor === finish) break;
    cursor = addDays(cursor, 1);
  }
  return days;
}

function pushRow(index, date, row) {
  const rows = index.get(date);
  if (rows) rows.push(row);
  else index.set(date, [row]);
}

// All-day first, then by start time, then by title. localeCompare is
// deliberately not used: it is locale-sensitive, and this only needs to be
// stable and predictable.
function sortRows(rows) {
  rows.sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (!a.allDay && a.start !== b.start) return a.start < b.start ? -1 : 1;
    if (a.title === b.title) return 0;
    return a.title < b.title ? -1 : 1;
  });
}

export function buildAgendaIndex({
  from, to, events = [], feedEvents = [], reminders = [],
  // Whether a repeating reminder draws its FUTURE occurrences as well as the
  // one it is currently sitting on. Opt-in, and the reason is in the reminder
  // loop at the bottom of this function.
  expandReminders = false,
}) {
  const index = new Map();

  for (const event of events) {
    const span = event.endDate ? diffDays(event.endDate, event.date) : 0;
    // Widen the search by the span, so an event that STARTED before the
    // window but still covers days inside it is found. expandOwn only ever
    // returns start dates.
    const searchFrom = span > 0 ? addDays(from, -span) : from;

    for (const startDate of expandOwn(event, searchFrom, to)) {
      const endDate = span > 0 ? addDays(startDate, span) : startDate;
      for (const day of spanWithin(startDate, endDate, from, to)) {
        pushRow(index, day, {
          kind: "event",
          id: event.id,
          title: event.title,
          allDay: !event.start,
          start: event.start,
          end: event.end,
          location: event.location || "",
          notes: event.notes || "",
          spanStart: startDate,
          spanEnd: endDate,
        });
      }
    }
  }

  for (const fe of feedEvents) {
    const endDate = fe.endDate || fe.date;
    for (const day of spanWithin(fe.date, endDate, from, to)) {
      pushRow(index, day, {
        kind: "feed",
        id: fe.uid,
        title: fe.title,
        allDay: Boolean(fe.allDay),
        start: fe.start || null,
        end: fe.end || null,
        location: fe.location || "",
        notes: fe.notes || "",
        spanStart: fe.date,
        spanEnd: endDate,
      });
    }
  }

  // REMINDERS, not tasks. Phase 5 took every dated field off a task -- the
  // owner had never used one, and anything with a WHEN is a reminder now.
  // So the thing a calendar shows alongside events is a reminder.
  //
  // A completed one is gone from the calendar: ticking the box is what
  // removes it, and it has been ticked. An OVERDUE one is not completed, so
  // it still renders on the day it was due -- it does not quietly vanish
  // because its moment passed.
  for (const reminder of reminders) {
    if (reminder.completedAt) continue;
    if (!reminder.due) continue;

    // A repeating reminder's stored `due` IS its current occurrence -- ticking
    // it is the only thing that rolls it forward -- so for a long time the
    // calendar drew "every other Tuesday" exactly once and nothing after it.
    // Right for the dashboard card, which lists what is outstanding; wrong for
    // a month grid, where a fortnightly reminder should look fortnightly.
    //
    // OPT-IN, because the other caller is the push pass (src/brief/
    // reminders.js) and an occurrence he has not reached yet is not something
    // to buzz about. Expanding there would make an unticked daily reminder
    // alert every single morning while still being overdue from the first one
    // -- turning "stays until it is ticked" into a nag, which is the exact
    // behaviour reminders were built to avoid.
    const dates = expandReminders
      ? expandOwn({ date: reminder.due, repeat: reminder.repeat }, from, to)
      : (compare(reminder.due, from) < 0 || compare(reminder.due, to) > 0 ? [] : [reminder.due]);

    for (const date of dates) {
      pushRow(index, date, {
        kind: "reminder",
        id: reminder.id,
        title: reminder.title,
        allDay: !reminder.at,
        start: reminder.at || null,
        end: null,
        location: "",
        notes: reminder.notes || "",
        // TRUE for an occurrence the record has not reached yet. It carries no
        // checkbox anywhere it is drawn: ticking one would roll the reminder
        // forward from its REAL due date, which is neither what the box says
        // nor what pressing it would appear to have done.
        projected: date !== reminder.due,
        spanStart: date,
        spanEnd: date,
      });
    }
  }
  for (const rows of index.values()) sortRows(rows);
  return index;
}
