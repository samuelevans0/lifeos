import { key } from "./account.js";
// Thin promise wrapper over IndexedDB. Three object stores: "records" (the
// local-first source of truth), "outbox" (durable queue of pending pushes),
// "meta" (small key/value state such as the sync cursor).

export function openDb(name = key("samuelos")) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("records")) db.createObjectStore("records", { keyPath: "id" });
      if (!db.objectStoreNames.contains("outbox")) db.createObjectStore("outbox", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.onerror = () => reject(tx.error);
    if (req) req.onsuccess = () => resolve(req.result);
    else tx.oncomplete = () => resolve();
  });
}

export const get = (db, store, key) => run(db, store, "readonly", (s) => s.get(key));
export const put = (db, store, value) => run(db, store, "readwrite", (s) => s.put(value));
export const del = (db, store, key) => run(db, store, "readwrite", (s) => s.delete(key));
export const all = (db, store) => run(db, store, "readonly", (s) => s.getAll());
export const clear = (db, store) => run(db, store, "readwrite", (s) => s.clear());
