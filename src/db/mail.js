// Data access for mail_addresses/mail_folders/mail_threads/mail_messages/
// mail_attachments/mail_settings. Reads and writes rows only -- ingest
// parsing lives in src/mail/ingest.js, route shaping in src/api/mail.js and
// src/api/mail-compose.js, the same split src/db/tempmail.js documents.

// Older conversations that started in Sent can already contain inbound replies.
const inboxCondition = `(t.folder_id = 'inbox' OR (t.folder_id = 'sent' AND EXISTS (
  SELECT 1 FROM mail_messages r WHERE r.thread_id = t.id AND r.direction = 'in'
)))`;

function rowToFolder(r) {
  return { id: r.id, name: r.name, parentId: r.parent_id ?? null, isSystem: !!r.is_system, sortOrder: r.sort_order, unreadCount: r.unread_total ?? 0 };
}

export async function listFolders(db) {
  const { results } = await db.prepare(
    `SELECT f.*, COALESCE((SELECT SUM(unread_count) FROM mail_threads t WHERE CASE WHEN f.id = 'inbox' THEN ${inboxCondition} ELSE t.folder_id = f.id END), 0) AS unread_total
     FROM mail_folders f ORDER BY f.sort_order ASC`
  ).all();
  return results.map(rowToFolder);
}

// The app icon is deliberately Inbox-only: an archived or trashed unread
// message is not asking for attention. This is the same sum listFolders()
// exposes to the Mail sidebar, kept as a small direct query for push paths.
export async function unreadInboxCount(db) {
  const row = await db.prepare(
    `SELECT COALESCE(SUM(unread_count), 0) AS unread_total FROM mail_threads t WHERE ${inboxCondition}`
  ).first();
  return Number(row?.unread_total) || 0;
}

export async function createFolder(db, { id, name, sortOrder, createdAt, parentId = null }) {
  const result = await db.prepare(`INSERT INTO mail_folders (id, name, is_system, sort_order, created_at, parent_id)
    SELECT ?, ?, 0, ?, ?, ? WHERE ? IS NULL OR EXISTS (SELECT 1 FROM mail_folders WHERE id = ?)`)
    .bind(id, name, sortOrder, createdAt, parentId, parentId, parentId).run();
  return result.meta.changes > 0;
}

export async function renameFolder(db, id, name) {
  const row = await db.prepare("SELECT is_system FROM mail_folders WHERE id = ?").bind(id).first();
  if (!row) throw new Error("folder not found");
  if (row.is_system) throw new Error("system folders can't be renamed");
  await db.prepare("UPDATE mail_folders SET name = ? WHERE id = ?").bind(name, id).run();
}

export async function deleteFolder(db, id) {
  const row = await db.prepare("SELECT is_system FROM mail_folders WHERE id = ?").bind(id).first();
  if (!row) throw new Error("folder not found");
  if (row.is_system) throw new Error("system folders can't be deleted");
  const inbox = await db.prepare("SELECT id FROM mail_folders WHERE is_system = 1 AND sort_order = 0").first();
  await db.prepare("UPDATE mail_threads SET folder_id = ? WHERE folder_id = ?").bind(inbox.id, id).run();
  await db.prepare("DELETE FROM mail_folders WHERE id = ?").bind(id).run();
}

export async function listAddresses(db) {
  const { results } = await db.prepare("SELECT * FROM mail_addresses WHERE active = 1 ORDER BY created_at ASC").all();
  return results.map((r) => ({ id: r.id, localPart: r.local_part, label: r.label }));
}

export async function findAddressByLocalPart(db, localPart) {
  const row = await db.prepare("SELECT * FROM mail_addresses WHERE local_part = ? AND active = 1").bind(localPart).first();
  return row ? { id: row.id, localPart: row.local_part, label: row.label, active: !!row.active } : null;
}

export async function getAddressById(db, id) {
  const row = await db.prepare("SELECT * FROM mail_addresses WHERE id = ?").bind(id).first();
  return row ? { id: row.id, localPart: row.local_part, label: row.label, active: !!row.active } : null;
}

// Prefer the direct parent, then the nearest known ancestor. Never merge by subject.
export async function resolveThread(db, { messageIdHdr, inReplyToHdr, referencesHdr, subject, now, direction = "in" }) {
  const refs = (referencesHdr || "").match(/<[^>]+>/g) || [];
  const candidates = new Set([inReplyToHdr?.trim(), ...refs.reverse()].filter(Boolean));
  for (const candidate of candidates) {
    const hit = await db.prepare("SELECT thread_id FROM mail_messages WHERE message_id_hdr = ? LIMIT 1")
      .bind(candidate).first();
    // A reply reuses whatever folder the thread is already in -- it must
    // NOT jump back to Inbox/Sent just because the direction of THIS
    // message differs from the thread's first one.
    if (hit) return { threadId: hit.thread_id, isNew: false };
  }
  const threadId = crypto.randomUUID();
  const threadKey = messageIdHdr || `generated:${threadId}`;
  // A brand-new thread's starting folder follows who sent the first
  // message: inbound mail starts in Inbox, a fresh Compose (not a reply)
  // starts in Sent -- see [[Mail: every message landing in Inbox]].
  const folderId = direction === "out" ? "sent" : "inbox";
  await db.prepare(
    "INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?)"
  ).bind(threadId, subject, folderId, threadKey, now, now).run();
  return { threadId, isNew: true };
}

async function syncSearch(db, { id, subject, fromAddr, fromName, textBody }) {
  await db.prepare(
    "INSERT INTO mail_search (message_id, subject, from_addr, from_name, text_body) VALUES (?, ?, ?, ?, ?)"
  ).bind(id, subject, fromAddr ?? null, fromName ?? null, textBody).run();
}

export async function insertInboundMessage(db, row) {
  await db.prepare(
    `INSERT INTO mail_messages (id, thread_id, address_id, direction, from_addr, from_name, to_addrs,
       subject, text_body, html_body, snippet, message_id_hdr, in_reply_to_hdr, references_hdr,
       has_attachments, r2_raw_key, size_bytes, created_at)
     VALUES (?, ?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    row.id, row.threadId, row.addressId, row.fromAddr, row.fromName, row.toAddrs,
    row.subject, row.textBody, row.htmlBody, row.snippet, row.messageIdHdr, row.inReplyToHdr, row.referencesHdr,
    row.hasAttachments ? 1 : 0, row.r2RawKey, row.sizeBytes, row.createdAt,
  ).run();
  await syncSearch(db, { id: row.id, subject: row.subject, fromAddr: row.fromAddr, fromName: row.fromName, textBody: row.textBody });
  await db.prepare(
    "UPDATE mail_threads SET last_message_at = ?, message_count = message_count + 1, unread_count = unread_count + 1, updated_at = ? WHERE id = ?"
  ).bind(row.createdAt, row.createdAt, row.threadId).run();
  return true;
}

// status is NULL for a scheduled send that hasn't fired yet -- SQLite's
// CHECK constraint treats a NULL comparison as satisfied (not a failing
// IN (...) match), so this needs no schema change. The tick's dispatch
// pass (src/api/tick.js) finds these via `scheduled_at IS NOT NULL AND
// status IS NULL`, and turns status into 'sent'/'failed' like any other
// dispatch -- see [[Mail: scheduled send]].
// The cap and cooldown are checked in the same statement as the write.
export const SEND_COOLDOWN_SECONDS = 5;
export const SEND_DAILY_MAX = 200;
const outboundTimes = `SELECT COALESCE(sent_at, created_at) AS at FROM mail_messages
  WHERE direction = 'out' AND (status IS NULL OR status != 'failed')
    AND (scheduled_at IS NULL OR status IS NOT NULL)
    AND (created_at > ? OR sent_at > ?)
  UNION ALL SELECT sent_at FROM mail_deleted_send_times WHERE sent_at > ?`;
const outboundBudget = `(SELECT COUNT(*) < ? AND COALESCE(MAX(at) <= ?, 1) FROM (${outboundTimes}))`;
const budgetArgs = (now, limit, cooldown) => [limit, now - cooldown, ...Array(3).fill(now - 86400)];

export async function outboundSince(db, since) {
  return db.prepare(`SELECT COUNT(*) AS count, MAX(at) AS last FROM (${outboundTimes})`)
    .bind(since, since, since).first();
}

export async function claimScheduledMail(db, id, now) {
  const row = await db.prepare(`UPDATE mail_messages SET status = 'sending', sent_at = ?
    WHERE id = ? AND direction = 'out' AND status IS NULL AND scheduled_at <= ?
    AND ${outboundBudget} RETURNING id`)
    .bind(now, id, now, ...budgetArgs(now, SEND_DAILY_MAX, SEND_COOLDOWN_SECONDS)).first();
  return Boolean(row);
}

export async function claimMailRetry(db, id, now, limit, cooldown) {
  const row = await db.prepare(`UPDATE mail_messages SET status = 'sending', error = NULL, sent_at = ?
    WHERE id = ? AND direction = 'out' AND status = 'failed' AND ${outboundBudget} RETURNING id`)
    .bind(now, id, ...budgetArgs(now, limit, cooldown)).first();
  return Boolean(row);
}

export async function insertOutboundMessage(db, row, limit = SEND_DAILY_MAX, cooldown = SEND_COOLDOWN_SECONDS) {
  const inserted = await db.prepare(
    `INSERT INTO mail_messages (id, thread_id, address_id, direction, from_addr, to_addrs, cc_addrs, bcc_addrs,
       subject, text_body, message_id_hdr, in_reply_to_hdr, references_hdr, status, scheduled_at, read_at, created_at)
     SELECT ?, ?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${outboundBudget} RETURNING id`
  ).bind(
    row.id, row.threadId, row.addressId, row.fromAddr, row.toAddrs, row.ccAddrs, row.bccAddrs ?? null,
    row.subject, row.textBody, row.messageIdHdr, row.inReplyToHdr, row.referencesHdr,
    row.scheduledAt ? null : "sending", row.scheduledAt ?? null, row.createdAt, row.createdAt,
    ...budgetArgs(row.createdAt, limit, cooldown),
  ).first();
  if (!inserted) return false;
  await syncSearch(db, { id: row.id, subject: row.subject, fromAddr: null, fromName: null, textBody: row.textBody });
  await db.prepare(
    "UPDATE mail_threads SET last_message_at = ?, message_count = message_count + 1, updated_at = ? WHERE id = ?"
  ).bind(row.createdAt, row.createdAt, row.threadId).run();
  return true;
}

// If this bookkeeping write itself fails, the caller (src/api/mail-compose.js)
// deliberately leaves the row in 'sending' rather than 'failed' -- see that
// file's dispatch() for why (a stuck 'sending' row is the safer failure).
export async function updateOutboundStatus(db, id, { status, resendId, error, sentAt }) {
  await db.prepare(
    "UPDATE mail_messages SET status = ?, resend_id = COALESCE(?, resend_id), error = ?, sent_at = COALESCE(?, sent_at) WHERE id = ?"
  ).bind(status, resendId ?? null, error ?? null, sentAt ?? null, id).run();
}

export async function attachAttachment(db, { id, messageId, filename, mime, size, r2Key, createdAt }) {
  await db.prepare(
    "INSERT INTO mail_attachments (id, message_id, filename, mime, size, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, messageId, filename, mime, size, r2Key, createdAt).run();
  await db.prepare("UPDATE mail_messages SET has_attachments = 1 WHERE id = ?").bind(messageId).run();
}

export async function listAttachments(db, messageId) {
  const { results } = await db.prepare(
    "SELECT id, filename, mime, size, r2_key AS r2Key FROM mail_attachments WHERE message_id = ?"
  ).bind(messageId).all();
  return results || [];
}

// The list view shows who the OTHER party is, same as Gmail: the sender's
// name/address for a thread you received, or who you sent it to for a
// thread that's still all-outbound (e.g. sitting in Sent with no reply
// yet). Derived from the thread's most recent message, joined in below.
function threadSender(row) {
  if (row.last_direction === "in") return row.last_from_name || row.last_from_addr || "Unknown sender";
  if (row.last_to_addrs) {
    try {
      const to = JSON.parse(row.last_to_addrs);
      if (Array.isArray(to) && to.length) return to.join(", ");
    } catch { /* fall through */ }
  }
  return "You";
}

const THREAD_LIST_SELECT = `
  SELECT t.*, m.direction AS last_direction, m.from_addr AS last_from_addr,
         m.from_name AS last_from_name, m.to_addrs AS last_to_addrs,
         m.snippet AS last_snippet
  FROM mail_threads t
  LEFT JOIN mail_messages m ON m.id = (
    SELECT id FROM mail_messages WHERE thread_id = t.id ORDER BY created_at DESC LIMIT 1
  )`;

function mapThreadRow(t) {
  return {
    id: t.id, subject: t.subject, folderId: t.folder_id, lastMessageAt: t.last_message_at,
    messageCount: t.message_count, unreadCount: t.unread_count, sender: threadSender(t),
    snippet: t.last_snippet || "",
  };
}

export async function listThreads(db, { folderId, cursor, pageSize = 50 }) {
  const conds = [];
  const binds = [];
  if (folderId === "sent") {
    // Preserve the existing outbox (including scheduled and failed messages).
    conds.push(`(t.folder_id = 'sent' OR (t.folder_id != 'trash' AND EXISTS (
      SELECT 1 FROM mail_messages s WHERE s.thread_id = t.id AND s.direction = 'out'
    )))`);
  } else if (folderId === "inbox") {
    conds.push(inboxCondition);
  } else if (folderId) { conds.push("t.folder_id = ?"); binds.push(folderId); }
  if (cursor) {
    const i = cursor.indexOf(":");
    const ts = parseInt(cursor.slice(0, i), 10);
    const id = cursor.slice(i + 1);
    if (Number.isFinite(ts) && id) {
      conds.push("(t.last_message_at < ? OR (t.last_message_at = ? AND t.id < ?))");
      binds.push(ts, ts, id);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const { results } = await db.prepare(
    `${THREAD_LIST_SELECT} ${where} ORDER BY t.last_message_at DESC, t.id DESC LIMIT ?`
  ).bind(...binds, pageSize + 1).all();
  const page = results.slice(0, pageSize);
  const last = page[page.length - 1];
  const nextCursor = results.length > pageSize ? `${last.last_message_at}:${last.id}` : null;
  return { threads: page.map(mapThreadRow), nextCursor };
}

export async function getThread(db, id) {
  const thread = await db.prepare("SELECT * FROM mail_threads WHERE id = ?").bind(id).first();
  if (!thread) return null;
  const { results } = await db.prepare(
    "SELECT * FROM mail_messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC"
  ).bind(id).all();
  const messages = [];
  for (const m of results) {
    const attachments = await listAttachments(db, m.id);
    messages.push({
      id: m.id, direction: m.direction, fromAddr: m.from_addr, fromName: m.from_name,
      toAddrs: m.to_addrs, ccAddrs: m.cc_addrs, bccAddrs: m.bcc_addrs, subject: m.subject, textBody: m.text_body,
      hasHtml: !!m.html_body, hasBlockedImages: !!m.html_body?.includes("data-mail-src"),
      hasAttachments: !!m.has_attachments,
      status: m.status, error: m.error, readAt: m.read_at, createdAt: m.created_at, sentAt: m.sent_at,
      scheduledAt: m.scheduled_at,
      messageIdHdr: m.message_id_hdr, referencesHdr: m.references_hdr,
      attachments,
    });
  }
  return {
    thread: {
      id: thread.id, subject: thread.subject, folderId: thread.folder_id,
      lastMessageAt: thread.last_message_at, messageCount: thread.message_count, unreadCount: thread.unread_count,
    },
    messages,
  };
}

export async function markThreadRead(db, id, now) {
  await db.prepare(
    "UPDATE mail_messages SET read_at = ? WHERE thread_id = ? AND direction = 'in' AND read_at IS NULL"
  ).bind(now, id).run();
  await db.prepare("UPDATE mail_threads SET unread_count = 0 WHERE id = ?").bind(id).run();
}

// Marks the whole thread unread again (a hover/list action, not tied to
// opening it) -- matches Gmail's "mark as unread", which un-reads every
// received message in the conversation rather than just the latest one.
export async function markThreadUnread(db, id) {
  await db.prepare(
    "UPDATE mail_messages SET read_at = NULL WHERE thread_id = ? AND direction = 'in'"
  ).bind(id).run();
  const row = await db.prepare(
    "SELECT COUNT(*) AS n FROM mail_messages WHERE thread_id = ? AND direction = 'in'"
  ).bind(id).first();
  await db.prepare("UPDATE mail_threads SET unread_count = ? WHERE id = ?").bind(row.n, id).run();
}

export async function moveThread(db, id, folderId) {
  await db.prepare("UPDATE mail_threads SET folder_id = ?, updated_at = ? WHERE id = ?")
    .bind(folderId, Math.floor(Date.now() / 1000), id).run();
}

// Cheap enough to call before every delete decision: just the one column
// that decides soft-delete (move to trash) vs hard-delete (already there),
// not the full getThread() with its messages/attachments join.
export async function getThreadFolder(db, id) {
  const row = await db.prepare("SELECT folder_id FROM mail_threads WHERE id = ?").bind(id).first();
  return row ? row.folder_id : null;
}

export async function deleteThread(db, id) {
  // One batch regardless of message count; mail_search.message_id is
  // UNINDEXED, so a per-message DELETE would scan the whole FTS table each time.
  const inThread = "SELECT id FROM mail_messages WHERE thread_id = ?";
  const [raw, atts] = await db.batch([
    db.prepare("SELECT r2_raw_key FROM mail_messages WHERE thread_id = ? AND r2_raw_key IS NOT NULL AND r2_raw_key != ''").bind(id),
    db.prepare(`SELECT r2_key FROM mail_attachments WHERE message_id IN (${inThread})`).bind(id),
    db.prepare(`DELETE FROM mail_attachments WHERE message_id IN (${inThread})`).bind(id),
    db.prepare(`DELETE FROM mail_search WHERE message_id IN (${inThread})`).bind(id),
    db.prepare("DELETE FROM mail_deleted_send_times WHERE sent_at <= ?").bind(Math.floor(Date.now() / 1000) - 86400),
    db.prepare(`INSERT OR IGNORE INTO mail_deleted_send_times (message_id, sent_at)
      SELECT id, COALESCE(sent_at, created_at) FROM mail_messages WHERE thread_id = ? AND direction = 'out'
      AND (status IS NULL OR status != 'failed') AND (scheduled_at IS NULL OR status IS NOT NULL)
      AND COALESCE(sent_at, created_at) > ?`)
      .bind(id, Math.floor(Date.now() / 1000) - 86400),
    db.prepare("DELETE FROM mail_messages WHERE thread_id = ?").bind(id),
    db.prepare("DELETE FROM mail_threads WHERE id = ?").bind(id),
  ]);
  return [...raw.results.map((m) => m.r2_raw_key), ...atts.results.map((a) => a.r2_key)];
}

// Permanently removes anything that has sat in Trash for maxAgeSec (default
// 30 days), same failure-isolation shape as Tempmail's sweep: called once a
// minute from the tick, one bad row must not stop the rest. `r2` is optional
// so this stays testable/callable without a live bucket -- deleteThread()
// has already done the D1 side by the time an R2 delete could fail.
export async function sweepMailTrash(db, nowSec, r2, maxAgeSec = 30 * 24 * 60 * 60) {
  const cutoff = nowSec - maxAgeSec;
  const { results } = await db.prepare(
    "SELECT id FROM mail_threads WHERE folder_id = 'trash' AND updated_at < ?"
  ).bind(cutoff).all();
  for (const row of results || []) {
    const r2Keys = await deleteThread(db, row.id);
    if (r2 && r2Keys.length) {
      await Promise.all(r2Keys.map((key) => r2.delete(key).catch(() => {})));
    }
  }
  return (results || []).length;
}

export async function getMessageBody(db, id) {
  const row = await db.prepare("SELECT html_body FROM mail_messages WHERE id = ?").bind(id).first();
  return row ? { htmlBody: row.html_body } : null;
}

export async function getMessageRow(db, id) {
  return db.prepare("SELECT * FROM mail_messages WHERE id = ?").bind(id).first();
}

// A scheduled send that hasn't fired yet: scheduled_at set, status still
// NULL (see insertOutboundMessage's comment). Picked up once a minute by
// src/api/tick.js.
export async function listDueScheduledMessages(db, nowSec) {
  const { results } = await db.prepare(
    "SELECT id FROM mail_messages WHERE scheduled_at IS NOT NULL AND scheduled_at <= ? AND status IS NULL ORDER BY scheduled_at, id"
  ).bind(nowSec).all();
  return (results || []).map((r) => r.id);
}

// A user-typed query wrapped as a quoted prefix phrase -- turns FTS5 query
// syntax (AND/OR/NOT/column filters/etc.) into inert literal text, so a
// query containing e.g. `OR 1=1 --` searches for that text instead of being
// interpreted as FTS5 syntax. Internal quotes are escaped by doubling, FTS5's
// own within-string escape.
function buildFtsQuery(q) {
  const escaped = q.trim().replace(/"/g, '""');
  return `"${escaped}"*`;
}

export async function searchMail(db, { q, cursor, pageSize = 50 }) {
  const ftsQuery = buildFtsQuery(q);
  const offset = cursor ? (parseInt(cursor, 10) || 0) : 0;
  const { results } = await db.prepare(
    `SELECT DISTINCT m.thread_id AS thread_id, t.last_message_at AS last_message_at
     FROM mail_search s
     JOIN mail_messages m ON m.id = s.message_id
     JOIN mail_threads t ON t.id = m.thread_id
     WHERE mail_search MATCH ?
     ORDER BY t.last_message_at DESC
     LIMIT ? OFFSET ?`
  ).bind(ftsQuery, pageSize + 1, offset).all();
  const page = results.slice(0, pageSize);
  const nextCursor = results.length > pageSize ? String(offset + pageSize) : null;
  if (!page.length) return { threads: [], nextCursor };
  const ids = page.map((row) => row.thread_id);
  const { results: rows } = await db.prepare(
    `${THREAD_LIST_SELECT} WHERE t.id IN (${ids.map(() => "?").join(",")})`
  ).bind(...ids).all();
  const byId = new Map(rows.map((t) => [t.id, t]));
  const threads = ids.filter((tid) => byId.has(tid)).map((tid) => mapThreadRow(byId.get(tid)));
  return { threads, nextCursor };
}
