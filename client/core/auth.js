// Network + derivation layer for first-run setup and login. No DOM here --
// client/ui/login.js owns the screen; this file owns talking to the server
// and never leaks the raw password past deriveAuthToken().
import { deriveAuthToken, randomBytes, toHex } from "./crypto.js";

const ITERATIONS = 600000;

async function postJson(fetchImpl, path, body) {
  const res = await fetchImpl(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 401 || res.status === 403) throw new Error("wrong-password");
  if (res.status === 429) throw new Error("too-many-attempts");
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return res.json();
}

export async function checkSetup(fetchImpl = fetch) {
  const res = await fetchImpl("/api/kdf");
  if (!res.ok) throw new Error(`kdf failed: ${res.status}`);
  return res.json();
}

export async function setupVault(password, fetchImpl = fetch, dbName) {
  const kdfSalt = toHex(randomBytes(16));
  const authToken = await deriveAuthToken(password, kdfSalt, ITERATIONS);
  return postJson(fetchImpl, "/api/setup", {
    authToken, kdfSalt, kdfIterations: ITERATIONS, deviceId: await deviceId(dbName),
  });
}

export async function login(password, fetchImpl = fetch, dbName, existingKdf) {
  const kdf = existingKdf ?? await checkSetup(fetchImpl);
  if (!kdf.setup) throw new Error("not-set-up");
  // Use the server's stated iteration count so raising it later needs no
  // client rebuild.
  const authToken = await deriveAuthToken(password, kdf.kdfSalt, kdf.kdfIterations);
  return postJson(fetchImpl, "/api/login", { authToken, deviceId: await deviceId(dbName) });
}

export async function changePassword(currentPassword, newPassword, fetchImpl = fetch) {
  const kdf = await checkSetup(fetchImpl);
  return postJson(fetchImpl, "/api/password", {
    currentAuthToken: await deriveAuthToken(currentPassword, kdf.kdfSalt, kdf.kdfIterations),
    newAuthToken: await deriveAuthToken(newPassword, kdf.kdfSalt, kdf.kdfIterations),
  });
}

export async function logout(fetchImpl = fetch) {
  return postJson(fetchImpl, "/api/logout", {});
}

// The product requirement is "password lock, but stay signed in via
// cookies" -- the session cookie is good for 90 days
// (src/lib/session.js), so a fresh page load must not force the password
// prompt while it's still valid. checkSetup()/`/api/kdf` carries no auth
// signal, and the cookie is HttpOnly (unreadable from JS either way), so
// this probes GET /api/sessions -- session-gated since Task 7, otherwise
// only consumed by the Settings screen -- purely to answer "is the cookie
// still good." Three outcomes, not two: a thrown request (offline, DNS
// failure) is deliberately not folded into "unauthenticated" -- the
// local-first store is still usable without the network, and showing a
// login form whose submission cannot succeed would be the wrong failure
// mode for a local-first app. Only a real 401 (requireSession's own
// response, src/lib/session.js) means "no session" -- any other non-ok
// status (a 500, say) means the server is reachable but broken, which is
// much closer to "offline" than to "you are logged out," so it gets the
// same treatment as a dropped connection rather than gating behind a form
// that can't succeed either.
export async function checkSession(fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl("/api/sessions");
  } catch {
    return "offline";
  }
  if (res.ok) return "authenticated";
  if (res.status === 401) return "unauthenticated";
  return "offline";
}

// The pure decision checkSession()'s answer turns into, extracted so it can
// be tested directly rather than only inline inside client/main.js's
// boot() -- which cannot be exercised by this suite (no DOM environment is
// added here; views are verified by screenshot, not jsdom, per this
// codebase's established pattern, see docs/PROGRESS.md). An inverted
// comparison in boot() would show the login form to an already-
// authenticated owner -- the exact bug this task exists to prevent -- and
// a green suite that only covered checkSession() itself would never catch
// it. screenFor is that seam: boot() becomes a thin mount step around a
// decision this file pins with tests.
export function screenFor(sessionState) {
  if (sessionState === "authenticated") return "shell";
  if (sessionState === "unauthenticated") return "login";
  if (sessionState === "offline") return "shell-offline";
  // An unrecognized value (a future sessionState nothing here knows about
  // yet, or a caller passing something unexpected) must never default to
  // "login" -- that would silently gate the owner's own data behind a
  // password form for a reason nobody chose. "shell-offline" is the same
  // safe default the real offline branch uses: show what is already
  // cached locally, with a visible indicator, rather than either assuming
  // full connectivity or blocking access outright.
  return "shell-offline";
}

export async function deviceId(dbName) {
  const { openDb, get, put } = await import("./idb.js");
  const db = await openDb(dbName);
  const row = await get(db, "meta", "deviceId");
  if (row) return row.v;
  const id = crypto.randomUUID();
  await put(db, "meta", { k: "deviceId", v: id });
  return id;
}
