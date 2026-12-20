// Local-first reads/writes plus the durable outbox. IndexedDB is the source
// of truth: every mutation writes locally and instantly, then queues into
// "outbox" for Task 10's sync engine to drain to the server. `incomingWins`
// is imported, not reimplemented -- it is shared with the server precisely
// so the two cannot drift (shared/merge.js).

import * as idb from "./idb.js";
import { incomingWins } from "../../shared/merge.js";

// onQueue fires after a local mutation queues into the outbox -- the signal
// wireSync() (client/main.js) uses to push right away instead of waiting for
// the next timer/focus/visibilitychange tick. Deliberately fire-and-forget
// from the caller's side: a mutation must never block on, or fail because
// of, the network.
export function createStore({ db, deviceId, now = () => Date.now(), onQueue = () => {} }) {
  async function queue(record) {
    await idb.put(db, "outbox", {
      id: record.id,
      type: record.type,
      updated_at: record.updated_at,
      device_id: record.device_id,
      deleted: record.deleted ? 1 : 0,
      body: JSON.stringify(record.body || {}),
    });
    onQueue();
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
    //
    // Returns the number of rows actually WRITTEN, which is not the same as
    // the number handed in -- anything the LWW gate rejects changed nothing.
    // client/core/sync.js turns that number into its onApplied signal, and
    // the distinction is the whole point of it: a pull whose every row lost
    // to a newer local edit leaves the screen exactly as it was and must
    // not trigger a re-render.
    async applyRemote(rows) {
      let written = 0;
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
        written += 1;
      }
      return written;
    },

    outbox: () => idb.all(db, "outbox"),

    async clearOutbox(ids, sent) {
      // An edit can replace this key while the POST is in flight. Compare and
      // delete inside one transaction so an acknowledgement cannot erase it.
      await new Promise((resolve, reject) => {
        const tx = db.transaction("outbox", "readwrite");
        const box = tx.objectStore("outbox");
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
        ids.forEach((id, index) => {
          if (!sent) return box.delete(id);
          const read = box.get(id);
          read.onsuccess = () => {
            const row = read.result;
            if (row && Object.keys(sent[index]).every(k => row[k] === sent[index][k])) box.delete(id);
          };
        });
      });
    },

    async meta(k) {
      const row = await idb.get(db, "meta", k);
      return row ? row.v : undefined;
    },

    setMeta: (k, v) => idb.put(db, "meta", { k, v }),
  };
}
