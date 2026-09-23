import { upsertMany } from "../../src/db/records.js";

// These are the app records the connector may inspect. Notes, settings, and
// backup/auth data never pass through this adapter.
const READ_TYPES = new Set([
  "task", "project", "reminder", "event", "habit", "habit_entry", "habit_pause",
  "gym_exercise", "gym_log", "bodyweight_exercise", "bodyweight_log", "wishlist_item",
]);
const WRITE_TYPES = new Set([
  "task", "project", "reminder", "event", "habit",
  "gym_exercise", "gym_log", "bodyweight_exercise", "bodyweight_log", "wishlist_item",
]);
const DEVICE_ID = "samuelos-mcp";

function decode(row) {
  if (!row || row.deleted) return undefined;
  let body;
  try { body = JSON.parse(row.body); } catch { throw new Error(`SamuelOS record ${row.id} is damaged.`); }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(`SamuelOS record ${row.id} is damaged.`);
  return { id: row.id, type: row.type, body, updated_at: row.updated_at, device_id: row.device_id, deleted: 0 };
}

function protectCompletion(type, next, previous) {
  if (type === "task" || type === "reminder") {
    if ((next.completedAt ?? null) !== (previous?.completedAt ?? null)) {
      throw new Error("The connector cannot check off or reopen tasks or reminders.");
    }
  }
  if (type === "wishlist_item" && Boolean(next.purchased) !== Boolean(previous?.purchased)) {
    throw new Error("The connector cannot mark wishlist items purchased or unpurchased.");
  }
  if (type === "habit" && Boolean(next.archived) !== Boolean(previous?.archived)) {
    throw new Error("The connector cannot change a habit's archived state.");
  }
}

export function createMcpStore(db, now = () => Date.now()) {
  return {
    async list(type) {
      if (!READ_TYPES.has(type)) throw new Error("That SamuelOS record type is unavailable to this connector.");
      const records = [];
      let cursor = "";
      for (;;) {
        const { results } = await db.prepare(
          "SELECT id, type, body, updated_at, device_id, deleted FROM records WHERE type = ? AND deleted = 0 AND id > ? ORDER BY id LIMIT 250"
        ).bind(type, cursor).all();
        for (const row of results) records.push(decode(row));
        if (results.length < 250) break;
        cursor = results[results.length - 1].id;
      }
      return records;
    },

    async get(id) {
      const row = await db.prepare(
        "SELECT id, type, body, updated_at, device_id, deleted FROM records WHERE id = ?"
      ).bind(id).first();
      return row && READ_TYPES.has(row.type) ? decode(row) : undefined;
    },

    async put(type, id, body) {
      if (!WRITE_TYPES.has(type)) throw new Error("This connector cannot edit that SamuelOS record type.");
      const previous = await this.get(id);
      if (previous && previous.type !== type) throw new Error("That id belongs to another SamuelOS app.");
      protectCompletion(type, body, previous?.body);
      const row = {
        id, type, body: JSON.stringify(body),
        updated_at: Math.max(now(), (previous?.updated_at ?? 0) + 1),
        device_id: DEVICE_ID, deleted: 0,
      };
      const result = await upsertMany(db, [row]);
      if (result.applied !== 1) throw new Error("This item changed on another device. Read it again before editing.");
      return row;
    },

    async remove(id) {
      const previous = await this.get(id);
      if (!previous || !WRITE_TYPES.has(previous.type)) throw new Error("That item does not exist or cannot be deleted here.");
      const row = {
        id, type: previous.type, body: "{}",
        updated_at: Math.max(now(), previous.updated_at + 1),
        device_id: DEVICE_ID, deleted: 1,
      };
      const result = await upsertMany(db, [row]);
      if (result.applied !== 1) throw new Error("This item changed on another device. Read it again before deleting.");
    },
  };
}
