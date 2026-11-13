// Which reminders are due right now, and what each one says.
//
// This directory is the ONLY server-side code permitted to read inside a
// record body -- see src/brief/README.md.
//
// PURE. It takes the data and the instant and returns a decision; the tick
// (src/api/tick.js) does the loading, the sending and the recording. That
// split is what lets the interesting cases -- a repeat, a multi-day span, a
// stale reminder, a feed uid that has gone away -- be tested as plain data
// rather than as database fixtures.

import { buildAgendaIndex } from "../../client/core/expand.js";
import { addDays, todayCivil } from "../../shared/civil.js";
import { fireInstant, describeLead, offsetsFor, GRACE_MS } from "../../client/core/reminders.js";
import { cleanTitle } from "./text.js";

// The longest offset on the menu is a week, so a reminder firing NOW can
// belong to an occurrence up to seven days ahead -- and that occurrence has to
// be inside the expansion window to be found at all. Eight rather than seven
// for the boundary.
//
// Nothing before today is expanded. A reminder whose instant has already
// passed is handled by the grace window below, not by looking backwards.
const WINDOW_DAYS = 8;

// buildAgendaIndex builds its own row shape and deliberately carries only what
// a calendar needs to DRAW -- kind, title, times, span. `reminders` is not on
// it, so the offsets have to be looked up by id against the records the rows
// came from. Reading row.reminders directly returns undefined for every row,
// which looks exactly like "nothing is due" and is silent.
//
// Own records share one map -- their ids are UUIDs this app generated. Feed
// opt-ins stay in their own, because a feed uid is not a UUID at all and comes
// from someone else's calendar; mixing the two namespaces would let a chosen
// uid shadow one of his own records.
function makeLookup(events, reminders) {
  const own = new Map();
  for (const record of events) {
    if (record && record.id) own.set(record.id, record.alerts);
  }
  // A REMINDER also alerts at its own due moment, not only at its offsets --
  // the due moment IS the thing being announced. Offset 0 means "at the time"
  // for a timed one and "on the day" for an untimed one, which is exactly
  // right in both cases, so it is always present whatever the record says.
  //
  // AN UNTIMED ONE GETS NOTHING ELSE: "reminders with a date and no time
  // should not be reminded of any time besides the day of". The forms stopped
  // offering lead times for those, but the records he had already saved still
  // carry them, and this is what decides whether a stored offset ever fires --
  // so the rule is enforced here rather than left to a migration that would
  // have to catch every device's copy.
  for (const record of reminders) {
    if (!record || !record.id) continue;
    const chosen = Array.isArray(record.alerts) ? record.alerts : [];
    own.set(record.id, record.at ? [0, ...chosen.filter((v) => v !== 0)] : [0]);
  }
  return own;
}

function offsetsOn(row, own, feedReminders) {
  const chosen = row.kind === "feed" ? feedReminders.get(row.id) : own.get(row.id);
  return Array.isArray(chosen) ? chosen : [];
}

// The notification. Title is the thing's name; body is when it is and where.
//
// "in 5 minutes · 14:30" rather than just "in 5 minutes": a lock screen glanced
// at three minutes later should still be readable, and a relative phrase alone
// stops being true the moment it is written.
function compose(row, offset) {
  const lead = describeLead(offset, row.allDay);

  // "all day" is an EVENT word. It means a thing that occupies the whole day
  // -- a birthday, a holiday, a flight day -- and for an event with no clock
  // time that is exactly right. A REMINDER with no time is not all-day, it is
  // untimed: "Wash my sleepmask · today · all day" reads as a job that runs
  // until midnight rather than one to do at some point. Say when it is due and
  // stop there.
  const untimed = row.kind === "reminder" && row.allDay;

  const parts = untimed
    ? [`Due ${lead}`]
    : [lead, row.allDay ? "all day" : row.start];
  if (row.location) parts.push(cleanTitle(row.location));
  return { title: cleanTitle(row.title), body: parts.join(" · ") };
}

export function dueReminders({
  now,
  timezone,
  sent = new Set(),
  events = [],
  reminders = [],
  feedEvents = [],
  feedReminders = new Map(),
}) {
  const today = todayCivil(new Date(now), timezone);

  // The same function the Calendar app and the dashboard card use, so what
  // buzzes matches what he sees when he opens it -- repeat expansion,
  // multi-day spans and all. A second implementation here would be a second
  // opinion about when things are, with nothing on screen to explain the
  // difference.
  const index = buildAgendaIndex({
    from: today,
    to: addDays(today, WINDOW_DAYS),
    events,
    reminders,
    feedEvents,
  });

  const own = makeLookup(events, reminders);
  const out = [];

  for (const [date, rows] of index) {
    for (const row of rows) {
      // A multi-day event appears on every day it covers. Only its FIRST day
      // is an occurrence -- reminding once per day of a four-day conference is
      // not what "remind me" means.
      if (row.spanStart !== date) continue;

      const offsets = offsetsOn(row, own, feedReminders);
      if (offsets.length === 0) continue;

      // Whatever is stored has to be on the menu for this row's unit. An
      // unknown offset is SKIPPED rather than guessed at: firing something at
      // a time nobody chose is worse than not firing it, and the forms and
      // the models both refuse to write one, so reaching this means the record
      // is corrupt.
      const allowed = new Set(offsetsFor(row.allDay).map((o) => o.value));

      for (const offset of offsets) {
        if (!allowed.has(offset)) continue;

        const key = `${row.id}|${date}|${offset}`;
        if (sent.has(key)) continue;

        const fireAt = fireInstant({
          date, start: row.start, allDay: row.allDay, offset, timezone,
        });
        if (fireAt > now) continue;

        out.push({
          key,
          fireAt,
          // Past the grace window. The tick records these WITHOUT sending
          // them: if the pinger has been down, "in 5 minutes" about something
          // that started half an hour ago is worse than silence. A deliberate
          // lost reminder in exchange for never lying about time.
          stale: fireAt <= now - GRACE_MS,
          ...compose(row, offset),
        });
      }
    }
  }

  return out;
}
