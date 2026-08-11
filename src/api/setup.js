import { json, readJson, HttpError, checkOrigin } from "../lib/http.js";
import { getVault, createVault } from "../db/vault.js";
import { createSession } from "../db/sessions.js";
import { sessionCookie, SESSION_TTL_MS } from "../lib/session.js";

export async function handleSetup(request, env) {
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

  // TOCTOU between this check and the INSERT below: two concurrent first-run
  // requests could both pass it. Harmless -- `vault.id` has
  // `PRIMARY KEY CHECK (id = 1)`, so the loser's INSERT fails outright (a
  // 500) rather than silently overwriting the winner's claim. Single-user,
  // first-run-only, so a transaction isn't worth it here.
  if (await getVault(env.DB)) throw new HttpError(409, "already claimed");

  const body = await readJson(request);
  for (const key of ["authToken", "kdfSalt", "kdfIterations"]) {
    if (body[key] === undefined || body[key] === null || body[key] === "") {
      throw new HttpError(400, `missing ${key}`);
    }
  }

  await createVault(env.DB, body);
  const token = await createSession(env.DB, body.deviceId, body.deviceLabel, SESSION_TTL_MS);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(token) });
}
