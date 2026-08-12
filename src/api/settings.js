// GET/POST /api/debrief-settings -- reads and writes `debrief_state`, the
// table the cron tick (Task 18) actually consults every minute to decide
// whether the debrief is due. This is deliberately a SEPARATE store from the
// encrypted-free `settings` record (spec 2.5) the client also writes to:
// `debrief_state` is what fires, the `settings` record is only the UI's
// echo of it. See client/ui/settings.js for the client side of that split.
//
// No checkOrigin/requireSession call here on purpose -- src/index.js gates
// both centrally (Task 15B) for every route that isn't in OPEN_PATHS or the
// /api/tick machine-endpoint branch. Adding either back here would just
// reintroduce the per-handler belief that produced the /api/setup hole
// Task 15B's own review found.
import { json, readJson, HttpError } from "../lib/http.js";

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

// Mirrors schema.sql's own column defaults exactly -- GET must answer with
// these before any POST has ever landed, the same way handleKdf answers
// `{ setup: false }` before /api/setup has run.
const DEFAULTS = { debriefTime: "09:00", debriefEnabled: true, timezone: "America/New_York" };

function rowToJson(row) {
  if (!row) return { ...DEFAULTS };
  return {
    debriefTime: row.debrief_time,
    debriefEnabled: !!row.debrief_enabled,
    timezone: row.timezone,
  };
}

function isValidTimezone(timezone) {
  try {
    // eslint-disable-next-line no-new -- the only way to validate an IANA
    // zone name is to let Intl throw on one it doesn't recognise.
    new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export async function handleDebriefSettingsGet(request, env) {
  const row = await env.DB
    .prepare("SELECT debrief_time, debrief_enabled, timezone FROM debrief_state WHERE id = 1")
    .first();
  return json(rowToJson(row));
}

export async function handleDebriefSettingsPost(request, env) {
  const body = await readJson(request);

  if (typeof body.debriefTime !== "string" || !TIME_RE.test(body.debriefTime)) {
    throw new HttpError(400, "invalid debriefTime");
  }
  if (typeof body.timezone !== "string" || !body.timezone || !isValidTimezone(body.timezone)) {
    throw new HttpError(400, "invalid timezone");
  }

  // Upsert against the singleton row (id = 1, same CHECK constraint shape
  // as `vault`) -- the same ON CONFLICT ... DO UPDATE pattern
  // src/db/records.js already uses, proven to work against this project's
  // D1 test shim. This is what makes repeated identical POSTs idempotent:
  // there is only ever one row, never a growing history of them.
  await env.DB
    .prepare(
      `INSERT INTO debrief_state (id, debrief_time, debrief_enabled, timezone)
       VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         debrief_time = excluded.debrief_time,
         debrief_enabled = excluded.debrief_enabled,
         timezone = excluded.timezone`,
    )
    .bind(body.debriefTime, body.debriefEnabled ? 1 : 0, body.timezone)
    .run();

  return json({ ok: true });
}
