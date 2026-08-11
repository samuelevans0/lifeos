import { incomingWins } from "../../shared/merge.js";

// D1 binds at most 100 parameters PER STATEMENT. The INSERT below uses 6, so
// the ceiling only bites on IN-clauses -- hence CHUNK. Local SQLite will not
// catch a violation; production will. A green test suite does NOT prove this
// chunking is load-bearing -- the local D1 shim used by tests/server accepts
// over-limit statements silently. Do not remove CHUNK because a test passes
// without it; the 100-parameter cap is real in production and invisible here.
export const CHUNK = 90;

export function validateRow(row) {
  if (!row || typeof row !== "object") return false;
  if (typeof row.id !== "string" || !row.id) return false;
  if (typeof row.type !== "string" || !row.type) return false;
  if (!Number.isFinite(row.updated_at)) return false;
  if (typeof row.device_id !== "string") return false;
  // Deliberately NOT parsed. The body is opaque here (spec 2.3a).
  if (typeof row.body !== "string") return false;
  return true;
}

export async function since(db, sinceMs, limit) {
  const { results } = await db
    .prepare(
      `SELECT id, type, updated_at, device_id, deleted, body
         FROM records WHERE updated_at > ? ORDER BY updated_at ASC, id ASC LIMIT ?`,
    )
    .bind(sinceMs, limit + 1)
    .all();

  const more = results.length > limit;
  return { rows: more ? results.slice(0, limit) : results, more };
}

async function fetchExisting(db, ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const { results } = await db
      .prepare(`SELECT id, updated_at, device_id FROM records WHERE id IN (${slice.map(() => "?").join(",")})`)
      .bind(...slice)
      .all();
    for (const r of results) found.set(r.id, r);
  }
  return found;
}

export async function upsertMany(db, rows) {
  if (rows.length === 0) return { applied: 0, rejected: [] };

  const rejected = [];

  // Fold duplicate ids WITHIN this batch down to a single winner first,
  // using the same incomingWins rule as the DB comparison below. Without
  // this, two batch-mates sharing an id would each be compared only against
  // the pre-batch stored row (never against each other), both would pass,
  // and db.batch() would apply them in array order -- so whichever happened
  // to be LAST in the array would silently persist, regardless of
  // updated_at. This must not depend on any assumption about how a client
  // built the batch (e.g. "the outbox can't emit duplicate ids"): this
  // endpoint is the sole authority for LWW across every current and future
  // caller, and its correctness can't rest on trusting one of them.
  // Discarded batch-mates are reported in `rejected` exactly like DB
  // losers, so the client drops those outbox entries too.
  const byId = new Map();
  for (const row of rows) {
    const current = byId.get(row.id);
    if (!current) {
      byId.set(row.id, row);
      continue;
    }
    if (incomingWins(row, current)) {
      rejected.push({ id: row.id, updated_at: row.updated_at });
      byId.set(row.id, row);
    } else {
      rejected.push({ id: current.id, updated_at: current.updated_at });
    }
  }
  const deduped = [...byId.values()];

  const existing = await fetchExisting(db, deduped.map((r) => r.id));
  const statements = [];

  const sql = `INSERT INTO records (id, type, updated_at, device_id, deleted, body)
               VALUES (?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET
                 type = excluded.type, updated_at = excluded.updated_at,
                 device_id = excluded.device_id, deleted = excluded.deleted,
                 body = excluded.body`;

  for (const row of deduped) {
    const stored = existing.get(row.id);
    if (!incomingWins(row, stored)) {
      rejected.push({ id: stored.id, updated_at: stored.updated_at });
      continue;
    }
    statements.push(
      db.prepare(sql).bind(row.id, row.type, row.updated_at, row.device_id, row.deleted ? 1 : 0, row.body),
    );
  }

  for (let i = 0; i < statements.length; i += CHUNK) {
    await db.batch(statements.slice(i, i + CHUNK));
  }

  return { applied: statements.length, rejected };
}
