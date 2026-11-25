// Stands in for client/core/idb.js when the SamuelOS models run on the laptop
// (omarchy/sos.js). Same four calls, backed by one JSON file instead of
// IndexedDB. Only the record types the bar widgets use are kept, so notes,
// gym logs and finances never land on the laptop's disk.
import fs from "node:fs";
import path from "node:path";

const KEEP = new Set(["task", "project", "reminder", "habit", "habit_entry", "habit_pause"]);
const KEY = { records: "id", outbox: "id", meta: "k" };

export function loadDb(file) {
  let data = { records: {}, outbox: {}, meta: {} };
  try {
    data = { ...data, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch {
    // Missing or unreadable: start empty and pull everything again.
  }
  return { file, data, dirty: false };
}

export function saveDb(db) {
  if (!db.dirty) return;
  fs.mkdirSync(path.dirname(db.file), { recursive: true, mode: 0o700 });
  const tmp = `${db.file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db.data), { mode: 0o600 });
  fs.renameSync(tmp, db.file);
  db.dirty = false;
}

export async function get(db, store, key) {
  return db.data[store][key];
}

export async function put(db, store, value) {
  if (store === "records" && !KEEP.has(value.type)) return;
  if (store === "outbox" && !KEEP.has(value.type)) return;
  db.data[store][value[KEY[store]]] = value;
  db.dirty = true;
}

export async function del(db, store, key) {
  delete db.data[store][key];
  db.dirty = true;
}

export async function all(db, store) {
  return Object.values(db.data[store]);
}

export async function clear(db, store) {
  db.data[store] = {};
  db.dirty = true;
}

export function openDb() {
  throw new Error("use loadDb on the laptop");
}
