import { json, readJson, HttpError, checkOrigin } from "../lib/http.js";
import { getVault, verifyAuthToken, setPassword } from "../db/vault.js";
import { createSession, revokeSession, revokeAll, listSessions } from "../db/sessions.js";
import { sessionCookie, clearCookie, readCookie, requireSession, SESSION_TTL_MS } from "../lib/session.js";

// Pre-auth by necessity: the client needs the salt and iteration count to
// derive the token it is about to send. Both are public values.
export async function handleKdf(request, env) {
  const vault = await getVault(env.DB);
  if (!vault) return json({ setup: false });
  return json({ setup: true, kdfSalt: vault.kdf_salt, kdfIterations: vault.kdf_iterations });
}

export async function handleLogin(request, env) {
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

  const body = await readJson(request);
  if (typeof body.authToken !== "string") throw new HttpError(400, "missing authToken");
  if (!(await verifyAuthToken(env.DB, body.authToken))) throw new HttpError(401, "unauthorized");

  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
}

export async function handleLogout(request, env) {
  const token = readCookie(request);
  if (token) await revokeSession(env.DB, token);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handleSessions(request, env) {
  await requireSession(request, env);
  return json({ sessions: await listSessions(env.DB) });
}

export async function handleRevokeAll(request, env) {
  await requireSession(request, env);
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");
  await revokeAll(env.DB);
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}

export async function handlePassword(request, env) {
  await requireSession(request, env);
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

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
