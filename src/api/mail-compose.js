import { json, readJson, readText, HttpError } from "../lib/http.js";
import {
  getAddressById, getThread, resolveThread, insertOutboundMessage, updateOutboundStatus,
  getMessageRow, listAttachments, attachAttachment, claimMailRetry, outboundSince, SEND_COOLDOWN_SECONDS, SEND_DAILY_MAX,
} from "../db/mail.js";
import { isEmail } from "../lib/validate.js";

import { isAiMailSendEnabled } from "../db/mail-push.js";
import { sha256Url } from "../lib/mail-oauth.js";

const RECIPIENTS_MAX = 20;
// Covers the web compose and the MCP connector, which sends through here.
export { SEND_COOLDOWN_SECONDS, SEND_DAILY_MAX };

function sendLimited(recent) {
  return json({ error: recent.count >= SEND_DAILY_MAX
    ? `${SEND_DAILY_MAX} emails in the last 24 hours. Try again later.`
    : "Wait a few seconds before sending another email." }, 429);
}

function toList(value) {
  const arr = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? [value] : [];
  return arr.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
}

function bytesToB64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// The send confirmation and the bookkeeping write are two separate steps on
// purpose: if the bookkeeping UPDATE fails after Resend already accepted the
// message, this leaves the row in 'sending' rather than 'failed' -- marking
// it failed would let a Retry click re-send the same message a second time.
// A perpetually 'sending' row is the safer failure mode; see
// src/db/mail.js's updateOutboundStatus for the same note.
export async function dispatch(env, id) {
  // Dynamic import, not a static one: this resolves fresh at call time
  // against vitest's mock registry (@cloudflare/vitest-pool-workers' server
  // pool doesn't reliably intercept a static top-level import with vi.mock
  // -- see [[vi.mock on a static import doesn't intercept in the Workers
  // test pool]]).
  const { sendEmail, sentMessageId, ResendError } = await import("../lib/resend.js");
  const row = await getMessageRow(env.DB, id);
  if (!row) return { ok: false, error: "message not found" };
  const headers = {};
  if (row.in_reply_to_hdr) { headers["In-Reply-To"] = row.in_reply_to_hdr; headers.References = row.references_hdr || row.in_reply_to_hdr; }

  const attachments = await listAttachments(env.DB, id);
  let resendAttachments;
  if (attachments.length) {
    resendAttachments = [];
    for (const a of attachments) {
      const obj = await env.MAIL_STORE.get(a.r2Key);
      if (!obj) continue;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      resendAttachments.push({ filename: a.filename, content: bytesToB64(bytes) });
    }
  }

  let res;
  try {
    // Includes retries. Never trust the permission at preview time.
    if (id.startsWith("ai-") && !await isAiMailSendEnabled(env.DB)) {
      await updateOutboundStatus(env.DB, id, { status: "failed", error: "AI email sending is off" });
      return { ok: false, error: "AI email sending is off" };
    }
    res = await sendEmail(env, {
      from: row.from_addr, to: JSON.parse(row.to_addrs),
      cc: row.cc_addrs ? JSON.parse(row.cc_addrs) : undefined,
      bcc: row.bcc_addrs ? JSON.parse(row.bcc_addrs) : undefined,
      subject: row.subject || "", text: row.text_body,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(resendAttachments ? { attachments: resendAttachments } : {}),
    });
  } catch (e) {
    const msg = e instanceof ResendError ? e.message : "send failed";
    await updateOutboundStatus(env.DB, id, { status: "failed", error: msg }).catch(() => {});
    return { ok: false, error: msg };
  }
  try {
    await updateOutboundStatus(env.DB, id, { status: "sent", resendId: res.id || null, sentAt: Math.floor(Date.now() / 1000) });
  } catch { /* left in 'sending' deliberately -- see the comment above */ }
  // Do this after recording success. Missing read permissions or a timeout
  // must never make an accepted send eligible for another attempt.
  if (res.id) {
    try {
      const header = await sentMessageId(env, res.id);
      if (header) await env.DB.prepare("UPDATE mail_messages SET message_id_hdr = ? WHERE id = ? AND resend_id = ?")
        .bind(header, id, res.id).run();
    } catch { /* A later signed delivery event can still supply the ID. */ }
  }
  return { ok: true };
}

export async function handleUploadAttachment(request, env) {
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return json({ error: "file is required" }, 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) return json({ error: "file must be 1 byte to 10MB" }, 400);
  const id = crypto.randomUUID();
  const filename = ((file.name || "attachment").replace(/[^\w. ()-]/g, "_").slice(0, 120)) || "attachment";
  const key = `att/${id}/${filename}`;
  await env.MAIL_STORE.put(key, bytes);
  return json({ r2Key: key, filename, mime: file.type || "application/octet-stream", size: bytes.byteLength });
}

export async function handleCompose(request, env) {
  return compose(await readJson(request), env, false);
}

// Only the connector can register an exact, nonce-bearing request in D1.
// Claim once before any mail writes, including under concurrent retries.
export async function handleConfirmedSend(request, env) {
  const raw = await readText(request, 512 * 1024);
  const receipt = await env.DB.prepare(`UPDATE mail_send_approvals SET used = 1
    WHERE request_hash = ? AND used = 0 AND expires_at > unixepoch()
    AND EXISTS (SELECT 1 FROM mail_settings WHERE id = 1 AND ai_send_enabled = 1)
    RETURNING confirmation_id`).bind(await sha256Url(raw)).first();
  if (!receipt) return json({ error: "Invalid or expired confirmation, or AI sending is off." }, 403);
  const body = JSON.parse(raw);
  if (body.scheduledAt != null || body.attachments != null) return json({ error: "Unsupported AI send" }, 400);
  return compose(body, env, true);
}

async function compose(body, env, ai) {
  const from = await getAddressById(env.DB, body.fromAddressId || "");
  if (!from || !from.active) return json({ error: "pick a valid from address" }, 400);
  if (ai && (!env.PERSONAL_MAIL_DOMAIN || body.from !== `${from.localPart}@${env.PERSONAL_MAIL_DOMAIN}`)) {
    return json({ error: "Sender changed. Prepare a new preview." }, 409);
  }
  const to = toList(body.to);
  const cc = toList(body.cc);
  const bcc = toList(body.bcc);
  if (!to.length || to.length + cc.length + bcc.length > RECIPIENTS_MAX) return json({ error: "between 1 and 20 recipients" }, 400);
  for (const r of [...to, ...cc, ...bcc]) if (!isEmail(r)) return json({ error: `invalid recipient: ${r}` }, 400);
  const subject = typeof body.subject === "string" ? body.subject.slice(0, 200) : "";
  const text = typeof body.text === "string" ? body.text : "";
  if (!text.trim()) return json({ error: "message text is required" }, 400);

  const now = Math.floor(Date.now() / 1000);
  const recent = await outboundSince(env.DB, now - 86400);
  if (recent.count >= SEND_DAILY_MAX || (recent.last != null && now - recent.last < SEND_COOLDOWN_SECONDS)) return sendLimited(recent);
  let scheduledAt = null;
  if (body.scheduledAt != null) {
    scheduledAt = Math.floor(Number(body.scheduledAt));
    if (!Number.isFinite(scheduledAt) || scheduledAt <= now) {
      return json({ error: "scheduled time must be in the future" }, 400);
    }
  }

  let threadId;
  let inReplyToHdr = null;
  let referencesHdr = null;
  if (body.inReplyToThreadId) {
    const existing = await getThread(env.DB, body.inReplyToThreadId);
    if (!existing) return json({ error: "original thread not found" }, 404);
    threadId = existing.thread.id;
    const last = existing.messages[existing.messages.length - 1];
    inReplyToHdr = last?.messageIdHdr || null;
    referencesHdr = [last?.referencesHdr, last?.messageIdHdr].filter(Boolean).join(" ") || inReplyToHdr;
  } else {
    ({ threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject, now, direction: "out" }));
  }

  const id = (ai ? "ai-" : "") + crypto.randomUUID();
  const domain = env.PERSONAL_MAIL_DOMAIN || "";
  const messageIdHdr = `<${id}@${domain}>`;
  const inserted = await insertOutboundMessage(env.DB, {
    id, threadId, addressId: from.id, fromAddr: `${from.localPart}@${domain}`,
    toAddrs: JSON.stringify(to), ccAddrs: cc.length ? JSON.stringify(cc) : null,
    bccAddrs: bcc.length ? JSON.stringify(bcc) : null,
    subject, textBody: text, messageIdHdr, inReplyToHdr, referencesHdr, createdAt: now, scheduledAt,
  }, SEND_DAILY_MAX, SEND_COOLDOWN_SECONDS);
  if (!inserted) {
    if (!body.inReplyToThreadId) {
      await env.DB.prepare("DELETE FROM mail_threads WHERE id = ? AND message_count = 0").bind(threadId).run();
    }
    return sendLimited(await outboundSince(env.DB, now - 86400));
  }

  for (const att of body.attachments || []) {
    await attachAttachment(env.DB, {
      id: crypto.randomUUID(), messageId: id, filename: att.filename, mime: att.mime, size: att.size, r2Key: att.r2Key, createdAt: now,
    });
  }

  // A scheduled send stops here -- src/api/tick.js picks it up once its
  // time arrives and calls the same dispatch() below.
  if (scheduledAt) return json({ id, status: "scheduled", scheduledAt });

  const result = await dispatch(env, id);
  if (!result.ok) return json({ error: result.error, id, status: "failed" }, 502);
  return json({ id, status: "sent" });
}

export async function handleRetryMessage(request, env, url) {
  const segments = url.pathname.split("/"); // /api/mail/messages/:id/retry
  const id = segments[segments.length - 2];
  const row = await getMessageRow(env.DB, id);
  if (!row) throw new HttpError(404, "not found");
  if (row.status !== "failed") return json({ error: "only failed sends can be retried" }, 409);
  const now = Math.floor(Date.now() / 1000);
  if (!(await claimMailRetry(env.DB, id, now, SEND_DAILY_MAX, SEND_COOLDOWN_SECONDS))) return sendLimited(await outboundSince(env.DB, now - 86400));
  const result = await dispatch(env, id);
  if (!result.ok) return json({ error: result.error, id, status: "failed" }, 502);
  return json({ id, status: "sent" });
}
