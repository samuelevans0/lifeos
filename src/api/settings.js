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
import { isValidTime } from "../../shared/time.js";

// Mirrors schema.sql's own column defaults exactly -- GET must answer with
// these before any POST has ever landed, the same way handleKdf answers
// `{ setup: false }` before /api/setup has run.
const DEFAULTS = { debriefTime: "09:00", debriefEnabled: true, timezone: "America/New_York" };

// lastResult/lastTickAt are read-only from this endpoint's point of view --
// only /api/tick (src/api/tick.js) ever writes them. Surfaced here so
// Settings is "the owner's only window into why a push did not arrive"
// (src/api/tick.js's header comment): lastResult says what the last tick
// that actually decided something did, lastTickAt says whether a tick has
// reached the server AT ALL recently -- without the second one, a dead
// cron pinger and "correctly found nothing to send" look identical.
function rowToJson(row) {
  if (!row) return { ...DEFAULTS, lastResult: null, lastTickAt: null };
  return {
    debriefTime: row.debrief_time,
    debriefEnabled: !!row.debrief_enabled,
    timezone: row.timezone,
    lastResult: row.last_result,
    lastTickAt: row.last_tick_at,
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
    .prepare("SELECT debrief_time, debrief_enabled, timezone, last_result, last_tick_at FROM debrief_state WHERE id = 1")
    .first();
  return json(rowToJson(row));
}

export async function handleDebriefSettingsPost(request, env) {
  const body = await readJson(request);

  if (!isValidTime(body.debriefTime)) {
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
