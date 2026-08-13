// POST /api/tick -- called every minute by the cron pinger (Task 20, not
// built yet). NOT session-gated, NOT origin-gated: see src/index.js's
// comment on the machine-endpoint branch for why, and
// tests/server/gates.test.js's "machine endpoints" suite for the regression
// test that keeps it that way. Auth here is HMAC only (src/lib/hmac.js).
import { HttpError, json } from "../lib/http.js";
import { verifyTickSignature } from "../lib/hmac.js";
import { getDebriefState, recordTickResult } from "../db/debrief.js";
import { listPushSubscriptions, removePushSubscription } from "../db/push.js";
import { composeDebrief } from "../debrief.js";
import { sendPush } from "../lib/webpush.js";
import { todayCivil } from "../../client/core/civil.js";

// Wall-clock "HH:MM" in `timezone` at instant `now`. Same Intl approach --
// and the same defensive "hour 24" edge case -- as client/core/civil.js's
// (unexported) wallClock, deliberately duplicated rather than imported:
// that helper folds in dayBoundary semantics for civil-DAY math, and "has
// 09:00 arrived" is a literal wall-clock comparison that must NOT be
// shifted by dayBoundary. debrief_time is validated elsewhere (shared/time.js)
// to always be zero-padded "HH:MM", so a plain string compare against this
// output is a correct chronological comparison.
function wallClockTime(now, timezone) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(now)) parts[p.type] = p.value;
  const hour = parts.hour === "24" ? "00" : parts.hour;
  return `${hour}:${parts.minute}`;
}

// The actual delivery attempt: composing already happened (handleTick needs
// its result to pick 204 vs 200), so everything left here is network I/O --
// VAPID-signing and POSTing to each subscription's push service -- which is
// exactly the slow, failure-prone part that must not hold up the response
// to a cron pinger firing once a minute. Invoked via ctx.waitUntil.
//
// Rule: last_result is written in EVERY path out of this function,
// including the catch. A bare `try {} catch {}` around the send would be
// LESS observable than doing nothing at all -- nothing would surface in
// Settings, and nothing would log -- so the catch below always ends in a
// write, never a silent drop.
async function sendAndRecord(env, debrief, now) {
  let result;
  try {
    const subs = await listPushSubscriptions(env.DB);
    let sent = 0;
    for (const sub of subs) {
      let outcome;
      try {
        outcome = await sendPush(env, sub, { title: debrief.title, body: debrief.body });
      } catch {
        // sendPush's own fetch call already can't throw (webpush.js catches
        // it internally); this guards the encryption step instead -- a
        // corrupted stored p256dh/auth must not abort every OTHER
        // subscription's delivery.
        outcome = { ok: false, gone: false };
      }
      if (outcome.gone) {
        // Best-effort prune of a dead subscription (404/410 from the push
        // service). A failure here must not stop `result` below from being
        // recorded -- losing the real delivery outcome to a secondary
        // DELETE failure would be exactly the silent-swallow this task
        // exists to avoid.
        try {
          await removePushSubscription(env.DB, sub.endpoint);
        } catch {
          // Deliberately ignored: pruning is tidiness, not load-bearing.
        }
      }
      if (outcome.ok) sent++;
    }
    result =
      subs.length === 0
        ? "no-subscriptions"
        : sent === subs.length
          ? `sent:${sent}/${subs.length}`
          : sent > 0
            ? `partial:${sent}/${subs.length}`
            : `failed:0/${subs.length} delivered`;
  } catch (err) {
    result = `failed:${err && err.message ? err.message : String(err)}`;
  }
  await recordTickResult(env.DB, { lastSentAt: now.getTime(), lastResult: result });
}

export async function handleTick(request, env, ctx) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-tick-signature");
  if (!(await verifyTickSignature(env.TICK_SECRET, rawBody, signature))) {
    throw new HttpError(403, "invalid signature");
  }

  const state = await getDebriefState(env.DB);
  const now = new Date();

  if (!state.debriefEnabled) {
    await recordTickResult(env.DB, { lastResult: "disabled" });
    return new Response(null, { status: 204 });
  }

  // Deliberately no last_result write here. This branch is hit on nearly
  // every one of the ~1440 ticks/day before debrief_time -- writing on
  // every one would erase last_result's actual value (this morning's real
  // outcome, or today's) within a minute of it being set, defeating the
  // point of keeping it. last_result only changes at a genuine decision
  // point below.
  if (wallClockTime(now, state.timezone) < state.debriefTime) {
    return new Response(null, { status: 204 });
  }

  // debrief_state has no dayBoundary column (schema.sql) -- both this
  // "already sent today" check and the composeDebrief call below
  // deliberately use its default ("00:00") rather than a value that exists
  // nowhere on this table.
  const today = todayCivil(now, state.timezone);
  const alreadySentToday =
    state.lastSentAt != null && todayCivil(new Date(state.lastSentAt), state.timezone) === today;
  if (alreadySentToday) {
    // Same reasoning: no write. Today's real outcome was already recorded
    // by the tick that actually sent (or failed to); this is just the rest
    // of the day's ticks confirming there's nothing new to do.
    return new Response(null, { status: 204 });
  }

  const debrief = await composeDebrief(env.DB, { now, timezone: state.timezone });
  if (!debrief) {
    // Nothing outstanding is not worth a 9 AM notification -- but it IS
    // worth a last_result, so Settings reads "nothing was due" instead of a
    // stale result carried over from a previous day.
    await recordTickResult(env.DB, { lastResult: "empty" });
    return new Response(null, { status: 204 });
  }

  ctx.waitUntil(sendAndRecord(env, debrief, now));
  return json({ ok: true });
}
