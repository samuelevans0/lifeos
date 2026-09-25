import { json, readJson, HttpError } from "../lib/http.js";
import {
  addMailPushSubscription, listMailPushSubscriptions, removeMailPushSubscription, isMailPushEnabled,
} from "../db/mail-push.js";
import { unreadInboxCount } from "../db/mail.js";
import { getDebriefState } from "../db/debrief.js";
import { todayCivil } from "../../shared/civil.js";
import { badgeCount } from "../../client/core/reminders-model.js";
import { combinedBadgeCount } from "../../client/core/badge.js";

async function currentReminderBadge(db) {
  const [{ results }, state] = await Promise.all([
    db.prepare("SELECT id, body FROM records WHERE type = ? AND deleted = 0").bind("reminder").all(),
    getDebriefState(db),
  ]);
  const reminders = [];
  for (const row of results) {
    try { reminders.push({ id: row.id, ...JSON.parse(row.body) }); } catch { /* a malformed row must not stop mail */ }
  }
  return badgeCount(reminders, todayCivil(new Date(), state.timezone), Date.now(), state.timezone);
}

// Business logic (who to send to, pruning) -- src/db/mail-push.js stays
// pure storage. Independent of the debrief's own push entirely: its own
// table, its own prune loop, its own on/off switch (src/db/mail-push.js's
// mail_settings.push_enabled).
export async function notifyNewMail(env, { id, threadId, fromAddr, fromName, subject, accountEmail, count = 1 }) {
  if (!(await isMailPushEnabled(env.DB))) return;
  const [subs, unreadMail, reminders] = await Promise.all([
    listMailPushSubscriptions(env.DB), unreadInboxCount(env.DB), currentReminderBadge(env.DB),
  ]);
  if (!subs.length) return;
  const payload = {
    title: count > 1 ? `${count} new emails` : fromName || fromAddr || "New mail",
    body: accountEmail ? count > 1 ? accountEmail : `${subject || "(no subject)"} · ${accountEmail}` : subject || "(no subject)",
    url: accountEmail ? "/#/mail" : `/#/mail/${threadId}`,
    badge: combinedBadgeCount(reminders, unreadMail + (accountEmail ? count : 0)), kind: "mail",
  };
  const { sendPush: dispatchPush } = await import("../lib/webpush.js");
  for (const sub of subs) {
    let outcome;
    try { outcome = await dispatchPush(env, sub, payload); }
    catch { outcome = { ok: false, gone: false }; }
    if (outcome.gone) {
      try { await removeMailPushSubscription(env.DB, sub.endpoint); } catch { /* pruning is tidiness, not load-bearing */ }
    }
  }
}

export async function handleMailVapidKey(request, env) {
  if (!env.VAPID_PUBLIC_KEY) throw new HttpError(500, "VAPID_PUBLIC_KEY is not configured on this deployment");
  return json({ vapidPublicKey: env.VAPID_PUBLIC_KEY });
}

export async function handleMailPushSubscribe(request, env) {
  const body = await readJson(request);
  const endpoint = body.endpoint;
  const p256dh = body.keys && body.keys.p256dh;
  const auth = body.keys && body.keys.auth;
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) throw new HttpError(400, "invalid subscription");
  if (typeof p256dh !== "string" || !p256dh || typeof auth !== "string" || !auth) throw new HttpError(400, "invalid subscription");
  await addMailPushSubscription(env.DB, { endpoint, p256dh, auth });
  return json({ ok: true });
}

export async function handleMailPushUnsubscribe(request, env) {
  const body = await readJson(request);
  await removeMailPushSubscription(env.DB, body.endpoint || "");
  return json({ ok: true });
}
