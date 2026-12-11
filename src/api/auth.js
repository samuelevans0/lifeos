import { json, readJson, HttpError } from "../lib/http.js";
import { getVault, verifyAuthToken, setPassword } from "../db/vault.js";
import { createSession, revokeSession, revokeAll, revokeOthers, listSessions, revokeById, sessionId } from "../db/sessions.js";
import { sessionCookie, clearCookie, readCookie, SESSION_TTL_MS } from "../lib/session.js";

// Pre-auth by necessity: the client needs the salt and iteration count to
// derive the token it is about to send. Both are public values.
export async function handleKdf(request, env) {
  const vault = await getVault(env.DB);
  if (!vault) return json({ setup: false });
  return json({ setup: true, kdfSalt: vault.kdf_salt, kdfIterations: vault.kdf_iterations });
}

// Password attempts allowed per client (IPv4 address, or IPv6 /64) and in
// total per window, on /api/login and /api/password alike. The client's
// 600k-round PBKDF2 slows each guess; this caps how many the server will take.
// Every attempt is counted atomically BEFORE the password is checked, so
// parallel requests cannot all slip in under the limit, and a limited caller
// learns nothing. A right password clears that client's count. The global cap
// is higher so the owner's own typos never reach it; an attack spread over
// many addresses can lock everyone out for one window, which signed-in
// devices do not notice.
export const LOGIN_FAILURE_LIMIT = 10;
export const LOGIN_GLOBAL_LIMIT = 100;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const GLOBAL_KEY = "*";

// IPv6 users usually hold a whole /64, so one address per guess is free for
// them; count the /64 instead.
export function limitKey(ip) {
  if (!ip || !ip.includes(":")) return ip || "unknown";
  const [head, tail] = ip.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

const COUNT_ATTEMPT = `INSERT INTO login_failures (ip, count, window_start) VALUES (?, 1, ?)
  ON CONFLICT(ip) DO UPDATE SET
    count = CASE WHEN window_start <= ? THEN 1 ELSE count + 1 END,
    window_start = CASE WHEN window_start <= ? THEN excluded.window_start ELSE window_start END
  RETURNING count, window_start`;

// Counts one password attempt. Returns a 429 response when the caller is over
// either limit, or null to go ahead.
async function countAttempt(request, env) {
  const key = limitKey(request.headers.get("CF-Connecting-IP"));
  const now = Date.now();
  const since = now - LOGIN_FAILURE_WINDOW_MS;
  const [, mine, all] = await env.DB.batch([
    env.DB.prepare("DELETE FROM login_failures WHERE window_start <= ? AND ip NOT IN (?, ?)").bind(since, key, GLOBAL_KEY),
    env.DB.prepare(COUNT_ATTEMPT).bind(key, now, since, since),
    env.DB.prepare(COUNT_ATTEMPT).bind(GLOBAL_KEY, now, since, since),
  ]);
  const a = mine.results[0];
  const g = all.results[0];
  const over = [a.count > LOGIN_FAILURE_LIMIT && a, g.count > LOGIN_GLOBAL_LIMIT && g].filter(Boolean);
  if (!over.length) return null;
  const until = Math.max(...over.map((r) => r.window_start + LOGIN_FAILURE_WINDOW_MS));
  return json({ error: "too many attempts" }, 429, { "retry-after": String(Math.max(1, Math.ceil((until - now) / 1000))) });
}

async function clearAttempts(request, env) {
  await env.DB.prepare("DELETE FROM login_failures WHERE ip = ?").bind(limitKey(request.headers.get("CF-Connecting-IP"))).run();
}

export async function handleLogin(request, env) {
  const body = await readJson(request);
  if (typeof body.authToken !== "string") throw new HttpError(400, "missing authToken");

  const limited = await countAttempt(request, env);
  if (limited) return limited;
  if (!(await verifyAuthToken(env.DB, body.authToken))) throw new HttpError(401, "unauthorized");
  await clearAttempts(request, env);

  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS, request.headers.get("user-agent"));
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
}

export async function handleLogout(request, env) {
  const token = readCookie(request);
  if (token) await revokeSession(env.DB, token);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handleSessions(request, env) {
  return json({ sessions: await listSessions(env.DB, readCookie(request)) });
}

// Signs out one other device. This device signs out with /api/logout.
export async function handleRevokeSession(request, env) {
  const body = await readJson(request);
  if (typeof body.id !== "string" || !body.id) throw new HttpError(400, "missing id");
  if (body.id === (await sessionId(readCookie(request) || ""))) throw new HttpError(400, "use sign out for this device");
  if (!(await revokeById(env.DB, body.id))) throw new HttpError(404, "session not found");
  return json({ ok: true });
}

export async function handleRevokeAll(request, env) {
  await revokeAll(env.DB);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handlePassword(request, env) {
  const body = await readJson(request);
  for (const key of ["currentAuthToken", "newAuthToken"]) {
    if (typeof body[key] !== "string" || !body[key]) throw new HttpError(400, `missing ${key}`);
  }

  // A live session is not enough to change the password -- an unattended
  // logged-in browser must not be able to lock the owner out.
  const limited = await countAttempt(request, env);
  if (limited) return limited;
  if (!(await verifyAuthToken(env.DB, body.currentAuthToken))) throw new HttpError(403, "wrong password");
  await clearAttempts(request, env);

  await setPassword(env.DB, body.newAuthToken);
  // Whoever knew the old password may hold a session; only this device stays.
  await revokeOthers(env.DB, readCookie(request));
  return json({ ok: true });
}
