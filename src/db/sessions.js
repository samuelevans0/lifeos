function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Last-seen is written at most this often, not on every request.
const SEEN_EVERY_MS = 5 * 60 * 1000;

export async function createSession(db, deviceId, label, ttlMs, userAgent) {
  const token = randomToken();
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db
      .prepare("INSERT INTO sessions (token, device_id, label, created_at, expires_at, last_seen_at, user_agent) VALUES (?,?,?,?,?,?,?)")
      .bind(token, deviceId || "unknown", label || null, now, now + ttlMs, now, userAgent ? userAgent.slice(0, 300) : null),
  ]);
  return token;
}

export async function verifySession(db, token) {
  const row = await db.prepare("SELECT * FROM sessions WHERE token = ?").bind(token).first();
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at <= now) return null;
  if (!row.last_seen_at || now - row.last_seen_at > SEEN_EVERY_MS) {
    await db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token = ?").bind(now, token).run();
  }
  return row;
}

// The list never carries tokens: each session is named by a hash of its token.
export async function sessionId(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// "iPhone · Safari" from a user agent; null when there is nothing to go on.
export function deviceName(ua) {
  if (!ua) return null;
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android"
    : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "Chromebook"
    : /Linux/.test(ua) ? "Linux" : null;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari" : null;
  return [os, browser].filter(Boolean).join(" · ") || null;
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

export async function listSessions(db, currentToken) {
  const { results } = await db
    .prepare("SELECT token, label, user_agent, created_at, last_seen_at FROM sessions WHERE expires_at > ? ORDER BY COALESCE(last_seen_at, created_at) DESC")
    .bind(Date.now())
    .all();
  return Promise.all(results.map(async (r) => ({
    id: await sessionId(r.token),
    name: r.label || deviceName(r.user_agent),
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at ?? null,
    current: r.token === currentToken,
  })));
}

// Signs out one session by its listed id. Returns false when no session has it.
export async function revokeById(db, id) {
  const { results } = await db.prepare("SELECT token FROM sessions").all();
  for (const { token } of results) {
    if ((await sessionId(token)) === id) {
      await revokeSession(db, token);
      return true;
    }
  }
  return false;
}
