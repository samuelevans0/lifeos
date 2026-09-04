// Data access for mail_addresses/mail_folders/mail_threads/mail_messages/
// mail_attachments/mail_settings. Reads and writes rows only -- ingest
// parsing lives in src/mail/ingest.js, route shaping in src/api/mail.js and
// src/api/mail-compose.js, the same split src/db/tempmail.js documents.

function rowToFolder(r) {
  return { id: r.id, name: r.name, isSystem: !!r.is_system, sortOrder: r.sort_order, unreadCount: r.unread_total ?? 0 };
}

export async function listFolders(db) {
  const { results } = await db.prepare(
    `SELECT f.*, COALESCE((SELECT SUM(unread_count) FROM mail_threads WHERE folder_id = f.id), 0) AS unread_total
     FROM mail_folders f ORDER BY f.sort_order ASC`
  ).all();
  return results.map(rowToFolder);
}

export async function createFolder(db, { id, name, sortOrder, createdAt }) {
  await db.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES (?, ?, 0, ?, ?)")
    .bind(id, name, sortOrder, createdAt).run();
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

// Primary match: walk References (falling back to In-Reply-To) looking for
// an existing message whose message_id_hdr we've seen. No subject-similarity
// fallback -- see the design doc §4.3 and this plan's Global Constraints.
export async function resolveThread(db, { messageIdHdr, inReplyToHdr, referencesHdr, subject, now }) {
  const refs = (referencesHdr || "").match(/<[^>]+>/g) || [];
  const candidates = refs.length ? refs : (inReplyToHdr ? [inReplyToHdr.trim()] : []);
  for (const candidate of candidates) {
    const hit = await db.prepare("SELECT thread_id FROM mail_messages WHERE message_id_hdr = ? LIMIT 1")
      .bind(candidate).first();
    if (hit) return { threadId: hit.thread_id, isNew: false };
  }
  const threadId = crypto.randomUUID();
  const threadKey = messageIdHdr || `generated:${threadId}`;
  const inbox = await db.prepare("SELECT id FROM mail_folders WHERE is_system = 1 AND sort_order = 0").first();
  await db.prepare(
    "INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, ?)"
  ).bind(threadId, subject, inbox.id, threadKey, now, now).run();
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
}

export async function insertOutboundMessage(db, row) {
  await db.prepare(
    `INSERT INTO mail_messages (id, thread_id, address_id, direction, from_addr, to_addrs, cc_addrs,
       subject, text_body, message_id_hdr, in_reply_to_hdr, references_hdr, status, read_at, created_at)
     VALUES (?, ?, ?, 'out', ?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?)`
  ).bind(
    row.id, row.threadId, row.addressId, row.fromAddr, row.toAddrs, row.ccAddrs,
    row.subject, row.textBody, row.messageIdHdr, row.inReplyToHdr, row.referencesHdr, row.createdAt, row.createdAt,
  ).run();
  await syncSearch(db, { id: row.id, subject: row.subject, fromAddr: null, fromName: null, textBody: row.textBody });
  await db.prepare(
    "UPDATE mail_threads SET last_message_at = ?, message_count = message_count + 1, updated_at = ? WHERE id = ?"
  ).bind(row.createdAt, row.createdAt, row.threadId).run();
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

export async function listThreads(db, { folderId, cursor, pageSize = 50 }) {
  const conds = [];
  const binds = [];
  if (folderId) { conds.push("folder_id = ?"); binds.push(folderId); }
  if (cursor) {
    const i = cursor.indexOf(":");
    const ts = parseInt(cursor.slice(0, i), 10);
    const id = cursor.slice(i + 1);
    if (Number.isFinite(ts) && id) {
      conds.push("(last_message_at < ? OR (last_message_at = ? AND id < ?))");
      binds.push(ts, ts, id);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const { results } = await db.prepare(
    `SELECT * FROM mail_threads ${where} ORDER BY last_message_at DESC, id DESC LIMIT ?`
  ).bind(...binds, pageSize + 1).all();
  const page = results.slice(0, pageSize);
  const last = page[page.length - 1];
  const nextCursor = results.length > pageSize ? `${last.last_message_at}:${last.id}` : null;
  return {
    threads: page.map((t) => ({
      id: t.id, subject: t.subject, folderId: t.folder_id, lastMessageAt: t.last_message_at,
      messageCount: t.message_count, unreadCount: t.unread_count,
    })),
    nextCursor,
  };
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
      toAddrs: m.to_addrs, ccAddrs: m.cc_addrs, subject: m.subject, textBody: m.text_body,
      hasHtml: !!m.html_body, hasAttachments: !!m.has_attachments,
      status: m.status, error: m.error, readAt: m.read_at, createdAt: m.created_at, sentAt: m.sent_at,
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

export async function moveThread(db, id, folderId) {
  await db.prepare("UPDATE mail_threads SET folder_id = ?, updated_at = ? WHERE id = ?")
    .bind(folderId, Math.floor(Date.now() / 1000), id).run();
}

export async function deleteThread(db, id) {
  const { results: messages } = await db.prepare("SELECT id, r2_raw_key FROM mail_messages WHERE thread_id = ?").bind(id).all();
  const r2Keys = [];
  for (const m of messages) {
    if (m.r2_raw_key) r2Keys.push(m.r2_raw_key);
    const { results: atts } = await db.prepare("SELECT r2_key FROM mail_attachments WHERE message_id = ?").bind(m.id).all();
    for (const a of atts) r2Keys.push(a.r2_key);
    await db.prepare("DELETE FROM mail_attachments WHERE message_id = ?").bind(m.id).run();
    await db.prepare("DELETE FROM mail_search WHERE message_id = ?").bind(m.id).run();
  }
  await db.prepare("DELETE FROM mail_messages WHERE thread_id = ?").bind(id).run();
  await db.prepare("DELETE FROM mail_threads WHERE id = ?").bind(id).run();
  return r2Keys;
}

export async function getMessageBody(db, id) {
  const row = await db.prepare("SELECT html_body FROM mail_messages WHERE id = ?").bind(id).first();
  return row ? { htmlBody: row.html_body } : null;
}

export async function getMessageRow(db, id) {
  return db.prepare("SELECT * FROM mail_messages WHERE id = ?").bind(id).first();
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
  const threads = [];
  for (const row of page) {
    const t = await db.prepare("SELECT * FROM mail_threads WHERE id = ?").bind(row.thread_id).first();
    if (t) {
      threads.push({
        id: t.id, subject: t.subject, folderId: t.folder_id, lastMessageAt: t.last_message_at,
        messageCount: t.message_count, unreadCount: t.unread_count,
      });
    }
  }
  return { threads, nextCursor };
}
