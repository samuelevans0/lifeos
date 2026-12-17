import { json, readJson, HttpError } from "../lib/http.js";
import { getVault, verifyAuthToken, setPassword } from "../db/vault.js";
import { createSession, revokeSession, revokeAll, revokeOthers, listSessions, revokeById, sessionId } from "../db/sessions.js";
import { countAttempt, clearAttempts, tooMany } from "../lib/attempts.js";
import { forgetWalletKey } from "./wallet.js";
import { sessionCookie, clearCookie, readCookie, SESSION_TTL_MS } from "../lib/session.js";

// Pre-auth by necessity: the client needs the salt and iteration count to
// derive the token it is about to send. Both are public values.
export async function handleKdf(request, env) {
  const vault = await getVault(env.DB);
  if (!vault) return json({ setup: false });
  return json({ setup: true, kdfSalt: vault.kdf_salt, kdfIterations: vault.kdf_iterations });
}

// Password attempts per client and in total per window. The client's 600k-round
// PBKDF2 slows each guess; this caps how many the server will take. A right
// password clears that client's count. The total is higher so the owner's own
// typos never reach it; an attack spread over many addresses can hold up new
// sign-ins for a window, which signed-in devices do not notice. Changing the
// password needs a session, so it answers only to its own client's count.
export const LOGIN_FAILURE_LIMIT = 10;
export const LOGIN_GLOBAL_LIMIT = 100;
export const LOGIN_FAILURE_WINDOW_MS = 15 * 60 * 1000;
const PER_CLIENT = { limit: LOGIN_FAILURE_LIMIT, windowMs: LOGIN_FAILURE_WINDOW_MS };

export async function handleLogin(request, env) {
  const body = await readJson(request);
  if (typeof body.authToken !== "string") throw new HttpError(400, "missing authToken");

  const limited = await countAttempt(env.DB, request, { ...PER_CLIENT, totalLimit: LOGIN_GLOBAL_LIMIT });
  if (limited) return tooMany(limited);
  if (!(await verifyAuthToken(env.DB, body.authToken))) throw new HttpError(401, "unauthorized");
  await clearAttempts(env.DB, request);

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
  await forgetWalletKey(env);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handlePassword(request, env) {
  const body = await readJson(request);
  for (const key of ["currentAuthToken", "newAuthToken"]) {
    if (typeof body[key] !== "string" || !body[key]) throw new HttpError(400, `missing ${key}`);
  }

  // A live session is not enough to change the password -- an unattended
  // logged-in browser must not be able to lock the owner out.
  const limited = await countAttempt(env.DB, request, PER_CLIENT);
  if (limited) return tooMany(limited);
  if (!(await verifyAuthToken(env.DB, body.currentAuthToken))) throw new HttpError(403, "wrong password");
  await clearAttempts(env.DB, request);

  await setPassword(env.DB, body.newAuthToken);
  // Whoever knew the old password may hold a session; only this device stays.
  await revokeOthers(env.DB, readCookie(request));
  await forgetWalletKey(env);
  return json({ ok: true });
}
