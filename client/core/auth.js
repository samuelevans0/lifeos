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
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return res.json();
}

export async function checkSetup(fetchImpl = fetch) {
  const res = await fetchImpl("/api/kdf");
  if (!res.ok) throw new Error(`kdf failed: ${res.status}`);
  return res.json();
}

export async function setupVault(password, fetchImpl = fetch) {
  const kdfSalt = toHex(randomBytes(16));
  const authToken = await deriveAuthToken(password, kdfSalt, ITERATIONS);
  return postJson(fetchImpl, "/api/setup", {
    authToken, kdfSalt, kdfIterations: ITERATIONS, deviceId: await deviceId(),
  });
}

export async function login(password, fetchImpl = fetch) {
  const kdf = await checkSetup(fetchImpl);
  if (!kdf.setup) throw new Error("not-set-up");
  // Use the server's stated iteration count so raising it later needs no
  // client rebuild.
  const authToken = await deriveAuthToken(password, kdf.kdfSalt, kdf.kdfIterations);
  return postJson(fetchImpl, "/api/login", { authToken, deviceId: await deviceId() });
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

export async function deviceId() {
  const { openDb, get, put } = await import("./idb.js");
  const db = await openDb();
  const row = await get(db, "meta", "deviceId");
  if (row) return row.v;
  const id = crypto.randomUUID();
  await put(db, "meta", { k: "deviceId", v: id });
  return id;
}
