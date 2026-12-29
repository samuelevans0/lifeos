import PostalMime from "postal-mime";
import { json } from "../lib/http.js";
import { verifyIngestSignature } from "../lib/mail-hmac.js";
import { sanitizeHtml } from "../lib/sanitize.js";
import { findAddressByLocalPart, resolveThread, insertInboundMessage, attachAttachment } from "../db/mail.js";
import { isLocalPart } from "../lib/validate.js";
import { notifyNewMail } from "../api/mail-push.js";

const REJECT = { action: "reject", reason: "550 5.1.1 no such mailbox" };

export const LIMITS = {
  storedBodyBytes: 256 * 1024,
  ingestMaxBytes: 25 * 1024 * 1024,
  attachmentTotalBytes: 10 * 1024 * 1024,
};

const bodyEnc = new TextEncoder();
const bodyDec = new TextDecoder("utf-8", { fatal: false });

function byteLength(s) { return bodyEnc.encode(s).byteLength; }

function sliceBytes(s, maxBytes) {
  const bytes = bodyEnc.encode(s);
  if (bytes.byteLength <= maxBytes) return s;
  return bodyDec.decode(bytes.slice(0, maxBytes)).replace(/�+$/, "");
}

export async function handleMailIngest(request, env, ctx) {
  const ts = request.headers.get("x-mail-timestamp") || "";
  const sig = request.headers.get("x-mail-signature") || "";

  if (!env.MAIL_INGEST_SECRET) return json({ error: "unauthorized" }, 401);
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > LIMITS.ingestMaxBytes) return json({ error: "too large" }, 413);

  // MAIL_INGEST_SECRET_NEXT is only set while the relay's secret is being changed.
  if (!(await verifyIngestSignature(env.MAIL_INGEST_SECRET, ts, raw, sig))
    && !(await verifyIngestSignature(env.MAIL_INGEST_SECRET_NEXT, ts, raw, sig))) {
    return json({ error: "unauthorized" }, 401);
  }

  const toHeader = request.headers.get("x-mail-to") || "";
  const at = toHeader.lastIndexOf("@");
  if (at < 1) return json(REJECT);
  const rcptDomain = toHeader.slice(at + 1).trim().toLowerCase();
  if (rcptDomain !== (env.PERSONAL_MAIL_DOMAIN || "").toLowerCase()) return json(REJECT);
  const rcptLocal = toHeader.slice(0, at).trim().toLowerCase();
  const baseLocal = rcptLocal.split("+")[0];
  if (!isLocalPart(baseLocal)) return json(REJECT);

  const address = (await findAddressByLocalPart(env.DB, rcptLocal)) || (await findAddressByLocalPart(env.DB, baseLocal));
  if (!address) return json(REJECT);

  // A lost response can trigger a second POST for an already stored delivery.
  const delivery = request.headers.get("x-mail-delivery");
  const retryable = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(delivery);
  const id = retryable ? delivery : crypto.randomUUID();
  if (retryable && await env.DB.prepare("SELECT 1 FROM mail_messages WHERE id = ? AND address_id = ?")
    .bind(id, address.id).first()) return json({ action: "accept" });

  let parsed = null;
  try { parsed = await PostalMime.parse(raw); } catch { parsed = null; }

  let subject = parsed?.subject ?? null;
  let textBody = parsed?.text ?? null;
  let htmlBody = parsed?.html ?? null;
  const fromAddr = parsed?.from?.address ?? request.headers.get("x-mail-from") ?? null;
  const fromName = parsed?.from?.name || null;
  const messageIdHdr = parsed?.messageId || null;
  const inReplyToHdr = parsed?.inReplyTo || null;
  const referencesHdr = Array.isArray(parsed?.references) ? parsed.references.join(" ") : (parsed?.references || null);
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

  const now = Math.floor(Date.now() / 1000);
  const rawKey = `raw/${id}.eml`;
  await env.MAIL_STORE.put(rawKey, raw);

  const attRows = [];
  let attBudget = LIMITS.attachmentTotalBytes;
  for (const a of parsed?.attachments || []) {
    let content = a.content;
    if (typeof content === "string") content = bodyEnc.encode(content);
    else if (content instanceof ArrayBuffer) content = new Uint8Array(content);
    if (!content || content.byteLength === 0 || content.byteLength > attBudget) continue;
    attBudget -= content.byteLength;
    const attId = crypto.randomUUID();
    const filename = ((a.filename || "attachment").replace(/[^\w. ()-]/g, "_").slice(0, 120)) || "attachment";
    const key = `att/${attId}/${filename}`;
    await env.MAIL_STORE.put(key, content);
    attRows.push({ id: attId, filename, mime: a.mimeType || "application/octet-stream", size: content.byteLength, key });
  }

  const snippet = (textBody || "").replace(/\s+/g, " ").trim().slice(0, 140);

  const { threadId } = await resolveThread(env.DB, { messageIdHdr, inReplyToHdr, referencesHdr, subject, now, direction: "in" });

  await insertInboundMessage(env.DB, {
    id, threadId, addressId: address.id, fromAddr, fromName, toAddrs: toHeader,
    subject, textBody, htmlBody, snippet, messageIdHdr, inReplyToHdr, referencesHdr,
    hasAttachments: attRows.length > 0, r2RawKey: rawKey, sizeBytes: raw.byteLength, createdAt: now,
  });

  for (const r of attRows) {
    await attachAttachment(env.DB, { id: r.id, messageId: id, filename: r.filename, mime: r.mime, size: r.size, r2Key: r.key, createdAt: now });
  }

  const notify = notifyNewMail(env, { id, threadId, fromAddr, fromName, subject }).catch(() => {});
  if (ctx) ctx.waitUntil(notify); else await notify;

  return json({ action: "accept" });
}
