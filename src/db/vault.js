const enc = new TextEncoder();

// A SINGLE SHA-256 pass, deliberately. The client has already spent 600,000
// PBKDF2 iterations turning the password into this token, and Cloudflare
// Workers enforce a per-invocation CPU limit that a second slow KDF would
// blow. An attacker holding a leaked password_hash still has to redo the full
// 600k per password guess before they can compute a candidate token, so the
// expensive work is not skipped -- it has simply already been paid.
export async function hashAuthToken(authToken, salt) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`${salt}:${authToken}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function getVault(db) {
  return db.prepare("SELECT * FROM vault WHERE id = 1").first();
}

export async function createVault(db, { kdfSalt, kdfIterations, authToken }) {
  const passwordSalt = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO vault (id, password_hash, password_salt, kdf_salt, kdf_iterations, created_at)
       VALUES (1,?,?,?,?,?)`,
    )
    .bind(await hashAuthToken(authToken, passwordSalt), passwordSalt, kdfSalt, kdfIterations, Date.now())
    .run();
}

export async function verifyAuthToken(db, authToken) {
  const vault = await getVault(db);
  if (!vault) return false;
  const candidate = await hashAuthToken(authToken, vault.password_salt);
  return timingSafeEqual(candidate, vault.password_hash);
}

export async function setPassword(db, authToken, keepToken) {
  const passwordSalt = crypto.randomUUID();
  await db.batch([
    db.prepare("UPDATE vault SET password_hash = ?, password_salt = ? WHERE id = 1")
      .bind(await hashAuthToken(authToken, passwordSalt), passwordSalt),
    db.prepare("DELETE FROM sessions WHERE token != ?").bind(keepToken || ""),
    db.prepare("DELETE FROM wallet_state WHERE id = 1"),
  ]);
}
