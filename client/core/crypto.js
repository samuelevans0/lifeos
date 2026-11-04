// Password hashing only. There is no end-to-end encryption in SamuelOS
// (spec section 8) -- records are stored as plaintext JSON.
//
// The 600k-iteration PBKDF2 runs HERE, in the browser, rather than on the
// server, because Cloudflare Workers enforce a per-invocation CPU limit that a
// slow KDF would blow. The server fast-hashes the result; the expensive work is
// still spent once per password guess by anyone attacking a leaked database.

const enc = new TextEncoder();

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function deriveAuthToken(password, saltHex, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(saltHex), iterations, hash: "SHA-256" },
    base,
    256,
  );
  return toHex(new Uint8Array(bits));
}
