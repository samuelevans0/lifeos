// Data access for tm_addresses/tm_messages/tm_settings. Reads and writes
// rows only -- ingest parsing lives in src/tempmail/ingest.js, route shaping
// in src/api/tempmail.js, the same split src/db/calendar.js keeps against
// src/api/calendar.js.

const PAGE_SIZE_DEFAULT = 50;

function rowToAddress(row) {
  return {
    id: row.id, localPart: row.local_part, label: row.label,
    autoCreated: !!row.auto_created, createdAt: row.created_at,
    messageCount: row.message_count ?? 0, unreadCount: row.unread_count ?? 0,
  };
}

export async function listAddresses(db) {
  const { results } = await db.prepare(
    `SELECT a.*,
       (SELECT COUNT(*) FROM tm_messages WHERE address_id = a.id) AS message_count,
       (SELECT COUNT(*) FROM tm_messages WHERE address_id = a.id AND read_at IS NULL) AS unread_count
     FROM tm_addresses a ORDER BY a.created_at DESC`
  ).all();
  return results.map(rowToAddress);
}

export async function createAddress(db, { id, localPart, label, createdAt }) {
  await db.prepare(
    "INSERT INTO tm_addresses (id, local_part, label, auto_created, created_at) VALUES (?, ?, ?, 0, ?)"
  ).bind(id, localPart, label, createdAt).run();
}

export async function relabelAddress(db, id, label) {
  await db.prepare("UPDATE tm_addresses SET label = ? WHERE id = ?").bind(label, id).run();
}

export async function deleteAddress(db, id) {
  await db.prepare("DELETE FROM tm_messages WHERE address_id = ?").bind(id).run();
  await db.prepare("DELETE FROM tm_addresses WHERE id = ?").bind(id).run();
}

export async function findAddressByLocalPart(db, localPart) {
  const row = await db.prepare("SELECT * FROM tm_addresses WHERE local_part = ?").bind(localPart).first();
  return row ? rowToAddress(row) : null;
}

// The count check and the write are ONE statement, so there is no window
// for a second delivery to a brand-new local part to land in between --
// see the design doc §4.1 and Tempmail's original src/ingest.js, ported
// verbatim. Exported so a test can drive it directly, proving the actual
// production SQL is self-guarding rather than a hand-copied stand-in.
export const GUARDED_INSERT_SQL =
  "INSERT INTO tm_addresses (id, local_part, label, auto_created, created_at) " +
  "SELECT ?, ?, NULL, 1, ? WHERE (SELECT COUNT(*) FROM tm_addresses) < ? " +
  "ON CONFLICT(local_part) DO NOTHING";

export async function resolveOrCreateAddress(db, { localPart, now, maxAddresses }) {
  const existing = await findAddressByLocalPart(db, localPart);
  if (existing) return existing;

  await db.prepare(GUARDED_INSERT_SQL)
    .bind(crypto.randomUUID(), localPart, now, maxAddresses).run();

  // Re-select rather than trusting the insert: if the WHERE guard blocked it
  // (cap reached) or ON CONFLICT no-opped (another delivery won the race),
  // this simply finds nothing either way.
  return findAddressByLocalPart(db, localPart);
}

function rowToMessageSummary(row) {
  return {
    id: row.id, addressId: row.address_id, fromAddr: row.from_addr, fromName: row.from_name,
    subject: row.subject, snippet: row.snippet,
    hasAttachments: !!row.attachments_json, read: row.read_at != null, createdAt: row.created_at,
  };
}

export async function listInbox(db, { addressId, cursor, pageSize = PAGE_SIZE_DEFAULT }) {
  const conds = [];
  const binds = [];
  if (addressId) { conds.push("address_id = ?"); binds.push(addressId); }
  if (cursor) {
    const i = cursor.indexOf(":");
    const ts = parseInt(cursor.slice(0, i), 10);
    const id = cursor.slice(i + 1);
    if (Number.isFinite(ts) && id) {
      conds.push("(created_at < ? OR (created_at = ? AND id < ?))");
      binds.push(ts, ts, id);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const { results } = await db.prepare(
    `SELECT * FROM tm_messages ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
  ).bind(...binds, pageSize + 1).all();
  const page = results.slice(0, pageSize);
  const last = page[page.length - 1];
  const nextCursor = results.length > pageSize ? `${last.created_at}:${last.id}` : null;
  return { messages: page.map(rowToMessageSummary), nextCursor };
}

export async function getMessage(db, id) {
  const row = await db.prepare("SELECT * FROM tm_messages WHERE id = ?").bind(id).first();
  if (!row) return null;
  let attachments = [];
  try { attachments = row.attachments_json ? JSON.parse(row.attachments_json) : []; } catch { attachments = []; }
  return {
    ...rowToMessageSummary(row), toAddr: row.to_addr,
    textBody: row.text_body, htmlBody: row.html_body,
    readAt: row.read_at, attachments,
  };
}

export async function markRead(db, id, at) {
  await db.prepare("UPDATE tm_messages SET read_at = ? WHERE id = ? AND read_at IS NULL").bind(at, id).run();
}

export async function markUnread(db, id) {
  await db.prepare("UPDATE tm_messages SET read_at = NULL WHERE id = ?").bind(id).run();
}

export async function deleteMessage(db, id) {
  await db.prepare("DELETE FROM tm_messages WHERE id = ?").bind(id).run();
}

export async function insertMessage(db, row) {
  await db.prepare(
    `INSERT INTO tm_messages (id, address_id, from_addr, from_name, to_addr, subject,
       text_body, html_body, snippet, attachments_json, size_bytes, ingest_signature, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(ingest_signature) DO NOTHING`
  ).bind(
    row.id, row.addressId, row.fromAddr, row.fromName, row.toAddr, row.subject,
    row.textBody, row.htmlBody, row.snippet, row.attachmentsJson, row.sizeBytes,
    row.ingestSignature, row.createdAt,
  ).run();
}

export async function getTmSettings(db) {
  const row = await db.prepare("SELECT retention_days, last_sweep_at FROM tm_settings WHERE id = 1").first();
  return { retentionDays: row?.retention_days ?? 30, lastSweepAt: row?.last_sweep_at ?? null };
}

export async function setRetentionDays(db, days) {
  await db.prepare(
    "INSERT INTO tm_settings (id, retention_days) VALUES (1, ?) " +
    "ON CONFLICT(id) DO UPDATE SET retention_days = excluded.retention_days"
  ).bind(days).run();
}

export async function recordSweep(db, at) {
  await db.prepare(
    "INSERT INTO tm_settings (id, retention_days, last_sweep_at) VALUES (1, 30, ?) " +
    "ON CONFLICT(id) DO UPDATE SET last_sweep_at = excluded.last_sweep_at"
  ).bind(at).run();
}

// `now` is unix SECONDS, matching tm_messages.created_at's unit (set by
// src/tempmail/ingest.js as Math.floor(Date.now() / 1000)) -- callers
// (src/api/tick.js) must pass seconds, not milliseconds.
export async function sweepTempmail(db, now) {
  const { retentionDays } = await getTmSettings(db);
  const cutoff = now - retentionDays * 86400;
  await db.prepare("DELETE FROM tm_messages WHERE created_at < ?").bind(cutoff).run();
  await db.prepare(
    "DELETE FROM tm_addresses WHERE auto_created = 1 " +
    "AND id NOT IN (SELECT DISTINCT address_id FROM tm_messages)"
  ).run();
  await recordSweep(db, now);
}
