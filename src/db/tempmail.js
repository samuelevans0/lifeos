// Data access for tm_addresses/tm_messages/tm_settings. Reads and writes
// rows only -- ingest parsing lives in src/tempmail/ingest.js, route shaping
// in src/api/tempmail.js, the same split src/db/calendar.js keeps against
// src/api/calendar.js.

const PAGE_SIZE_DEFAULT = 50;
// Existing production D1 tables have expires_at NOT NULL. This timestamp is
// effectively forever for an address owner, while keeping that schema safe.
export const MANUAL_EXPIRY_AT = 253402300799;

function rowToAddress(row) {
  return {
    id: row.id, localPart: row.local_part, label: row.label, title: row.label,
    description: row.description,
    autoCreated: !!row.auto_created, createdAt: row.created_at,
    expiresAt: row.expires_at === MANUAL_EXPIRY_AT ? null : row.expires_at,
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

export async function createAddress(db, { id, localPart, label, description, createdAt, expiresAt }) {
  await db.batch([
    db.prepare("DELETE FROM tm_burned_addresses WHERE local_part = ?").bind(localPart),
    db.prepare(
      "INSERT INTO tm_addresses (id, local_part, label, description, auto_created, created_at, expires_at) VALUES (?, ?, ?, ?, 0, ?, ?)"
    ).bind(id, localPart, label ?? null, description ?? null, createdAt, expiresAt ?? MANUAL_EXPIRY_AT),
  ]);
}

export async function updateAddress(db, id, { label, description, expiresAt }) {
  await db.prepare(
    "UPDATE tm_addresses SET label = ?, description = ?, expires_at = ? WHERE id = ?"
  ).bind(label, description ?? null, expiresAt ?? MANUAL_EXPIRY_AT, id).run();
}

// Kept for the small data-layer callers that only change a title. Route code
// uses updateAddress so a settings save is one atomic write.
export async function relabelAddress(db, id, label) {
  await db.prepare("UPDATE tm_addresses SET label = ? WHERE id = ?").bind(label, id).run();
}

export async function setAddressExpiry(db, id, expiresAt) {
  await db.prepare("UPDATE tm_addresses SET expires_at = ? WHERE id = ?").bind(expiresAt, id).run();
}

export async function deleteAddress(db, id) {
  await db.batch([
    db.prepare("DELETE FROM tm_messages WHERE address_id = ?").bind(id),
    db.prepare("DELETE FROM tm_addresses WHERE id = ?").bind(id),
  ]);
}

export async function findAddressByLocalPart(db, localPart) {
  const row = await db.prepare("SELECT * FROM tm_addresses WHERE local_part = ?").bind(localPart).first();
  return row ? rowToAddress(row) : null;
}

export async function findAddressById(db, id) {
  const row = await db.prepare("SELECT * FROM tm_addresses WHERE id = ?").bind(id).first();
  return row ? rowToAddress(row) : null;
}

// The count check and the write are ONE statement, so there is no window
// for a second delivery to a brand-new local part to land in between --
// see the design doc §4.1 and Tempmail's original src/ingest.js, ported
// verbatim. Exported so a test can drive it directly, proving the actual
// production SQL is self-guarding rather than a hand-copied stand-in.
export const GUARDED_INSERT_SQL =
  "INSERT INTO tm_addresses (id, local_part, label, description, auto_created, created_at, expires_at) " +
  "SELECT ?, ?, NULL, NULL, 1, ?, ? WHERE (SELECT COUNT(*) FROM tm_addresses) < ? " +
  "AND NOT EXISTS (SELECT 1 FROM tm_burned_addresses WHERE local_part = ?) " +
  "ON CONFLICT(local_part) DO NOTHING";

export async function resolveOrCreateAddress(db, { localPart, now, maxAddresses, expiryHours }) {
  const existing = await findAddressByLocalPart(db, localPart);
  if (existing) {
    if (existing.expiresAt != null && existing.expiresAt <= now) {
      await deleteAddress(db, existing.id);
      return null;
    }
    return existing;
  }

  const expiresAt = now + expiryHours * 3600;
  await db.prepare(GUARDED_INSERT_SQL)
    .bind(crypto.randomUUID(), localPart, now, expiresAt, maxAddresses, localPart).run();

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
  const row = await db.prepare("SELECT default_expiry_hours, last_sweep_at FROM tm_settings WHERE id = 1").first();
  return { defaultExpiryHours: row?.default_expiry_hours ?? 24, lastSweepAt: row?.last_sweep_at ?? null };
}

export async function setDefaultExpiryHours(db, hours) {
  await db.prepare(
    "INSERT INTO tm_settings (id, default_expiry_hours) VALUES (1, ?) " +
    "ON CONFLICT(id) DO UPDATE SET default_expiry_hours = excluded.default_expiry_hours"
  ).bind(hours).run();
}

// Parameter named `at`, not `atMs` -- every timestamp in this module is
// unix SECONDS (this exact naming mistake was caught and fixed once
// already in Task 1's review; do not reintroduce it here).
export async function recordSweep(db, at) {
  await db.prepare(
    "INSERT INTO tm_settings (id, default_expiry_hours, last_sweep_at) VALUES (1, 24, ?) " +
    "ON CONFLICT(id) DO UPDATE SET last_sweep_at = excluded.last_sweep_at"
  ).bind(at).run();
}

// Every address carries its own expiry now, so this is one DELETE per
// table instead of a message-age cutoff plus a separate orphan-address
// cleanup -- the auto_created flag no longer affects the sweep at all.
export async function sweepTempmail(db, now) {
  await db.prepare(
    "DELETE FROM tm_messages WHERE address_id IN " +
    "(SELECT id FROM tm_addresses WHERE expires_at IS NOT NULL AND expires_at < ?)"
  ).bind(now).run();
  await db.prepare("DELETE FROM tm_addresses WHERE expires_at IS NOT NULL AND expires_at < ?").bind(now).run();
  await recordSweep(db, now);
}
