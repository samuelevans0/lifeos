// Pure storage for mail_push_subscriptions and mail_settings.push_enabled.
// Deciding WHO to send to and pruning dead subscriptions is business logic
// that lives in src/api/mail-push.js -- same layering src/db/push.js's own
// header comment documents for the debrief's push.

export async function addMailPushSubscription(db, { endpoint, p256dh, auth }) {
  await db.prepare(
    `INSERT INTO mail_push_subscriptions (id, endpoint, p256dh, auth, created_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`
  ).bind(crypto.randomUUID(), endpoint, p256dh, auth, Math.floor(Date.now() / 1000)).run();
}

export async function listMailPushSubscriptions(db) {
  const { results } = await db.prepare("SELECT id, endpoint, p256dh, auth FROM mail_push_subscriptions").all();
  return results ?? [];
}

export async function removeMailPushSubscription(db, endpoint) {
  await db.prepare("DELETE FROM mail_push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
}

export async function isMailPushEnabled(db) {
  const row = await db.prepare("SELECT push_enabled FROM mail_settings WHERE id = 1").first();
  return row ? !!row.push_enabled : true;
}

export async function setMailPushEnabled(db, enabled) {
  await db.prepare(
    "INSERT INTO mail_settings (id, push_enabled) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET push_enabled = excluded.push_enabled"
  ).bind(enabled ? 1 : 0).run();
}
