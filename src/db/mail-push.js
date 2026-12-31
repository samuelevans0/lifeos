// Pure storage for mail_push_subscriptions and mail_settings. Deciding WHO to
// send to and pruning dead subscriptions is business logic that lives in
// src/api/mail-push.js. The AI send switch is also a server-owned safety gate:
// an MCP OAuth grant alone must never permit delivery.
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
  return (await getMailSettings(db)).pushEnabled;
}

export async function setMailPushEnabled(db, enabled) {
  return setMailSettings(db, { pushEnabled: enabled });
}

export async function getMailSettings(db) {
  const row = await db.prepare("SELECT push_enabled, badge_enabled, reminder_enabled, ai_send_enabled FROM mail_settings WHERE id = 1").first();
  return { badgeEnabled: row?.badge_enabled === 1, reminderEnabled: row?.reminder_enabled !== 0,
    pushEnabled: row ? !!row.push_enabled : true, aiSendEnabled: row ? row.ai_send_enabled === 1 : false };
}

export async function isAiMailSendEnabled(db) {
  return (await getMailSettings(db)).aiSendEnabled;
}

export async function setMailSettings(db, { pushEnabled, badgeEnabled, reminderEnabled, aiSendEnabled }) {
  // A concurrent notification change must never restore an old send permission.
  const push = typeof pushEnabled === "boolean" ? Number(pushEnabled) : null;
  const ai = typeof aiSendEnabled === "boolean" ? Number(aiSendEnabled) : null;
  const badge = typeof badgeEnabled === "boolean" ? Number(badgeEnabled) : null;
  const reminder = typeof reminderEnabled === "boolean" ? Number(reminderEnabled) : null;
  await db.prepare(`INSERT INTO mail_settings (id, push_enabled, ai_send_enabled, badge_enabled, reminder_enabled)
    VALUES (1, COALESCE(?, 1), COALESCE(?, 0), COALESCE(?, 0), COALESCE(?, 1)) ON CONFLICT(id) DO UPDATE SET
    badge_enabled = COALESCE(?, badge_enabled), reminder_enabled = COALESCE(?, reminder_enabled),
    push_enabled = COALESCE(?, push_enabled), ai_send_enabled = COALESCE(?, ai_send_enabled)`)
    .bind(push, ai, badge, reminder, badge, reminder, push, ai).run();
  return getMailSettings(db);
}
