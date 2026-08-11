// Local-first reads/writes plus the durable outbox. IndexedDB is the source
// of truth: every mutation writes locally and instantly, then queues into
// "outbox" for Task 10's sync engine to drain to the server. `incomingWins`
// is imported, not reimplemented -- it is shared with the server precisely
// so the two cannot drift (shared/merge.js).

import * as idb from "./idb.js";
import { incomingWins } from "../../shared/merge.js";

export function createStore({ db, deviceId, now = () => Date.now() }) {
  async function queue(record) {
    await idb.put(db, "outbox", {
      id: record.id,
      type: record.type,
      updated_at: record.updated_at,
      device_id: record.device_id,
      deleted: record.deleted ? 1 : 0,
      body: JSON.stringify(record.body || {}),
    });
  }

  return {
    async list(type) {
      const rows = await idb.all(db, "records");
      return rows.filter((r) => r.type === type && !r.deleted);
    },

    async get(id) {
      const row = await idb.get(db, "records", id);
      return row && !row.deleted ? row : undefined;
    },

    async put(type, id, body) {
      const record = { id, type, body, updated_at: now(), device_id: deviceId, deleted: 0 };
      await idb.put(db, "records", record);
      await queue(record);
      return record;
    },

    async remove(id) {
      const existing = await idb.get(db, "records", id);
      const record = {
        id,
        type: existing ? existing.type : "task",
        body: {},
        updated_at: now(),
        device_id: deviceId,
        deleted: 1,
      };
      await idb.put(db, "records", record);
      await queue(record);
    },

    // Applies WITHOUT queueing: re-queueing a row that just arrived would make
    // every pull generate a push, forever.
    async applyRemote(rows) {
      for (const wire of rows) {
        const stored = await idb.get(db, "records", wire.id);
        if (!incomingWins(wire, stored)) continue;

        let body = {};
        let damaged = false;
        if (!wire.deleted) {
          try {
            body = JSON.parse(wire.body);
          } catch {
            // One unreadable record must never blank the app. Mark and continue.
            damaged = true;
          }
        }

        await idb.put(db, "records", {
          id: wire.id,
          type: wire.type,
          body,
          damaged,
          updated_at: wire.updated_at,
          device_id: wire.device_id,
          deleted: wire.deleted ? 1 : 0,
        });
      }
    },

    outbox: () => idb.all(db, "outbox"),

    async clearOutbox(ids) {
      for (const id of ids) await idb.del(db, "outbox", id);
    },

    async meta(k) {
      const row = await idb.get(db, "meta", k);
      return row ? row.v : undefined;
    },

    setMeta: (k, v) => idb.put(db, "meta", { k, v }),
  };
}
