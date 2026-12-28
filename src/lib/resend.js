// Outbound send via Resend's REST API, and verification of Resend's
// (Svix-signed) delivery-status webhooks. Ported from the standalone My
// Email app, self-contained rather than importing a shared config/crypto
// module SamuelOS doesn't have -- same "duplicate rather than share a
// coincidental abstraction" call src/api/tick.js's wallClockTime makes.
// Extended here to accept outgoing attachments, which My Email's original
// version never sent.

const enc = new TextEncoder();
const WEBHOOK_SKEW_SEC = 300;

export class ResendError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function sendEmail(env, { from, to, cc, bcc, subject, text, headers, attachments }, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.RESEND_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from, to, subject, text,
        ...(cc && cc.length ? { cc } : {}),
        ...(bcc && bcc.length ? { bcc } : {}),
        ...(headers && Object.keys(headers).length ? { headers } : {}),
        ...(attachments && attachments.length ? { attachments } : {}),
      }),
    });
  } catch {
    throw new ResendError("could not reach the mail provider", 502);
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) {
    throw new ResendError((data && data.message) || `mail provider returned HTTP ${res.status}`, res.status);
  }
  return { id: data && data.id };
}

export function messageIdHeader(raw) {
  if (typeof raw !== "string" || raw.length > 998) return null;
  const id = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1) : raw;
  return /^[^<>\s@]+@[^<>\s@]+$/.test(id) ? `<${id}>` : null;
}

// The send response gives a Resend API ID, distinct from the SMTP Message-ID.
export async function sentMessageId(env, id, fetchImpl = fetch) {
  const response = await fetchImpl(`https://api.resend.com/emails/${encodeURIComponent(id)}`, {
    method: "GET", headers: { authorization: `Bearer ${env.RESEND_API_KEY}` },
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) return null;
  return messageIdHeader((await response.json()).message_id);
}

function timingSafeEqualStr(a, b) {
  const max = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < max; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Svix webhook signature check (Resend signs delivery-status callbacks with
// Svix). Multiple space-separated v1,<sig> entries in the header are Svix's
// rotation mechanism -- any one matching is sufficient.
export async function verifyResendWebhook(request, secret, bodyText, nowSec = Math.floor(Date.now() / 1000)) {
  const id = request.headers.get("svix-id") || "";
  const ts = request.headers.get("svix-timestamp") || "";
  const sigHeader = request.headers.get("svix-signature") || "";
  if (!id || !ts || !sigHeader || !secret) return false;
  const tsNum = parseInt(ts, 10);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > WEBHOOK_SKEW_SEC) return false;
  let keyBytes;
  try {
    keyBytes = b64ToBytes(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  } catch {
    return false;
  }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = bytesToB64(new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${bodyText}`))
  ));
  for (const part of sigHeader.split(/\s+/)) {
    const comma = part.indexOf(",");
    if (comma < 0) continue;
    if (part.slice(0, comma) === "v1" && timingSafeEqualStr(part.slice(comma + 1), expected)) return true;
  }
  return false;
}
