// POST /api/tick -- called every minute by the cron pinger (Task 20, not
// built yet). NOT session-gated, NOT origin-gated: see src/index.js's
// comment on the machine-endpoint branch for why, and
// tests/server/gates.test.js's "machine endpoints" suite for the regression
// test that keeps it that way. Auth here is HMAC only (src/lib/hmac.js).
import { HttpError, json } from "../lib/http.js";
import { verifyTickSignature } from "../lib/hmac.js";
import { getDebriefState, recordTick, recordTickResult } from "../db/debrief.js";
import { listPushSubscriptions, removePushSubscription } from "../db/push.js";
import { composeDebrief } from "../brief/debrief.js";
import { sendPush } from "../lib/webpush.js";
// From shared/, not client/core/ -- Phase 3 moved the module there and left a
// re-export behind. Server code should reach for the real home.
import { todayCivil } from "../../shared/civil.js";
import { getFeed } from "../db/calendar.js";
import { refreshFeed } from "./calendar.js";

function errMsg(err) {
  return err && err.message ? err.message : String(err);
}

// How stale a subscribed calendar has to be before a tick bothers refetching
// it. The tick fires every minute; this is what keeps that from becoming 1440
// requests a day to someone else's calendar server.
const FEED_STALE_MS = 30 * 60 * 1000;

// Opportunistic, and run through ctx.waitUntil so it cannot delay the response
// to a pinger firing once a minute. The tick's actual job is the 9 AM push,
// and a calendar feed that hangs or 500s must never be able to stop it.
//
// refreshFeed records its own failures into calendar_feeds.last_error, where
// Settings surfaces them -- so the catch here has somewhere to point rather
// than being the empty catch that hides a failure entirely.
async function refreshStaleFeed(env) {
  try {
    const feed = await getFeed(env.DB);
    if (!feed) return;
    if (feed.lastAttemptAt && Date.now() - feed.lastAttemptAt <= FEED_STALE_MS) return;
    await refreshFeed(env);
  } catch (err) {
    console.error("calendar feed refresh failed during tick:", errMsg(err));
  }
}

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
// `subs` is passed in rather than re-fetched here: handleTick already had
// to load it (to decide 204-vs-send before composing at all -- see its
// comment), and it is guaranteed non-empty by the time this runs, since
// handleTick's own zero-subscriptions branch returns before this is ever
// called.
//
// Rule: last_result is written in EVERY path out of this function,
// including the catch. A bare `try {} catch {}` around the send would be
// LESS observable than doing nothing at all -- nothing would surface in
// Settings, and nothing would log -- so the catch below always ends in a
// write, never a silent drop.
async function sendAndRecord(env, debrief, subs, now) {
  let result;
  let sent = 0;
  try {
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
      sent === subs.length
        ? `sent:${sent}/${subs.length}`
        : sent > 0
          ? `partial:${sent}/${subs.length}`
          : `failed:0/${subs.length} delivered`;
  } catch (err) {
    result = `failed:${errMsg(err)}`;
  }
  // Only mark today as handled (lastSentAt) when at least one subscription
  // actually received the push. Subscriptions EXIST here (handleTick only
  // calls this function when they do) -- a total failure means every one
  // of them rejected the delivery, or an exception hit before any send was
  // attempted, and that's a genuinely retryable condition: a push service
  // hiccup this minute may not repeat next minute. This is a deliberate
  // retry-semantics choice (see docs/PROGRESS.md), not a bug fix -- a
  // PARTIAL success (some subscriptions delivered, others didn't) still
  // marks the day, on the theory that the owner has been notified on at
  // least one device and a second push an hour later would be confusing,
  // not helpful. Contrast with handleTick's zero-subscriptions branch,
  // which marks the day unconditionally: retrying THAT can't possibly
  // produce a different result without an intervening subscribe, so it
  // isn't the same kind of failure at all.
  const outcome = sent > 0 ? { lastSentAt: now.getTime(), lastResult: result } : { lastResult: result };
  await recordTickResult(env.DB, outcome);
}

export async function handleTick(request, env, ctx) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-tick-signature");
  if (!(await verifyTickSignature(env.TICK_SECRET, rawBody, signature))) {
    throw new HttpError(403, "invalid signature");
  }

  const now = new Date();

  // Heartbeat, unconditional: proves a tick arrived and passed auth,
  // written BEFORE any decision about what to do with it, and independent
  // of last_result (which changes at most once a day in the normal case).
  // Without this, "the pinger died" and "a live pinger correctly found
  // nothing to send" are indistinguishable from outside -- Soda City
  // Cubing shipped an announcer whose cron Worker had never once actually
  // called its tick endpoint, and it took real debugging to find because
  // nothing recorded that a tick simply never arrived. Settings surfaces
  // this next to last_result.
  await recordTick(env.DB, now.getTime());

  // Placed here, not at the end: every branch below can return 204 early, and
  // hanging the feed refresh off one of them would mean it almost never ran.
  ctx.waitUntil(refreshStaleFeed(env));

  let state;
  let subs;
  let debrief;
  try {
    state = await getDebriefState(env.DB);

    if (!state.debriefEnabled) {
      await recordTickResult(env.DB, { lastResult: "disabled" });
      return new Response(null, { status: 204 });
    }

    // Deliberately no last_result write here. This branch is hit on
    // nearly every one of the ~1440 ticks/day before debrief_time --
    // writing on every one would erase last_result's actual value (this
    // morning's real outcome, or today's) within a minute of it being
    // set, defeating the point of keeping it. last_result only changes at
    // a genuine decision point below.
    if (wallClockTime(now, state.timezone) < state.debriefTime) {
      return new Response(null, { status: 204 });
    }

    // debrief_state has no dayBoundary column (schema.sql) -- both this
    // "already sent today" check and the composeDebrief call below
    // deliberately use its default ("00:00") rather than a value that
    // exists nowhere on this table.
    const today = todayCivil(now, state.timezone);
    const alreadySentToday =
      state.lastSentAt != null && todayCivil(new Date(state.lastSentAt), state.timezone) === today;
    if (alreadySentToday) {
      // Same reasoning: no write. Today's real outcome was already
      // recorded by the tick that actually sent (or failed to); this is
      // just the rest of the day's ticks confirming there's nothing new
      // to do.
      return new Response(null, { status: 204 });
    }

    // Checked BEFORE composing on purpose: with nowhere to send it, there
    // is no reason to pay for composeDebrief's full sort/streak pass over
    // every task and habit. Zero registered subscriptions is a STABLE
    // state, not a transient failure -- it is the app's default from the
    // moment this deploys until the owner installs the PWA and enables
    // notifications on his phone. Retrying every minute cannot produce a
    // different result without an intervening subscribe, so (unlike a
    // genuine delivery failure -- see sendAndRecord) this marks the day
    // handled immediately rather than leaving it open for retry.
    subs = await listPushSubscriptions(env.DB);
    if (subs.length === 0) {
      await recordTickResult(env.DB, { lastSentAt: now.getTime(), lastResult: "no-subscriptions" });
      return new Response(null, { status: 204 });
    }

    debrief = await composeDebrief(env.DB, { now, timezone: state.timezone });
  } catch (err) {
    // Rule 2 ("record every outcome, never a silent swallow") applies just
    // as much to the READ/COMPOSE step as to the send step -- a D1 hiccup
    // or a bug reached while composing must not propagate out of this
    // handler with nothing recorded. Re-throw the original error (rather
    // than a synthetic one) so src/index.js's outer handler still logs the
    // real cause via console.error.
    await recordTickResult(env.DB, { lastResult: `failed:${errMsg(err)}` });
    throw err;
  }

  if (!debrief) {
    // Nothing outstanding is not worth a 9 AM notification -- but it IS
    // worth a last_result, so Settings reads "nothing was due" instead of a
    // stale result carried over from a previous day. Marks the day handled
    // for the same reason as the zero-subscriptions branch above: with
    // today's data, composing again this same civil day cannot produce a
    // different answer without the owner (or a sync from another device)
    // actually changing something, so there is nothing "retry" would buy.
    await recordTickResult(env.DB, { lastSentAt: now.getTime(), lastResult: "empty" });
    return new Response(null, { status: 204 });
  }

  ctx.waitUntil(sendAndRecord(env, debrief, subs, now));
  return json({ ok: true });
}
