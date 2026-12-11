// Data access for debrief_state, the table /api/tick actually consults
// every minute (see src/api/settings.js's header comment for why this is a
// separate store from the client's `settings` record). This module only
// reads and writes rows; the "is it due, did it send" decisions live in
// src/api/tick.js.

// Mirrors schema.sql's own column defaults, same as src/api/settings.js's
// DEFAULTS -- GET-before-any-write and tick-before-any-write must agree.
const DEFAULTS = { debriefTime: "09:00", debriefEnabled: true, timezone: "America/New_York" };

function rowToState(row) {
  if (!row) return {
    ...DEFAULTS, lastSentAt: null, lastClearedDay: null, lastResult: null, lastTickAt: null,
    reminderRunAt: null, reminderResult: null,
  };
  return {
    debriefTime: row.debrief_time,
    debriefEnabled: !!row.debrief_enabled,
    timezone: row.timezone,
    lastSentAt: row.last_sent_at,
    lastClearedDay: row.last_cleared_day,
    lastResult: row.last_result,
    lastTickAt: row.last_tick_at,
    reminderRunAt: row.reminder_run_at ?? null,
    reminderResult: row.reminder_result ?? null,
  };
}

export async function getDebriefState(db) {
  const row = await db
    .prepare(
      "SELECT debrief_time, debrief_enabled, timezone, last_sent_at, last_cleared_day, last_result, last_tick_at, reminder_run_at, reminder_result FROM debrief_state WHERE id = 1",
    )
    .first();
  return rowToState(row);
}

// The heartbeat (see schema.sql's comment on last_tick_at): written
// unconditionally by handleTick right after signature verification
// succeeds, before any decision about what the tick should DO. Deliberately
// its own tiny upsert, separate from recordTickResult below -- the whole
// point is that it must land even on a request that goes on to hit an
// exception, and even on a day where last_result never changes because
// nothing was ever due.
export async function recordTick(db, atMs) {
  await db
    .prepare(
      `INSERT INTO debrief_state (id, last_tick_at) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET last_tick_at = excluded.last_tick_at`,
    )
    .bind(atMs)
    .run();
}

// Upserts against the singleton row (id = 1, same pattern as
// src/api/settings.js), touching ONLY last_sent_at/last_result. A settings
// POST (debrief_time/enabled/timezone) and a tick's result write can land in
// either order without one clobbering the other's columns.
//
// `lastSentAt` is optional: omit it to record an outcome (e.g. "empty",
// "disabled") WITHOUT marking today as already handled, so the next tick
// still re-evaluates whether something has since become due.
export async function recordTickResult(db, { lastSentAt, lastResult }) {
  if (lastSentAt === undefined) {
    await db
      .prepare(
        `INSERT INTO debrief_state (id, last_result) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET last_result = excluded.last_result`,
      )
      .bind(lastResult)
      .run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO debrief_state (id, last_sent_at, last_result) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET last_sent_at = excluded.last_sent_at, last_result = excluded.last_result`,
    )
    .bind(lastSentAt, lastResult)
    .run();
}

// The close command goes out from the minute tick. This records only the day
// whose daily debrief was actually closed, leaving the latest delivery result
// intact for Settings and avoiding a second close push on every later tick.
export async function recordDebriefCleared(db, civilDay) {
  await db
    .prepare(
      `INSERT INTO debrief_state (id, last_cleared_day) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET last_cleared_day = excluded.last_cleared_day`,
    )
    .bind(civilDay)
    .run();
}

// The reminder pass's own outcome, for /api/health. `result` is written only
// when a pass delivered something, so a failed delivery stays visible until
// the next reminder actually reaches a device.
export async function recordReminderRun(db, atMs, result) {
  if (result === undefined) {
    await db.prepare(
      `INSERT INTO debrief_state (id, reminder_run_at) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET reminder_run_at = excluded.reminder_run_at`,
    ).bind(atMs).run();
    return;
  }
  await db.prepare(
    `INSERT INTO debrief_state (id, reminder_run_at, reminder_result) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET reminder_run_at = excluded.reminder_run_at, reminder_result = excluded.reminder_result`,
  ).bind(atMs, result).run();
}
