function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createSession(db, deviceId, label, ttlMs) {
  const token = randomToken();
  const now = Date.now();
  await db
    .prepare("INSERT INTO sessions (token, device_id, label, created_at, expires_at) VALUES (?,?,?,?,?)")
    .bind(token, deviceId || "unknown", label || null, now, now + ttlMs)
    .run();
  return token;
}

export async function verifySession(db, token) {
  const row = await db.prepare("SELECT * FROM sessions WHERE token = ?").bind(token).first();
  if (!row) return null;
  if (row.expires_at <= Date.now()) return null;
  return row;
}

export async function revokeSession(db, token) {
  await db.prepare("DELETE FROM sessions WHERE token = ?").bind(token).run();
}

export async function revokeAll(db) {
  await db.prepare("DELETE FROM sessions").run();
}

export async function revokeOthers(db, keepToken) {
  await db.prepare("DELETE FROM sessions WHERE token != ?").bind(keepToken || "").run();
}

export async function listSessions(db) {
  const { results } = await db
    .prepare("SELECT device_id, label, created_at, expires_at FROM sessions ORDER BY created_at DESC")
    .all();
  return results;
}
