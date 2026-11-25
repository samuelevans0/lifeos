// Which reminders are due right now, and what each one says.
//
// This directory is the ONLY server-side code permitted to read inside a
// record body -- see src/brief/README.md.
//
// PURE. It takes the data and the instant and returns a decision; the tick
// (src/api/tick.js) does the loading, the sending and the recording. That
// split is what lets the interesting cases -- a repeat or a stale reminder --
// be tested as plain data rather than as database fixtures.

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

// buildAgendaIndex builds its own row shape and does not carry `reminders`,
// so the offsets have to be looked up by id against the records the rows came
// from. Reading row.reminders directly returns undefined for every row, which
// looks exactly like "nothing is due" and is silent.
//
// A reminder alerts at its own due moment, not only at its offsets -- the due
// moment IS the thing being announced. Offset 0 means "at the time", so it is
// always present whatever the record says.
//
// AN UNTIMED ONE GETS NO INDIVIDUAL PUSH: it is already named in the daily
// debrief, so a second 09:00 notification only repeats the same list. The
// forms do not offer lead times for these; this guard also retires any old
// saved offsets without a migration across every device's local copy.
function makeLookup(reminders) {
  const own = new Map();
  for (const record of reminders) {
    if (!record || !record.id) continue;
    const chosen = Array.isArray(record.alerts) ? record.alerts : [];
    own.set(record.id, record.at ? [0, ...chosen.filter((v) => v !== 0)] : []);
  }
  return own;
}

// The notification. Title is the thing's name; body is when it is and where.
//
// "in 5 minutes · 14:30" rather than just "in 5 minutes": a lock screen glanced
// at three minutes later should still be readable, and a relative phrase alone
// stops being true the moment it is written.
function compose(row, offset) {
  const lead = describeLead(offset, row.allDay);

  // A reminder with no time is untimed, not all-day: "Wash my sleepmask ·
  // today · all day" reads as a job that runs until midnight. Say when it is
  // due and stop there.
  const parts = row.allDay ? [`Due ${lead}`] : [lead, row.start];
  return { title: cleanTitle(row.title), body: parts.join(" · ") };
}

export function dueReminders({
  now,
  timezone,
  sent = new Set(),
  reminders = [],
}) {
  const today = todayCivil(new Date(now), timezone);

  const index = buildAgendaIndex({
    from: today,
    to: addDays(today, WINDOW_DAYS),
    reminders,
  });

  const own = makeLookup(reminders);
  const out = [];

  for (const [date, rows] of index) {
    for (const row of rows) {
      const offsets = own.get(row.id) || [];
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
