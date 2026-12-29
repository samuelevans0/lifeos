function canonicalProviderUserId(provider, value) {
  const text = String(value || "");
  return provider === "gmail" ? text.toLowerCase() : text;
}

export async function listConnectedAccounts(db) {
  const { results } = await db.prepare(
    "SELECT id, provider, email, status, last_error, last_synced_at, created_at FROM mail_connected_accounts ORDER BY created_at ASC"
  ).all();
  return (results || []).map((row) => ({
    id: row.id, provider: row.provider, email: row.email, status: row.status,
    lastError: row.last_error, lastSyncedAt: row.last_synced_at, createdAt: row.created_at,
  }));
}

export async function getConnectedAccount(db, id) {
  return db.prepare("SELECT * FROM mail_connected_accounts WHERE id = ?").bind(id).first();
}

export async function findConnectedAccount(db, provider, providerUserId, email) {
  const userId = canonicalProviderUserId(provider, providerUserId);
  const byId = provider === "gmail"
    ? await db.prepare(
      "SELECT * FROM mail_connected_accounts WHERE provider = ? AND lower(provider_user_id) = ? ORDER BY created_at ASC LIMIT 1"
    ).bind(provider, userId).first()
    : await db.prepare(
      "SELECT * FROM mail_connected_accounts WHERE provider = ? AND provider_user_id = ? ORDER BY created_at ASC LIMIT 1"
    ).bind(provider, userId).first();
  if (byId || !email) return byId || null;
  return db.prepare(
    "SELECT * FROM mail_connected_accounts WHERE provider = ? AND lower(email) = lower(?) ORDER BY created_at ASC LIMIT 1"
  ).bind(provider, String(email)).first();
}

export async function saveOAuthState(db, { stateHash, provider, verifier, expiresAt }) {
  await db.prepare("DELETE FROM mail_oauth_states WHERE expires_at < ?").bind(Math.floor(Date.now() / 1000)).run();
  await db.prepare(
    "INSERT INTO mail_oauth_states (state_hash, provider, code_verifier, expires_at) VALUES (?, ?, ?, ?)"
  ).bind(stateHash, provider, verifier, expiresAt).run();
}

export async function consumeOAuthState(db, stateHash, now) {
  return db.prepare(
    "DELETE FROM mail_oauth_states WHERE state_hash = ? AND expires_at >= ? RETURNING provider, code_verifier"
  ).bind(stateHash, now).first();
}

export async function saveConnectedAccount(db, account) {
  const providerUserId = canonicalProviderUserId(account.provider, account.providerUserId);
  const email = String(account.email || "").toLowerCase();
  const old = await findConnectedAccount(db, account.provider, providerUserId, email);
  if (old) {
    await db.prepare(
      `UPDATE mail_connected_accounts
       SET provider_user_id = ?, email = ?, refresh_token = ?, access_token = ?,
           access_expires_at = ?, status = 'connected', last_error = NULL, updated_at = ?
       WHERE id = ?`
    ).bind(
      providerUserId, email, account.refreshToken, account.accessToken,
      account.accessExpiresAt, account.now, old.id,
    ).run();
    return old.id;
  }
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO mail_connected_accounts
       (id, provider, provider_user_id, email, refresh_token, access_token, access_expires_at,
        status, last_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'connected', NULL, ?, ?)
     ON CONFLICT(provider, provider_user_id) DO UPDATE SET
       email = excluded.email, refresh_token = excluded.refresh_token,
       access_token = excluded.access_token, access_expires_at = excluded.access_expires_at,
       status = 'connected', last_error = NULL, updated_at = excluded.updated_at`
  ).bind(
    id, account.provider, providerUserId, email,
    account.refreshToken, account.accessToken, account.accessExpiresAt,
    account.now, account.now,
  ).run();
  return id;
}

export async function updateConnectedTokens(
  db, id, { refreshToken, accessToken, accessExpiresAt }, expectedRefreshToken = null,
) {
  const now = Math.floor(Date.now() / 1000);
  if (!expectedRefreshToken) {
    await db.prepare(
      `UPDATE mail_connected_accounts
       SET refresh_token = ?, access_token = ?, access_expires_at = ?, status = 'connected',
           last_error = NULL, updated_at = ?
       WHERE id = ?`
    ).bind(refreshToken, accessToken, accessExpiresAt, now, id).run();
    return true;
  }
  const result = await db.prepare(
    `UPDATE mail_connected_accounts
     SET refresh_token = ?, access_token = ?, access_expires_at = ?, status = 'connected',
         last_error = NULL, updated_at = ?
     WHERE id = ? AND refresh_token = ?`
  ).bind(refreshToken, accessToken, accessExpiresAt, now, id, expectedRefreshToken).run();
  return Number(result.meta?.changes || 0) > 0;
}

export async function markConnectedAccountNeedsLogin(db, id, { expectedRefreshToken = null } = {}) {
  const now = Math.floor(Date.now() / 1000);
  if (!expectedRefreshToken) {
    const result = await db.prepare(
      `UPDATE mail_connected_accounts
       SET status = 'reauthorize', last_error = 'Sign in again to resume mail', updated_at = ?
       WHERE id = ?`
    ).bind(now, id).run();
    return Number(result.meta?.changes || 0) > 0;
  }
  const result = await db.prepare(
    `UPDATE mail_connected_accounts
     SET status = 'reauthorize', last_error = 'Sign in again to resume mail', updated_at = ?
     WHERE id = ? AND refresh_token = ?`
  ).bind(now, id, expectedRefreshToken).run();
  return Number(result.meta?.changes || 0) > 0;
}
