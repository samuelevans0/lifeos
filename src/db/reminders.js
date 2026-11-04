// reminders_sent: the record of which reminders a tick has already handled.
//
// "Handled" is not the same as "delivered". A reminder the grace window
// suppressed is written here too -- see src/brief/reminders.js -- because the
// point of the row is to stop the next tick considering it again, and a stale
// reminder must not be reconsidered any more than a delivered one.

const PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

// Which of these keys have already been handled. Batched into one statement
// with bound placeholders -- never string interpolation, even though every key
// here is composed by our own code from ids we wrote.
export async function listSent(db, keys) {
  const list = [...new Set(keys)];
  if (list.length === 0) return new Set();

  const placeholders = list.map(() => "?").join(",");
  const { results } = await db
    .prepare(`SELECT key FROM reminders_sent WHERE key IN (${placeholders})`)
    .bind(...list)
    .all();

  return new Set(results.map((row) => row.key));
}

// INSERT OR IGNORE, not INSERT: two ticks overlapping on the same key must not
// both send. The tick fires every minute and its work runs inside waitUntil,
// so overlap is a normal condition rather than a rare one.
export async function markSent(db, key, fireAt, sentAt) {
  await db
    .prepare("INSERT OR IGNORE INTO reminders_sent (key, fire_at, sent_at) VALUES (?, ?, ?)")
    .bind(key, fireAt, sentAt)
    .run();
}

// An unbounded dedup table sharing a database with the owner's records is fine
// for a year and then is not. Nothing older than the window can still be a
// candidate -- the expansion window is eight days wide.
export async function pruneSent(db, now, olderThanMs = PRUNE_AFTER_MS) {
  await db
    .prepare("DELETE FROM reminders_sent WHERE fire_at < ?")
    .bind(now - olderThanMs)
    .run();
}
