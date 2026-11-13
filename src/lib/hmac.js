// HMAC-SHA256 verification for the /api/tick machine endpoint (Task 18).
//
// Contract with the cron pinger (Task 20, not built yet -- this module
// defines the contract it must implement):
//   POST /api/tick
//   X-Tick-Signature: <hex HMAC-SHA256 of the raw request body, keyed with TICK_SECRET>
//   body (exact bytes covered by the signature): {"ts": <unix seconds integer>}
//
// Signing the BODY itself, not a separate header, means `ts` cannot be
// altered independently of the signature that vouches for it. Checking `ts`
// against the current time means a captured request+signature pair -- e.g.
// from a log -- stops working after MAX_SKEW_SEC instead of being valid
// forever.

const enc = new TextEncoder();

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Constant-time compare. Unlike src/db/vault.js's timingSafeEqual (which
// assumes equal-length inputs, true for two hash outputs of the same
// algorithm), a signature received over HTTP could be any length an
// attacker chooses, so a length mismatch is folded into the diff instead of
// short-circuiting -- returning early on `a.length !== b.length` would leak
// the true signature's length through timing.
function timingSafeEqualStr(a, b) {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

const MAX_SKEW_SEC = 300;

export async function verifyTickSignature(secret, rawBody, signature, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret || !signature || typeof rawBody !== "string") return false;

  const expected = await hmacHex(secret, rawBody);
  if (!timingSafeEqualStr(signature, expected)) return false;

  let ts;
  try {
    ts = JSON.parse(rawBody).ts;
  } catch {
    return false;
  }
  return Number.isFinite(ts) && Math.abs(nowSec - ts) <= MAX_SKEW_SEC;
}
