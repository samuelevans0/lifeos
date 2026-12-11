// HMAC verification for the /ingest/mail machine endpoint. Kept separate
// from src/lib/tempmail-hmac.js even though the algorithm is identical --
// the two sign against different secrets (MAIL_INGEST_SECRET vs
// INGEST_SECRET) for different relays, and a shared module would invite a
// future bug where one relay's credential could forge mail into the other's
// tables. Scheme: HMAC-SHA256(secret, "<ts>.<sha256hex(raw)>"), sent as
// x-mail-signature with ts in x-mail-timestamp -- must match the relay
// Worker's signing code byte for byte.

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

export async function signIngestForTest(secret, ts, rawBytes) {
  return hmacHex(secret, `${ts}.${await sha256Hex(rawBytes)}`);
}
