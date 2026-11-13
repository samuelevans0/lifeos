// Task 15A's end-to-end proof: unit tests show client/core/sync.js pushes
// and pulls correctly against a *fake* fetch, but nothing before this script
// ever proved two real devices actually converge through a real
// `wrangler dev` server. This is that proof.
//
// "Two devices" here means two separate IndexedDB databases with different
// deviceIds -- exactly the isolation tests/client/sync.test.js already uses
// between test cases (openDb(uniqueName), fresh each time), just used twice
// in the same process instead of once. Node has no native IndexedDB, so
// `fake-indexeddb/auto` polyfills the global the same way
// tests/client/setup.js does; client/core/idb.js's `indexedDB.open(name, 1)`
// can't tell that global apart from a browser's, so createStore()'s reads,
// writes, and outbox draining all run unmodified, real code. The only thing
// simulated is "two browser tabs" -- the sync engine, the HTTP requests, the
// Worker, and the D1-backed records API are all exercised for real.
//
// Usage: with `wrangler dev` already running (see docs/PROGRESS.md/the repo
// README for the port), run:
//   node scripts/verify-sync.mjs
// Override the origin with SOS_ORIGIN if not the default.
import "fake-indexeddb/auto";
import { openDb } from "../client/core/idb.js";
import { createStore } from "../client/core/store.js";
import { createSync } from "../client/core/sync.js";
import { deriveAuthToken, randomBytes, toHex } from "../client/core/crypto.js";

const ORIGIN = process.env.SOS_ORIGIN || "http://localhost:8787";
// Matches scripts/shot.mjs's default exactly, on purpose: local `wrangler
// dev` D1 state (.wrangler/state) persists across separate script runs and
// separate dev sessions, so there is exactly one vault per machine no matter
// which script claims it first. Reusing the same default means this script
// and shot.mjs can both run setup-or-login against whichever one got there
// first, instead of failing with a 401 the moment two different scripts
// pick two different passwords for what is, on disk, the same vault.
const PASSWORD = process.env.SOS_PASSWORD || "screenshot-password-1234";
// Same reasoning as scripts/shot.mjs: this vault only ever gates local
// script runs, so there is no reason to pay production's 600,000-iteration
// PBKDF2 cost (client/core/auth.js) on every invocation.
const KDF_ITERATIONS = 1000;

function log(...args) {
  console.log(...args);
}

async function postJson(path, body, cookie) {
  const headers = { "content-type": "application/json", origin: ORIGIN };
  if (cookie) headers.cookie = cookie;
  const res = await fetch(`${ORIGIN}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return res;
}

function cookieFrom(res) {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error(`no set-cookie header from ${res.url}`);
  return setCookie.split(";")[0];
}

// Claims the vault (first run against a fresh D1) or logs in against an
// already-claimed one (every subsequent run) -- same setup-or-login fallback
// scripts/shot.mjs uses, since local `wrangler dev` D1 state persists
// between invocations.
async function authenticateDevice(deviceId) {
  const kdfSalt = toHex(randomBytes(16));
  const authToken = await deriveAuthToken(PASSWORD, kdfSalt, KDF_ITERATIONS);

  let res = await postJson("/api/setup", { authToken, kdfSalt, kdfIterations: KDF_ITERATIONS, deviceId });

  if (res.status === 409) {
    const kdfRes = await fetch(`${ORIGIN}/api/kdf`);
    if (!kdfRes.ok) throw new Error(`GET /api/kdf failed: ${kdfRes.status}`);
    const kdf = await kdfRes.json();
    const loginToken = await deriveAuthToken(PASSWORD, kdf.kdfSalt, kdf.kdfIterations);
    res = await postJson("/api/login", { authToken: loginToken, deviceId });
  }

  if (res.status === 401) {
    throw new Error(
      `auth failed for ${deviceId}: 401 -- the local vault is already claimed by a password other than ` +
        `SOS_PASSWORD ("${PASSWORD === "screenshot-password-1234" ? "the shot.mjs/verify-sync.mjs default" : "the SOS_PASSWORD you set"}"). ` +
        "Either set SOS_PASSWORD to whatever password originally claimed this local D1, or reset local dev " +
        'state with: npx wrangler d1 execute samuelos-db --local --command "DELETE FROM vault; DELETE FROM sessions;"',
    );
  }
  if (!res.ok) throw new Error(`auth failed for ${deviceId}: ${res.status} ${await res.text()}`);
  return cookieFrom(res);
}

// A fetchImpl bound to one device's session cookie -- Node's global fetch
// has no cookie jar, unlike a browser, so this is the one thing standing in
// for what two real browser tabs would do automatically. Everything past
// this point (createSync, createStore, the actual HTTP calls) is real.
function fetchFor(cookie) {
  return async (path, init = {}) => {
    const headers = { ...(init.headers || {}), cookie, origin: ORIGIN };
    return fetch(`${ORIGIN}${path}`, { ...init, headers });
  };
}

async function main() {
  log(`verify-sync: two devices against ${ORIGIN}`);

  const deviceAId = `verify-device-a-${crypto.randomUUID()}`;
  const deviceBId = `verify-device-b-${crypto.randomUUID()}`;

  const cookieA = await authenticateDevice(deviceAId);
  const cookieB = await authenticateDevice(deviceBId);
  log(`  authenticated device A (${deviceAId}) and device B (${deviceBId})`);

  // Two separate IndexedDB databases -- distinct names, so fake-indexeddb
  // (one global, same as a real browser's one indexedDB per origin never
  // spans two actual devices either) gives each its own independent
  // records/outbox/meta object stores. Nothing here is shared between them
  // except the real HTTP round trip to the same server.
  const dbA = await openDb(`verify-sync-device-a-${Date.now()}`);
  const dbB = await openDb(`verify-sync-device-b-${Date.now()}`);
  const storeA = createStore({ db: dbA, deviceId: deviceAId });
  const storeB = createStore({ db: dbB, deviceId: deviceBId });

  const syncA = createSync({ store: storeA, fetchImpl: fetchFor(cookieA), onStatus: () => {} });
  const syncB = createSync({ store: storeB, fetchImpl: fetchFor(cookieB), onStatus: () => {} });

  // Round 1: device A creates a record, device B should see it after sync.
  const habitId = crypto.randomUUID();
  await storeA.put("habit", habitId, { name: "Two-device convergence check", createdBy: "device-a" });
  log(`  device A wrote habit ${habitId}`);

  await syncA.runOnce();
  log("  device A synced (pushed the new habit)");

  const beforePull = await storeB.get(habitId);
  if (beforePull) throw new Error("FAIL: device B already had the record before syncing -- test is not isolated");

  await syncB.runOnce();
  log("  device B synced (pulled)");

  const seenOnB = await storeB.get(habitId);
  if (!seenOnB) throw new Error(`FAIL: device B never received habit ${habitId} after syncing`);
  if (seenOnB.body.name !== "Two-device convergence check" || seenOnB.body.createdBy !== "device-a") {
    throw new Error(`FAIL: device B's copy has the wrong body: ${JSON.stringify(seenOnB.body)}`);
  }
  log(`  PASS: device B sees habit ${habitId} written by device A -- body: ${JSON.stringify(seenOnB.body)}`);

  // Round 2: device B edits the same record. This is the harder claim --
  // not just "a new record replicates" but "an update from the OTHER device
  // wins and replicates back," exercising the exact last-write-wins path
  // (shared/merge.js's incomingWins, consumed identically by
  // client/core/store.js's applyRemote and src/db/records.js's upsertMany)
  // that this whole task exists to prove is actually reachable.
  await storeB.put("habit", habitId, { name: "Two-device convergence check (edited by B)", createdBy: "device-a" });
  await syncB.runOnce();
  log("  device B synced (pushed its edit)");

  await syncA.runOnce();
  log("  device A synced (pulled)");

  const editSeenOnA = await storeA.get(habitId);
  if (!editSeenOnA || editSeenOnA.body.name !== "Two-device convergence check (edited by B)") {
    throw new Error(`FAIL: device A never saw device B's edit -- got: ${JSON.stringify(editSeenOnA)}`);
  }
  log(`  PASS: device A sees device B's edit -- body: ${JSON.stringify(editSeenOnA.body)}`);

  log("verify-sync: PASS -- both directions converged through a real wrangler dev server");
}

main().catch((err) => {
  console.error(`verify-sync: FAIL -- ${err.message}`);
  process.exit(1);
});
