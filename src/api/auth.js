import { json, readJson, HttpError } from "../lib/http.js";
import { getVault, verifyAuthToken, setPassword } from "../db/vault.js";
import { createSession, revokeSession, revokeAll, listSessions } from "../db/sessions.js";
import { sessionCookie, clearCookie, readCookie, SESSION_TTL_MS } from "../lib/session.js";

// Pre-auth by necessity: the client needs the salt and iteration count to
// derive the token it is about to send. Both are public values.
export async function handleKdf(request, env) {
  const vault = await getVault(env.DB);
  if (!vault) return json({ setup: false });
  return json({ setup: true, kdfSalt: vault.kdf_salt, kdfIterations: vault.kdf_iterations });
}

// Wrong passwords allowed per client IP per window. The client's 600k-round
// PBKDF2 slows each guess, but without this cap the endpoint itself would take
// guesses forever. Per IP rather than global, so nobody else can lock the
// owner out. Checked before the password, so a limited caller learns nothing.
export const LOGIN_FAILURE_LIMIT = 10;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;

function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

export async function handleLogin(request, env) {
  const body = await readJson(request);
  if (typeof body.authToken !== "string") throw new HttpError(400, "missing authToken");

  const ip = clientIp(request);
  const now = Date.now();
  const since = now - LOGIN_FAILURE_WINDOW_MS;
  const failures = await env.DB.prepare("SELECT count, window_start FROM login_failures WHERE ip = ?").bind(ip).first();
  if (failures && failures.window_start > since && failures.count >= LOGIN_FAILURE_LIMIT) {
    const retryAfter = Math.ceil((failures.window_start + LOGIN_FAILURE_WINDOW_MS - now) / 1000);
    return json({ error: "too many attempts" }, 429, { "retry-after": String(retryAfter) });
  }

  if (!(await verifyAuthToken(env.DB, body.authToken))) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM login_failures WHERE window_start <= ?").bind(since),
      env.DB.prepare(
        "INSERT INTO login_failures (ip, count, window_start) VALUES (?, 1, ?) ON CONFLICT(ip) DO UPDATE SET count = count + 1",
      ).bind(ip, now),
    ]);
    throw new HttpError(401, "unauthorized");
  }
  if (failures) await env.DB.prepare("DELETE FROM login_failures WHERE ip = ?").bind(ip).run();

  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
}

export async function handleLogout(request, env) {
  const token = readCookie(request);
  if (token) await revokeSession(env.DB, token);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handleSessions(request, env) {
  return json({ sessions: await listSessions(env.DB) });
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
  if (!(await verifyAuthToken(env.DB, body.currentAuthToken))) throw new HttpError(403, "wrong password");

  await setPassword(env.DB, body.newAuthToken);
  return json({ ok: true });
}
