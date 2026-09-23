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
  const old = await db.prepare(
    "SELECT id FROM mail_connected_accounts WHERE provider = ? AND provider_user_id = ?"
  ).bind(account.provider, account.providerUserId).first();
  const id = old?.id || crypto.randomUUID();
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
    id, account.provider, account.providerUserId, account.email,
    account.refreshToken, account.accessToken, account.accessExpiresAt,
    account.now, account.now,
  ).run();
  return id;
}

export async function updateConnectedTokens(db, id, { refreshToken, accessToken, accessExpiresAt }) {
  await db.prepare(
    "UPDATE mail_connected_accounts SET refresh_token = ?, access_token = ?, access_expires_at = ?, status = 'connected', last_error = NULL, updated_at = ? WHERE id = ?"
  ).bind(refreshToken, accessToken, accessExpiresAt, Math.floor(Date.now() / 1000), id).run();
}

export async function markConnectedAccountNeedsLogin(db, id) {
  await db.prepare(
    "UPDATE mail_connected_accounts SET status = 'reauthorize', last_error = 'Sign in again to resume mail', updated_at = ? WHERE id = ?"
  ).bind(Math.floor(Date.now() / 1000), id).run();
}
