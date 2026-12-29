import PostalMime from "postal-mime";
import { json } from "../lib/http.js";
import { verifyIngestSignature } from "../lib/tempmail-hmac.js";
import { sanitizeHtml } from "../lib/sanitize.js";
import { resolveOrCreateAddress, insertMessage, getTmSettings } from "../db/tempmail.js";
import { isLocalPart } from "../lib/validate.js";

const REJECT = { action: "reject", reason: "550 5.1.1 no such mailbox" };

export const LIMITS = {
  storedBodyBytes: 256 * 1024,
  ingestMaxBytes: 25 * 1024 * 1024,
  maxAddresses: 500,
};

const bodyEnc = new TextEncoder();
const bodyDec = new TextDecoder("utf-8", { fatal: false });

function byteLength(s) { return bodyEnc.encode(s).byteLength; }

function sliceBytes(s, maxBytes) {
  const bytes = bodyEnc.encode(s);
  if (bytes.byteLength <= maxBytes) return s;
  return bodyDec.decode(bytes.slice(0, maxBytes)).replace(/�+$/, "");
}

const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// Malformed numeric entities (e.g. &#x110000;, above the max valid Unicode
// codepoint 0x10FFFF) make String.fromCodePoint throw RangeError -- and this
// runs on attacker-reachable inbound mail with no surrounding try/catch, so
// an out-of-range codepoint must not throw. Dropping the entity (empty
// string) is fine here: this output only ever feeds the plain-text snippet,
// never storage or display of the real message body.
function toCodePointOrEmpty(codePoint) {
  return codePoint >= 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : "";
}

function htmlToSnippetText(html) {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => toCodePointOrEmpty(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => toCodePointOrEmpty(parseInt(dec, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/gi, (_, name) => NAMED_ENTITIES[name.toLowerCase()]);
}

export async function handleIngest(request, env) {
  const ts = request.headers.get("x-mail-timestamp") || "";
  const sig = request.headers.get("x-mail-signature") || "";

  if (!env.INGEST_SECRET) return json({ error: "unauthorized" }, 401);
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > LIMITS.ingestMaxBytes) return json({ error: "too large" }, 413);

  // INGEST_SECRET_NEXT is only set while the relay's secret is being changed.
  if (!(await verifyIngestSignature(env.INGEST_SECRET, ts, raw, sig))
    && !(await verifyIngestSignature(env.INGEST_SECRET_NEXT, ts, raw, sig))) {
    return json({ error: "unauthorized" }, 401);
  }

  const toHeader = request.headers.get("x-mail-to") || "";
  const at = toHeader.lastIndexOf("@");
  if (at < 1) return json(REJECT);
  const rcptDomain = toHeader.slice(at + 1).trim().toLowerCase();
  if (rcptDomain !== (env.MAIL_DOMAIN || "").toLowerCase()) return json(REJECT);
  const baseLocal = toHeader.slice(0, at).trim().toLowerCase().split("+")[0];
  if (!isLocalPart(baseLocal)) return json(REJECT);

  const now = Math.floor(Date.now() / 1000);
  const { defaultExpiryHours } = await getTmSettings(env.DB);
  const address = await resolveOrCreateAddress(env.DB, {
    localPart: baseLocal, now, maxAddresses: LIMITS.maxAddresses, expiryHours: defaultExpiryHours,
  });
  if (!address) return json(REJECT);

  // A lost response can trigger a second POST for an already stored delivery.
  const delivery = request.headers.get("x-mail-delivery");
  const retryable = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(delivery);
  const id = retryable ? delivery : crypto.randomUUID();
  if (retryable && await env.DB.prepare("SELECT 1 FROM tm_messages WHERE id = ? AND address_id = ?")
    .bind(id, address.id).first()) return json({ action: "accept" });

  let parsed = null;
  try { parsed = await PostalMime.parse(raw); } catch { parsed = null; }

  let subject = parsed?.subject ?? null;
  let textBody = parsed?.text ?? null;
  let htmlBody = parsed?.html ?? null;
  const fromAddr = parsed?.from?.address ?? request.headers.get("x-mail-from") ?? null;
  const fromName = parsed?.from?.name || null;
  if (!subject && !textBody && !htmlBody) {
    subject = "(unparseable message)";
    textBody = sliceBytes(bodyDec.decode(raw), LIMITS.storedBodyBytes);
  }

  if (htmlBody) htmlBody = await sanitizeHtml(htmlBody);

  let budget = LIMITS.storedBodyBytes;
  let truncated = false;
  if (textBody && byteLength(textBody) > budget) { textBody = sliceBytes(textBody, budget); truncated = true; }
  budget -= textBody ? byteLength(textBody) : 0;
  if (htmlBody && byteLength(htmlBody) > budget) {
    htmlBody = budget > 0 ? sliceBytes(htmlBody, budget) : null;
    truncated = true;
  }
  if (truncated) textBody = (textBody || "") + "\n[truncated]";

  const atts = (parsed?.attachments || []).map((a) => ({
    filename: ((a.filename || "attachment").replace(/[^\w. ()-]/g, "_").slice(0, 120)) || "attachment",
    mime: a.mimeType || "application/octet-stream",
    size: a.content ? (a.content.byteLength ?? a.content.length ?? 0) : 0,
  }));

  const snippetSource = textBody || (htmlBody ? htmlToSnippetText(htmlBody) : "");
  const snippet = snippetSource.replace(/\s+/g, " ").trim().slice(0, 140);

  await insertMessage(env.DB, {
    id, addressId: address.id, fromAddr, fromName, toAddr: toHeader,
    subject, textBody, htmlBody, snippet,
    attachmentsJson: atts.length ? JSON.stringify(atts) : null,
    sizeBytes: raw.byteLength, ingestSignature: sig, createdAt: now,
  });

  return json({ action: "accept" });
}
