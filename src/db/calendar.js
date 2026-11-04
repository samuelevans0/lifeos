// Data access for calendar_feeds. Reads and writes rows only -- "is it
// stale, should we fetch" lives in src/api/calendar.js, the same split
// src/db/debrief.js keeps against src/api/tick.js.

function rowToFeed(row) {
  if (!row) return null;
  let events = [];
  let unsupported = [];
  // A damaged cache must degrade to "no events", never take the endpoint
  // down: the row is rewritten on the next successful refresh anyway.
  try { events = JSON.parse(row.events_json); } catch { events = []; }
  try { unsupported = JSON.parse(row.unsupported_json); } catch { unsupported = []; }
  return {
    id: row.id,
    url: row.url,
    label: row.label,
    etag: row.etag,
    lastModified: row.last_modified,
    events: Array.isArray(events) ? events : [],
    unsupported: Array.isArray(unsupported) ? unsupported : [],
    eventCount: row.event_count,
    skipped: row.skipped_count,
    expandedFrom: row.expanded_from,
    expandedTo: row.expanded_to,
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    lastError: row.last_error,
  };
}

export async function getFeed(db) {
  const row = await db
    .prepare("SELECT * FROM calendar_feeds ORDER BY created_at ASC LIMIT 1")
    .first();
  return rowToFeed(row);
}

// Replaces rather than adds: the API allows exactly one feed today, and
// saving a new URL means "use this instead", not "also use this".
export async function saveFeed(db, { id, url, label, createdAt }) {
  await db.prepare("DELETE FROM calendar_feeds").run();
  await db
    .prepare("INSERT INTO calendar_feeds (id, url, label, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, url, label, createdAt)
    .run();
}

export async function deleteFeed(db) {
  await db.prepare("DELETE FROM calendar_feeds").run();
}

// Written BEFORE the fetch is attempted, so a request that dies mid-flight
// still leaves evidence it happened. `error` is null on the way in and set on
// the way out.
export async function recordAttempt(db, { id, atMs, error = null }) {
  await db
    .prepare("UPDATE calendar_feeds SET last_attempt_at = ?, last_error = ? WHERE id = ?")
    .bind(atMs, error, id)
    .run();
}

export async function recordSuccess(db, {
  id, atMs, etag, lastModified, eventsJson, unsupportedJson,
  eventCount, skipped, expandedFrom, expandedTo,
}) {
  await db
    .prepare(
      `UPDATE calendar_feeds SET
         last_success_at = ?, last_attempt_at = ?, last_error = NULL,
         etag = ?, last_modified = ?,
         events_json = ?, unsupported_json = ?,
         event_count = ?, skipped_count = ?,
         expanded_from = ?, expanded_to = ?
       WHERE id = ?`,
    )
    .bind(
      atMs, atMs, etag, lastModified, eventsJson, unsupportedJson,
      eventCount, skipped, expandedFrom, expandedTo, id,
    )
    .run();
}

// A 304 changed nothing but still proves the feed is alive.
export async function recordNotModified(db, { id, atMs }) {
  await db
    .prepare("UPDATE calendar_feeds SET last_success_at = ?, last_attempt_at = ?, last_error = NULL WHERE id = ?")
    .bind(atMs, atMs, id)
    .run();
}
