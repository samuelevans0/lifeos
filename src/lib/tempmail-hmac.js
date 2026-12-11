// HMAC verification for the /ingest machine endpoint. Kept separate from
// src/lib/hmac.js (which verifies /api/tick) rather than generalized -- the
// two schemes sign different things and merging them buys nothing but a
// shared indirection. Scheme (must match the relay Worker's
// relay/worker.js byte for byte): HMAC-SHA256(secret, "<ts>.<sha256hex(raw)>")
// sent as x-mail-signature, with ts in x-mail-timestamp.

const enc = new TextEncoder();

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Length folded into the diff, not short-circuited, so a signature of the
// wrong length can't leak the real one's length through timing.
function timingSafeEqualStr(a, b) {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const MAX_SKEW_SEC = 300;

export async function verifyIngestSignature(secret, ts, rawBytes, signature, nowSec = Math.floor(Date.now() / 1000)) {
  // An unset secret would otherwise become the HMAC key "undefined".
  if (typeof secret !== "string" || !secret) return false;
  const tsNum = parseInt(ts, 10);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > MAX_SKEW_SEC) return false;
  const expected = await hmacHex(secret, `${ts}.${await sha256Hex(rawBytes)}`);
  return timingSafeEqualStr(signature, expected);
}

// Test-only helper mirroring the relay Worker's own signing code, so the
// test suite proves against the real algorithm rather than a hand-copied
// stand-in that could silently drift.
export async function signIngestForTest(secret, ts, rawBytes) {
  return hmacHex(secret, `${ts}.${await sha256Hex(rawBytes)}`);
}
