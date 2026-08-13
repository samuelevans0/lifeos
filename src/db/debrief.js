// Data access for debrief_state, the table /api/tick actually consults
// every minute (see src/api/settings.js's header comment for why this is a
// separate store from the client's `settings` record). This module only
// reads and writes rows; the "is it due, did it send" decisions live in
// src/api/tick.js.

// Mirrors schema.sql's own column defaults, same as src/api/settings.js's
// DEFAULTS -- GET-before-any-write and tick-before-any-write must agree.
const DEFAULTS = { debriefTime: "09:00", debriefEnabled: true, timezone: "America/New_York" };

function rowToState(row) {
  if (!row) return { ...DEFAULTS, lastSentAt: null, lastResult: null };
  return {
    debriefTime: row.debrief_time,
    debriefEnabled: !!row.debrief_enabled,
    timezone: row.timezone,
    lastSentAt: row.last_sent_at,
    lastResult: row.last_result,
  };
}

export async function getDebriefState(db) {
  const row = await db
    .prepare("SELECT debrief_time, debrief_enabled, timezone, last_sent_at, last_result FROM debrief_state WHERE id = 1")
    .first();
  return rowToState(row);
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
