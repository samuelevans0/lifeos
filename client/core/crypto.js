const enc = new TextEncoder();
const dec = new TextDecoder();

export function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function toHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export function toB64(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function fromB64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function deriveMasterKey(password, saltKdf, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: saltKdf, iterations, hash: "SHA-256" },
    base,
    256,
  );
  return new Uint8Array(bits);
}

// Two independent subkeys from one master key. The server receives the "auth"
// subkey and can never work backwards to the "wrap" subkey.
export async function deriveSubkey(masterKeyBytes, info) {
  const base = await crypto.subtle.importKey("raw", masterKeyBytes, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode(info) },
    base,
    256,
  );
  return new Uint8Array(bits);
}

export async function authTokenFrom(masterKeyBytes) {
  return toHex(await deriveSubkey(masterKeyBytes, "samuelos:auth"));
}

export async function kekFrom(masterKeyBytes) {
  const raw = await deriveSubkey(masterKeyBytes, "samuelos:wrap");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function generateDek() {
  return randomBytes(32);
}

export async function importDek(dekBytes, extractable = false) {
  return crypto.subtle.importKey("raw", dekBytes, { name: "AES-GCM" }, extractable, ["encrypt", "decrypt"]);
}

async function seal(key, plaintextBytes) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintextBytes);
  return { iv, ciphertext: new Uint8Array(ct) };
}

async function open(key, iv, ciphertext) {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new Uint8Array(pt);
}

export async function wrapDek(kek, dekBytes) {
  return seal(kek, dekBytes);
}

export async function unwrapDek(kek, iv, ciphertext) {
  return open(kek, iv, ciphertext);
}

export async function encryptRecord(dekKey, obj) {
  return seal(dekKey, enc.encode(JSON.stringify(obj)));
}

export async function decryptRecord(dekKey, iv, ciphertext) {
  return JSON.parse(dec.decode(await open(dekKey, iv, ciphertext)));
}

const VERIFIER_CONSTANT = "samuelos:verifier:v1";

export async function makeVerifier(dekKey) {
  return seal(dekKey, enc.encode(VERIFIER_CONSTANT));
}

export async function checkVerifier(dekKey, iv, ciphertext) {
  try {
    return dec.decode(await open(dekKey, iv, ciphertext)) === VERIFIER_CONSTANT;
  } catch {
    return false;
  }
}

// Crockford base32 without I, L, O or U -- these are the characters people
// mistranscribe when copying a printed code by hand.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function generateRecoveryCode() {
  const bytes = randomBytes(24);
  const chars = [...bytes].map((b) => ALPHABET[b % ALPHABET.length]);
  return chars.join("").match(/.{4}/g).join("-");
}
