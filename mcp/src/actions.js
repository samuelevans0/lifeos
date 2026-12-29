import {
  createFolder, deleteFolder, getAddressById, getThread,
  listFolders, markThreadRead, markThreadUnread, moveThread, renameFolder,
} from "../../src/db/mail.js";
import { sha256Url } from "../../src/lib/mail-oauth.js";
import { isEmail } from "../../src/lib/validate.js";
import { isAiMailSendEnabled } from "../../src/db/mail-push.js";

const RECIPIENTS_MAX = 20;
const MESSAGE_MAX = 50_000;
const SUBJECT_MAX = 200;
const PENDING_TTL_SECONDS = 10 * 60;
const DRAFT_INDEX_KEY = "samuelos-mcp:drafts:samuel";

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function draftKey(id) {
  return `samuelos-mcp:draft:${id}`;
}

function pendingKey(id) {
  return `samuelos-mcp:pending:${id}`;
}

function asAddresses(value) {
  const values = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  return [...new Set(values.map((item) => String(item).trim().toLowerCase()).filter(Boolean))];
}

function cleanSubject(value) {
  return typeof value === "string" ? value.trim().slice(0, SUBJECT_MAX) : "";
}

function cleanText(value) {
  return typeof value === "string" ? value.slice(0, MESSAGE_MAX) : "";
}

function replySubject(subject) {
  return /^re:/i.test(subject || "") ? subject : `Re: ${subject || "(no subject)"}`;
}

function forwardSubject(subject) {
  return /^fwd:/i.test(subject || "") ? subject : `Fwd: ${subject || "(no subject)"}`;
}

function assertRecipients(to, cc, bcc) {
  if (!to.length || to.length + cc.length + bcc.length > RECIPIENTS_MAX) throw new Error("Choose between 1 and 20 recipients.");
  for (const address of [...to, ...cc, ...bcc]) if (!isEmail(address)) throw new Error(`Invalid recipient: ${address}`);
}

function addressFor(id, domain) {
  return `${id.localPart}@${domain}`;
}

function messageAddresses(raw) {
  try { return Array.isArray(JSON.parse(raw || "[]")) ? JSON.parse(raw || "[]") : []; } catch { return []; }
}

function draftSummary(draft) {
  return {
    id: draft.id,
    kind: draft.kind,
    fromAddressId: draft.fromAddressId,
    from: draft.from,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc || [],
    subject: draft.subject,
    text: draft.text,
    threadId: draft.threadId || null,
    updatedAt: draft.updatedAt,
  };
}

export async function buildMailDraft(env, input) {
  const kind = input.kind || "compose";
  const domain = env.PERSONAL_MAIL_DOMAIN || "";
  const from = await getAddressById(env.DB, input.fromAddressId || "");
  if (!from || !from.active || !domain) throw new Error("Choose an active SamuelOS from address.");

  let to = asAddresses(input.to);
  let cc = asAddresses(input.cc);
  const bcc = asAddresses(input.bcc);
  let subject = cleanSubject(input.subject);
  let threadId = input.threadId || null;
  let inReplyToThreadId = null;
  let source = null;

  if (kind === "reply" || kind === "forward") {
    if (!threadId) throw new Error("A threadId is required for a reply or forward.");
    source = await getThread(env.DB, threadId);
    if (!source) throw new Error("The original thread no longer exists.");
  }

  if (kind === "reply") {
    const lastInbound = [...source.messages].reverse().find((message) => message.direction === "in");
    if (!lastInbound?.fromAddr) throw new Error("This thread has no inbound message to reply to.");
    if (!to.length) to = [lastInbound.fromAddr.toLowerCase()];
    if (input.replyAll) {
      const own = addressFor(from, domain).toLowerCase();
      cc = [...new Set([...cc, ...messageAddresses(lastInbound.toAddrs), ...messageAddresses(lastInbound.ccAddrs)]
        .map((address) => String(address).toLowerCase()).filter((address) => address && address !== own && !to.includes(address) && !bcc.includes(address)))];
    }
    subject = subject || replySubject(source.thread.subject);
    inReplyToThreadId = threadId;
  } else if (kind === "forward") {
    subject = subject || forwardSubject(source.thread.subject);
    threadId = null;
  } else if (kind !== "compose") {
    throw new Error("kind must be compose, reply, or forward.");
  }

  assertRecipients(to, cc, bcc);
  const text = cleanText(input.text);
  if (!text.trim()) throw new Error("Message text is required.");

  return {
    id: input.id || crypto.randomUUID(), kind, fromAddressId: from.id,
    from: addressFor(from, domain), to, cc, bcc, subject, text,
    threadId, inReplyToThreadId, updatedAt: nowSeconds(),
  };
}

export async function listMailFolders(db) {
  return { folders: await listFolders(db) };
}

export async function createMailFolder(db, name) {
  const clean = String(name || "").trim().slice(0, 60);
  if (!clean) throw new Error("A label name is required.");
  const id = crypto.randomUUID();
  await createFolder(db, { id, name: clean, sortOrder: 100, createdAt: nowSeconds() });
  return { id, name: clean };
}

export async function renameMailFolder(db, id, name) {
  const clean = String(name || "").trim().slice(0, 60);
  if (!clean) throw new Error("A label name is required.");
  await renameFolder(db, id, clean);
  return { id, name: clean };
}

export async function deleteMailFolder(db, id) {
  await deleteFolder(db, id);
  return { id, deleted: true };
}

export async function updateMailThread(db, { threadId, folderId, unread }) {
  if (folderId) await moveThread(db, threadId, folderId);
  if (unread === true) await markThreadUnread(db, threadId);
  if (unread === false) await markThreadRead(db, threadId, nowSeconds());
  return { threadId, folderId: folderId || null, unread: unread ?? null, ok: true };
}

export async function moveMailThreadToTrash(db, threadId) {
  await moveThread(db, threadId, "trash");
  return { threadId, trashed: true, recoverable: true };
}

export async function saveMailDraft(env, input) {
  const draft = await buildMailDraft(env, input);
  const current = await env.OAUTH_KV.get(DRAFT_INDEX_KEY, "json") || [];
  const ids = [draft.id, ...current.filter((id) => id !== draft.id)].slice(0, 100);
  await Promise.all([
    env.OAUTH_KV.put(draftKey(draft.id), JSON.stringify(draft)),
    env.OAUTH_KV.put(DRAFT_INDEX_KEY, JSON.stringify(ids)),
  ]);
  return draftSummary(draft);
}

export async function listMailDrafts(env) {
  const ids = await env.OAUTH_KV.get(DRAFT_INDEX_KEY, "json") || [];
  const drafts = (await Promise.all(ids.map((id) => env.OAUTH_KV.get(draftKey(id), "json")))).filter(Boolean);
  return { drafts: drafts.map(draftSummary) };
}

export async function deleteMailDraft(env, id) {
  const ids = await env.OAUTH_KV.get(DRAFT_INDEX_KEY, "json") || [];
  await Promise.all([
    env.OAUTH_KV.delete(draftKey(id)),
    env.OAUTH_KV.put(DRAFT_INDEX_KEY, JSON.stringify(ids.filter((draftId) => draftId !== id))),
  ]);
  return { id, deleted: true };
}

export async function prepareMailSend(env, input) {
  if (!await isAiMailSendEnabled(env.DB)) throw new Error("AI email sending is off in SamuelOS Settings. This connector can save drafts, but cannot prepare or send mail until 'Allow AI to send email' is enabled.");
  if (!env.PERSONAL_MAIL_DOMAIN || !env.SAMUELOS_ORIGIN) throw new Error("SamuelOS Mail is not configured.");
  const draft = input.draftId
    ? await env.OAUTH_KV.get(draftKey(input.draftId), "json")
    : await buildMailDraft(env, input);
  if (!draft) throw new Error("The requested draft no longer exists.");
  const confirmationId = crypto.randomUUID();
  const expiresAt = nowSeconds() + PENDING_TTL_SECONDS;
  await env.OAUTH_KV.put(pendingKey(confirmationId), JSON.stringify({ type: "send", draft, expiresAt }), { expirationTtl: PENDING_TTL_SECONDS });
  return { confirmationId, expiresAt, preview: draftSummary(draft), warning: "No email has been sent. Show this exact preview to the user, then call mail_confirm_send only after explicit approval." };
}

export async function confirmMailSend(env, confirmationId, approved) {
  if (approved !== true) throw new Error("Sending was not approved.");
  if (!await isAiMailSendEnabled(env.DB)) throw new Error("AI email sending is off in SamuelOS Settings. The email was not sent.");
  const key = pendingKey(confirmationId);
  const pending = await env.OAUTH_KV.get(key, "json");
  if (!pending || pending.type !== "send" || pending.expiresAt < nowSeconds()) throw new Error("This send confirmation expired. Prepare the email again.");
  // KV can return the same preview twice. Keep a unique receipt until
  // expiry in the shared database, without storing a second copy of mail.
  const { draft } = pending;
  const body = JSON.stringify({
    nonce: crypto.randomUUID(), from: draft.from, fromAddressId: draft.fromAddressId,
    to: draft.to, cc: draft.cc, bcc: draft.bcc || [], subject: draft.subject,
    text: draft.text, inReplyToThreadId: draft.inReplyToThreadId,
  });
  const endpoint = new URL("/api/mail/confirmed-send", env.SAMUELOS_ORIGIN);
  if (endpoint.protocol !== "https:") throw new Error("SamuelOS Mail requires HTTPS.");
  const hash = await sha256Url(body);
  const [, receipt] = await env.DB.batch([
    env.DB.prepare("DELETE FROM mail_send_approvals WHERE expires_at <= unixepoch()"),
    env.DB.prepare(`INSERT OR IGNORE INTO mail_send_approvals (confirmation_id, request_hash, expires_at)
      SELECT ?, ?, ? WHERE ? > unixepoch() AND EXISTS
      (SELECT 1 FROM mail_settings WHERE id = 1 AND ai_send_enabled = 1)`)
      .bind(confirmationId, hash, pending.expiresAt, pending.expiresAt),
  ]);
  if (!receipt.meta.changes) throw new Error("Confirmation expired, already used or AI sending is off.");
  await env.OAUTH_KV.delete(key);
  let response, result;
  try {
    response = await fetch(endpoint.href, {
      method: "POST", redirect: "manual", headers: { "content-type": "application/json" }, body,
    });
    result = await response.json();
    if (response.ok && (result?.status !== "sent" || !result.id)) throw new Error("Missing receipt");
  } catch {
    throw new Error("Delivery could not be confirmed. Check SamuelOS Sent before preparing another email.");
  }
  if (!response.ok) throw new Error(result.error || "The mail service did not accept the message.");
  return { ...result, sent: result.status === "sent", threadId: draft.threadId || null };
}
