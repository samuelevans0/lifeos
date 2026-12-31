// List previews only. Mail bodies, provider tokens, and pagination cursors
// never leave the server; the cache makes a fresh PWA launch feel immediate.
const STORAGE_KEY = "samuelos-mail-inboxes-v1";
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_ROWS = 100;
const memory = new Map();

function storage() {
  try { return globalThis.localStorage; } catch { return null; }
}

function preview(row) {
  if (!row || typeof row.id !== "string") return null;
  return {
    id: row.id,
    native: row.native === true,
    ...(row.provider === "outlook" ? { provider: "outlook" } : {}),
    accountId: typeof row.accountId === "string" ? row.accountId : null,
    accountEmail: typeof row.accountEmail === "string" ? row.accountEmail : null,
    sender: typeof row.sender === "string" ? row.sender : "",
    subject: typeof row.subject === "string" ? row.subject : "",
    snippet: typeof row.snippet === "string" ? row.snippet : "",
    lastMessageAt: Number(row.lastMessageAt) || 0,
    unreadCount: Number(row.unreadCount) || 0,
    messageCount: Number(row.messageCount) || 0,
  };
}

function storedEntries(key = STORAGE_KEY) {
  try {
    const parsed = JSON.parse(storage()?.getItem(key) || "null");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}

export function getCachedInbox(key) {
  if (memory.has(key)) return memory.get(key);
  const entry = storedEntries()[key];
  if (!entry || !Array.isArray(entry.rows) || !Number.isFinite(entry.savedAt)
      || Date.now() - entry.savedAt > MAX_AGE_MS || entry.savedAt > Date.now()) return null;
  const rows = entry.rows.slice(0, MAX_ROWS).map(preview).filter(Boolean);
  memory.set(key, rows);
  return rows;
}

export function saveCachedInbox(key, rows) {
  const safe = rows.slice(0, MAX_ROWS).map(preview).filter(Boolean);
  memory.set(key, safe);
  const store = storage();
  if (!store) return;
  try {
    const entries = storedEntries();
    entries[key] = { savedAt: Date.now(), rows: safe };
    store.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch { /* Private browsing or a full storage quota: memory still works. */ }
}

export function dropCachedThreads(threads) {
  const gone = (row) => threads.some((thread) => thread.id === row.id
    && (thread.native ? row.native : !row.native && thread.accountId === row.accountId));
  for (const key of new Set([...memory.keys(), ...Object.keys(storedEntries())])) {
    const rows = getCachedInbox(key);
    if (rows?.some(gone)) saveCachedInbox(key, rows.filter((row) => !gone(row)));
  }
}

// Keep sidebar metadata separate from previews. Only persist display fields,
// never provider credentials or the contents of temporary mailboxes.
const DIRECTORY = "samuelos-mail-directory-v1";
function directoryRows(key, rows) {
  return rows.filter(row => typeof row?.id === "string").map(row => key === "accounts"
    ? { id: row.id, provider: row.provider, email: row.email, status: row.status }
    : { id: row.id, name: row.name, unreadCount: row.unreadCount, parentId: row.parentId, label: row.label });
}

export function cachedDirectory(key) {
  const entry = storedEntries(DIRECTORY)[key];
  const age = Date.now() - entry?.savedAt;
  if (!(age >= 0 && age <= MAX_AGE_MS) || !Array.isArray(entry.rows)) return [];
  return directoryRows(key, entry.rows);
}

export function saveDirectory(key, rows) {
  if (!Array.isArray(rows)) return;
  const entries = storedEntries(DIRECTORY);
  entries[key] = { savedAt: Date.now(), rows: directoryRows(key, rows) };
  try { storage()?.setItem(DIRECTORY, JSON.stringify(entries)); } catch { /* Optional cache. */ }
}

export function clearCachedInboxes() {
  try { storage()?.removeItem(DIRECTORY); } catch { /* Storage may be unavailable. */ }
  memory.clear();
  try { storage()?.removeItem(STORAGE_KEY); } catch { /* Storage may be unavailable. */ }
}
