// POST /api/wallet: one Apple Pay purchase, sent by an iPhone Shortcuts
// automation. The phone has no session cookie, so the request carries a key
// made in Settings; only the key's SHA-256 is stored. The key can do one
// thing, add a purchase: it reads nothing back.
//
// Answers are plain sentences because the Shortcut shows them as they are.
//
// A request without a good key writes nothing and reads one row, so guessing
// costs at most the Worker request allowance in reads. A good key is capped
// at HOURLY_LIMIT, counted in the same statement that checks the key.
import { json, readText, HttpError } from "../lib/http.js";
import { todayCivil } from "../../shared/civil.js";
import { WALLET_TAP, WALLET_CARD, cardId, parseAmount, sha256Hex } from "../../shared/wallet.js";

export const HOURLY_LIMIT = 60;
const HOUR_MS = 60 * 60 * 1000;
// A watch and a phone, or a retried Shortcut, can report one purchase twice.
export const REPEAT_MS = 60 * 1000;
const MAX_BYTES = 4096;
const KEY = /^[\w-]{43}$/;

const say = (text, status = 200, headers = {}) =>
  new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers } });

const clean = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Shortcuts sends JSON or a form, and capitalises the field names typed on the
// phone's keyboard. Returns null when the body is neither.
async function readFields(request) {
  const type = request.headers.get("content-type") || "";
  try {
    const text = await readText(request, MAX_BYTES);
    const data = /form/i.test(type)
      ? Object.fromEntries(await new Response(text, { headers: { "content-type": type } }).formData())
      : JSON.parse(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return Object.fromEntries(Object.entries(data).map(([name, value]) => [name.trim().toLowerCase(), value]));
  } catch {
    return null;
  }
}

// Checks the key and counts this request in one statement, so parallel
// requests cannot all pass under the limit. No row back means a wrong key.
async function countUse(env, keyHash, now) {
  const counted = await env.DB
    .prepare(`UPDATE wallet_state SET
        count = CASE WHEN window_start <= ?1 THEN 1 ELSE count + 1 END,
        window_start = CASE WHEN window_start <= ?1 THEN ?2 ELSE window_start END
      WHERE id = 1 AND token_hash = ?3 AND (window_start <= ?1 OR count < ?4)
      RETURNING count, window_start`)
    .bind(now - HOUR_MS, now, keyHash, HOURLY_LIMIT)
    .first();
  if (counted) return counted;
  return env.DB.prepare("SELECT count + 1 AS count, window_start FROM wallet_state WHERE id = 1 AND token_hash = ? AND count >= ?")
    .bind(keyHash, HOURLY_LIMIT).first();
}

async function findAccount(env, card) {
  const row = await env.DB
    .prepare(`SELECT c.body AS card, h.id AS id, h.body AS holding
        FROM records c
        LEFT JOIN records h ON h.id = json_extract(c.body, '$.holding') AND h.type = 'finance_holding' AND h.deleted = 0
       WHERE c.id = ? AND c.type = ? AND c.deleted = 0`)
    .bind(await cardId(card), WALLET_CARD)
    .first();
  if (!row) return {};
  if (JSON.parse(row.card).ignore === true) return { ignore: true };
  if (!row.id) return {};
  const holding = JSON.parse(row.holding);
  if (holding.kind !== "bank" && holding.kind !== "cash") return {};
  return { id: row.id, currency: holding.currency || "USD" };
}

async function civilDate(env, now) {
  const row = await env.DB.prepare("SELECT timezone FROM debrief_state WHERE id = 1").first();
  return todayCivil(new Date(now), row?.timezone || "America/New_York");
}

async function logPurchase(request, env) {
  const fields = await readFields(request);
  if (!fields) return say("Not logged. The request body is not JSON.", 400);
  const key = typeof fields.key === "string" ? fields.key.trim() : "";
  if (!key) return say("Not logged. The key field is missing.", 401);
  const now = Date.now();
  const used = KEY.test(key) && await countUse(env, await sha256Hex(key), now);
  if (!used) return say("Not logged. The key is wrong.", 401);
  if (used.count > HOURLY_LIMIT) {
    return say("Not logged. Too many purchases this hour.", 429, { "retry-after": String(Math.max(1, Math.ceil((used.window_start + HOUR_MS - now) / 1000))) });
  }

  if (!["amount", "merchant", "card"].some((name) => clean(fields[name], 1))) {
    return say("Not logged. The amount, merchant and card fields are missing.", 400);
  }

  const card = clean(fields.card, 60) || "Apple Pay";
  const merchant = clean(fields.merchant, 80) || "Apple Pay";
  const amountText = clean(fields.amount, 30);
  const { amount, currency, refund } = parseAmount(typeof fields.amount === "number" ? fields.amount : amountText);
  if (amount === 0) return say("Nothing to log.");

  const [account, date] = await Promise.all([findAccount(env, card), civilDate(env, now)]);
  if (account.ignore) return say(`Not logged. ${card} is off.`);

  const ready = account.id && amount !== null && currency === account.currency;
  const type = ready ? "finance_txn" : WALLET_TAP;
  const body = ready
    ? { holding: account.id, kind: refund ? "deposit" : "withdraw", amount, date, note: merchant, addedAt: now }
    : { card, merchant, amount, currency, refund, amountText, date, addedAt: now };

  const repeat = await sha256Hex(JSON.stringify([card.toLowerCase(), merchant.toLowerCase(), amount === null ? amountText : [amount, currency, refund]]));
  const claim = crypto.randomUUID();
  // The claim and the record land together or not at all, so a failed write
  // never makes the retry look like a repeat. updated_at is kept past every
  // stored row: a device whose clock runs ahead would otherwise move the sync
  // cursor beyond this one and hide it.
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM wallet_seen WHERE at <= ?").bind(now - REPEAT_MS),
    env.DB.prepare("INSERT INTO wallet_seen (key, at, claim) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING").bind(repeat, now, claim),
    env.DB.prepare(`INSERT INTO records (id, type, updated_at, device_id, deleted, body)
        SELECT ?1, ?2, MAX(?3, (SELECT COALESCE(MAX(updated_at), 0) + 1 FROM records)), 'apple-pay', 0, ?4
         WHERE EXISTS (SELECT 1 FROM wallet_seen WHERE key = ?5 AND claim = ?6)
        RETURNING id`).bind(crypto.randomUUID(), type, now, JSON.stringify(body), repeat, claim),
    env.DB.prepare("UPDATE wallet_state SET last_used_at = ? WHERE id = 1").bind(now),
  ]);
  if (!results[2].results.length) return say(`${amountText || "This purchase"} at ${merchant} was already logged a moment ago.`);
  if (ready) return say(`Logged ${amountText || amount} at ${merchant}.`);
  return say(`${amountText || "A purchase"} at ${merchant}. Finish it in Finances.`);
}

export async function handleWallet(request, env) {
  if (request.method !== "POST") return say("POST only.", 405, { allow: "POST" });
  try {
    return await logPurchase(request, env);
  } catch (err) {
    console.error("wallet:", err);
    return say("Not logged. Add it in Finances.", 500);
  }
}

// The three below are session-gated in src/index.js.
export async function handleWalletStatus(request, env) {
  const row = await env.DB.prepare("SELECT created_at, last_used_at FROM wallet_state WHERE id = 1").first();
  return json({ connected: !!row, createdAt: row?.created_at ?? null, lastUsedAt: row?.last_used_at ?? null });
}

// Makes a key and answers with it once. An older key stops working.
export async function handleWalletConnect(request, env) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (!KEY.test(key)) throw new HttpError(500, "could not make a key");
  await env.DB
    .prepare(`INSERT INTO wallet_state (id, token_hash, created_at) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at`)
    .bind(await sha256Hex(key), Date.now())
    .run();
  return json({ key }, 200, { "cache-control": "no-store" });
}

// Also run when the password changes or every device is signed out: whoever
// could have read the key must not keep it.
export const forgetWalletKey = (env) => env.DB.prepare("DELETE FROM wallet_state WHERE id = 1").run();

export async function handleWalletDisconnect(request, env) {
  await forgetWalletKey(env);
  return json({ ok: true });
}
