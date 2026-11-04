// Data access for push_subscriptions. Pure storage -- deciding WHO to send
// to and pruning dead subscriptions after a failed delivery is business
// logic that lives in src/api/tick.js, matching the layering the rest of
// the server already uses (records.js, sessions.js, vault.js are all pure
// data access; the api/*.js files hold the decisions).

export async function addPushSubscription(db, { endpoint, p256dh, auth }) {
  // Upsert on the UNIQUE endpoint column: a repeated subscribe from the same
  // browser (e.g. the service worker re-registering after an update) must
  // not grow a second row for the same endpoint.
  await db
    .prepare(
      `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, created_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
    )
    .bind(crypto.randomUUID(), endpoint, p256dh, auth, Date.now())
    .run();
}

export async function listPushSubscriptions(db) {
  const { results } = await db.prepare("SELECT id, endpoint, p256dh, auth FROM push_subscriptions").all();
  return results ?? [];
}

export async function removePushSubscription(db, endpoint) {
  await db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
}
