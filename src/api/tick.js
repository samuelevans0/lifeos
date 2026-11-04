// POST /api/tick -- called every minute by the cron pinger (Task 20, not
// built yet). NOT session-gated, NOT origin-gated: see src/index.js's
// comment on the machine-endpoint branch for why, and
// tests/server/gates.test.js's "machine endpoints" suite for the regression
// test that keeps it that way. Auth here is HMAC only (src/lib/hmac.js).
import { HttpError, json } from "../lib/http.js";
import { verifyTickSignature } from "../lib/hmac.js";
import { getDebriefState, recordDebriefCleared, recordTick, recordTickResult } from "../db/debrief.js";
import { listPushSubscriptions, removePushSubscription } from "../db/push.js";
import { composeDebrief } from "../brief/debrief.js";
import { sendPush } from "../lib/webpush.js";
// From shared/, not client/core/ -- Phase 3 moved the module there and left a
// re-export behind. Server code should reach for the real home.
import { todayCivil } from "../../shared/civil.js";
import { getFeed } from "../db/calendar.js";
import { dueReminders } from "../brief/reminders.js";
import { badgeCount, remindersDueNow } from "../../client/core/reminders-model.js";
import { combinedBadgeCount } from "../../client/core/badge.js";
import { listSent, markSent, pruneSent } from "../db/reminders.js";
import { refreshFeed } from "./calendar.js";
import { sweepTempmail } from "../db/tempmail.js";
import { listDueScheduledMessages, sweepMailTrash, unreadInboxCount } from "../db/mail.js";
import { dispatch as dispatchOutboundMail } from "./mail-compose.js";
import { pollConnectedGmail } from "./mail-connected-push.js";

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

// Opportunistic, same failure-isolation shape as refreshStaleFeed: a sweep
// bug must never stop the 9 AM push. `now` is passed in (rather than read
// fresh here) so it agrees with the rest of the tick's notion of "now".
//
// Runs every tick, unlike the calendar refresh above -- per-address expiry
// wants reasonably precise timing, not a once-a-day pass.
async function sweepTempmailOnTick(env, now) {
  try {
    await sweepTempmail(env.DB, Math.floor(now.getTime() / 1000));
  } catch (err) {
    console.error("tempmail sweep failed during tick:", errMsg(err));
  }
}

// How long a thread may sit in Trash before the tick destroys it for good.
const MAIL_TRASH_MAX_AGE_SEC = 30 * 24 * 60 * 60;

// Same failure-isolation shape as sweepTempmailOnTick, and for the same
// reason: this is opportunistic housekeeping, not part of the debrief, and
// a bad row (or a missing R2 binding in a test env) must not be able to
// stop the 9 AM push.
async function sweepMailTrashOnTick(env, now) {
  try {
    await sweepMailTrash(env.DB, Math.floor(now.getTime() / 1000), env.MAIL_STORE, MAIL_TRASH_MAX_AGE_SEC);
  } catch (err) {
    console.error("mail trash sweep failed during tick:", errMsg(err));
  }
}

// Fires any scheduled-send mail whose time has arrived. Same
// failure-isolation shape as sweepTempmailOnTick: one bad row must not stop
// the rest, or the 9 AM push. dispatch() (src/api/mail-compose.js) already
// records sent/failed on the message row itself, so there's nothing further
// to persist here beyond catching a per-message throw.
async function dispatchScheduledMailOnTick(env, now) {
  try {
    const ids = await listDueScheduledMessages(env.DB, Math.floor(now.getTime() / 1000));
    for (const id of ids) {
      try {
        await dispatchOutboundMail(env, id);
      } catch (err) {
        console.error("scheduled mail dispatch failed during tick:", id, errMsg(err));
      }
    }
  } catch (err) {
    console.error("scheduled mail sweep failed during tick:", errMsg(err));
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
    const badge = combinedBadgeCount(debrief.badge, await unreadInboxCount(env.DB));
    for (const sub of subs) {
      let outcome;
      try {
        outcome = await sendPush(env, sub, {
          title: debrief.title, body: debrief.body, badge, kind: "daily-debrief",
        });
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

// How often to tidy reminders_sent. Once an hour rather than every tick: the
// DELETE scans an index and there are 1,440 ticks a day.
const PRUNE_EVERY_MS = 60 * 60 * 1000;
let lastPruneAt = 0;

// Loads what dueReminders needs. This is the only place outside
// src/brief/ that names the record types reminders can hang off, and the
// only server code besides src/brief/ that pulls bodies out of `records` --
// it hands them straight to src/brief/ without looking in.
async function loadRemindables(db) {
  const { results } = await db
    .prepare("SELECT id, type, body FROM records WHERE type IN (?, ?, ?) AND deleted = 0")
    .bind("event", "reminder", "feed_reminder")
    .all();

  const events = [];
  const reminders = [];
  const feedReminders = new Map();

  for (const row of results) {
    let body;
    try {
      body = JSON.parse(row.body);
    } catch {
      // A malformed row must not stop every OTHER reminder going out --
      // the same rule composeDebrief applies.
      continue;
    }
    if (row.type === "event") events.push({ id: row.id, ...body });
    else if (row.type === "reminder") reminders.push({ id: row.id, ...body });
    else if (body && body.uid) feedReminders.set(body.uid, body.reminders);
  }

  return { events, reminders, feedReminders };
}

// Reminders. Deliberately NOT part of the morning brief and gated by none of
// its conditions -- see the call site in handleTick for why that placement is
// the whole correctness question for this feature.
//
// Wrapped entirely: a bug in here must never stop the 9 AM push, the same
// rule refreshStaleFeed follows.
async function runReminders(env, now) {
  try {
    const state = await getDebriefState(env.DB);

    // debrief_enabled is deliberately NOT consulted. Turning off the morning
    // brief must not silently turn off every reminder he has set -- they are
    // separate features that happen to share a timer. The timezone is read
    // from this row only because that is where the column lives.
    const [{ events, reminders, feedReminders }, feed, unreadMail] = await Promise.all([
      loadRemindables(env.DB),
      getFeed(env.DB).catch(() => null),
      unreadInboxCount(env.DB),
    ]);

    // The home-screen icon count, sent with every reminder push. It matches
    // the reminder rows that are actionable today, not future reminders.
    const badge = combinedBadgeCount(
      badgeCount(reminders, todayCivil(now, state.timezone), now.getTime(), state.timezone),
      unreadMail,
    );

    const candidates = dueReminders({
      now: now.getTime(),
      timezone: state.timezone,
      sent: new Set(),
      events,
      reminders,
      feedEvents: feed ? feed.events : [],
      feedReminders,
    });
    if (candidates.length === 0) return;

    // Asked once, in a batch, AFTER computing which keys could possibly be
    // due -- rather than loading the whole table every minute.
    const already = await listSent(env.DB, candidates.map((c) => c.key));
    const pending = candidates.filter((c) => !already.has(c.key));
    if (pending.length === 0) return;

    const subs = await listPushSubscriptions(env.DB);

    for (const reminder of pending) {
      // A stale reminder is recorded as handled WITHOUT being sent. If the
      // pinger has been down, a burst of "in 5 minutes" notifications about
      // things that started an hour ago is worse than the silence was.
      //
      // No subscriptions is the same shape of decision: retrying cannot
      // produce a different answer without an intervening subscribe, so mark
      // it and move on rather than re-deciding it 1,440 times a day.
      if (!reminder.stale && subs.length > 0) {
        for (const sub of subs) {
          let outcome;
          try {
            outcome = await sendPush(env, sub, {
              title: reminder.title, body: reminder.body, badge,
            });
          } catch {
            outcome = { ok: false, gone: false };
          }
          if (outcome.gone) {
            try {
              await removePushSubscription(env.DB, sub.endpoint);
            } catch {
              // Pruning a dead subscription is tidiness, not load-bearing.
            }
          }
        }
      }
      await markSent(env.DB, reminder.key, reminder.fireAt, now.getTime());
    }

    if (now.getTime() - lastPruneAt > PRUNE_EVERY_MS) {
      lastPruneAt = now.getTime();
      await pruneSent(env.DB, now.getTime());
    }
  } catch (err) {
    console.error("reminder pass failed during tick:", errMsg(err));
  }
}

// Close the tagged daily debrief once its own reminder list is empty, and no
// later than the first tick of the next civil day. A close is retried on each
// minute tick until at least one subscription accepts it; recording the civil
// day then prevents a second close push for the same debrief.
async function clearDailyDebriefWhenSettled(env, now) {
  try {
    const state = await getDebriefState(env.DB);
    if (state.lastSentAt == null) return;

    const today = todayCivil(now, state.timezone);
    const sentDay = todayCivil(new Date(state.lastSentAt), state.timezone);
    const yesterdayDebrief = sentDay !== today;
    let remindersCleared = false;
    const [{ reminders }, unreadMail] = await Promise.all([
      loadRemindables(env.DB), unreadInboxCount(env.DB),
    ]);
    const badge = combinedBadgeCount(badgeCount(reminders, today, now.getTime(), state.timezone), unreadMail);
    if (!yesterdayDebrief) {
      const due = remindersDueNow(reminders, today, now.getTime(), state.timezone);
      // The daily debrief closes when the reminders it listed are done. A
      // Future reminders belong to another day, not to the current icon count
      // or a morning summary that should already be gone.
      remindersCleared = due.length === 0;
    }

    if ((!yesterdayDebrief && !remindersCleared) || state.lastClearedDay === sentDay) return;

    const subs = await listPushSubscriptions(env.DB);
    if (subs.length === 0) {
      await recordDebriefCleared(env.DB, sentDay);
      return;
    }

    let delivered = 0;
    for (const sub of subs) {
      let outcome;
      try {
        outcome = await sendPush(env, sub, { kind: "clear-daily-debrief", badge });
      } catch {
        outcome = { ok: false, gone: false };
      }
      if (outcome.gone) {
        try {
          await removePushSubscription(env.DB, sub.endpoint);
        } catch {
          // Pruning a dead destination cannot block a future close retry.
        }
      }
      if (outcome.ok) delivered++;
    }
    if (delivered > 0) await recordDebriefCleared(env.DB, sentDay);
  } catch (err) {
    console.error("daily debrief cleanup failed during tick:", errMsg(err));
  }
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

  // Same reasoning as the line above, and it matters more here. Reminders
  // are NOT part of the morning brief and must inherit NONE of its gates:
  // not debrief_enabled, not "it is before 09:00", not "today's brief
  // already went out". An afternoon reminder fires on an afternoon tick --
  // which is a tick that returns 204 within the next thirty lines.
  ctx.waitUntil(runReminders(env, now));

  // Independent of the morning-send branches below: it has to run after the
  // brief has already gone out, and at midnight when the regular send is not
  // due at all.
  ctx.waitUntil(clearDailyDebriefWhenSettled(env, now));

  // Same reasoning again: the temp-mail retention sweep is opportunistic
  // housekeeping, not part of the debrief, and must inherit none of its
  // gates either.
  ctx.waitUntil(sweepTempmailOnTick(env, now));

  // Same reasoning again: scheduled-send mail is opportunistic housekeeping
  // relative to the debrief, not part of it.
  ctx.waitUntil(dispatchScheduledMailOnTick(env, now));

  // Same reasoning again: purging old Trash is opportunistic housekeeping,
  // not part of the debrief.
  ctx.waitUntil(sweepMailTrashOnTick(env, now));

  // Connected Gmail notifications use the same phone subscription as native
  // mail, but check Gmail's change feed independently of the morning brief.
  ctx.waitUntil(pollConnectedGmail(env));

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
