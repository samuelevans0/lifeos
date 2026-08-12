// Backup export/import -- the owner's escape hatch (one of his original
// requirements) and the only feature in this build whose failure mode is
// losing everything he has. Both directions run in the browser against
// IndexedDB, which already holds the complete local-first dataset -- no API
// route, no server involvement, per the task brief.
//
// Three pure/async functions, none of them DOM-aware, so they're fully
// covered by tests/client/backup.test.js (this codebase's established
// pattern, per client/core/store.js and client/core/sync.js: business logic
// stays test-covered by vitest on node; the DOM layer at the bottom of this
// file follows client/ui/habits.js's own precedent of being screenshot/
// manual-verified instead, since no jsdom is added to this project -- see
// client/ui/settings.js's Task 16 comment and docs/PROGRESS.md for why).
//
// `incomingWins` (shared/merge.js) is imported, not reimplemented -- the
// SAME rule the server and the sync engine use decides every merge-mode
// conflict here, so a third copy of last-write-wins can never drift from
// the other two.
import { incomingWins } from "../../shared/merge.js";

const FORMAT = "samuelos-backup";
const VERSION = 1;

// Every record type client code currently writes (client/ui/habits.js,
// tasks.js, settings.js). store.js's list() takes a type and there is no
// "list every type" method on its public interface (Task 9's contract is
// fixed -- consume it, don't extend it for one feature) -- so a backup has
// to enumerate the known types explicitly. A future task introducing a new
// record type must add it here too, or that type silently falls outside
// both export and the replace-mode wipe.
const BACKUP_TYPES = ["task", "project", "habit", "habit_entry", "habit_pause", "settings"];

// Spec 8 dropped end-to-end encryption -- this file is a readable copy of
// everything. The UI must say so in these words rather than leave the owner
// to infer it from the file happening to be readable.
export const UNENCRYPTED_NOTICE =
  "This file is not encrypted. Anyone who can open it can read every task and habit in plain text -- where you store it matters.";

async function currentRecords(store) {
  const map = new Map();
  for (const type of BACKUP_TYPES) {
    for (const row of await store.list(type)) map.set(row.id, row);
  }
  return map;
}

function toWireRecord(record) {
  return {
    id: record.id,
    type: record.type,
    updated_at: record.updated_at,
    device_id: record.device_id,
    deleted: record.deleted ? 1 : 0,
    body: JSON.stringify(record.body || {}),
  };
}

function fail(message) {
  throw new Error(message);
}

function validateRecord(row, index) {
  if (!row || typeof row !== "object" || Array.isArray(row)) fail(`Backup record #${index} is malformed.`);
  if (typeof row.id !== "string" || row.id.length === 0) fail(`Backup record #${index} is missing an id.`);
  if (typeof row.type !== "string" || row.type.length === 0) fail(`Backup record "${row.id}" is missing a type.`);
  if (typeof row.updated_at !== "number" || !Number.isFinite(row.updated_at)) {
    fail(`Backup record "${row.id}" has an invalid updated_at.`);
  }
  if (typeof row.device_id !== "string") fail(`Backup record "${row.id}" is missing a device_id.`);
  if (row.deleted !== 0 && row.deleted !== 1) fail(`Backup record "${row.id}" has an invalid deleted flag.`);
  if (row.body === null || typeof row.body !== "object" || Array.isArray(row.body)) {
    fail(`Backup record "${row.id}" has an invalid body.`);
  }
}

// ---------------------------------------------------------------------------
// exportBackup -- reads every known type, never writes. Body ships as a
// plain object (not the outbox's JSON-string wire shape): this file is meant
// to be human-inspectable, and parseBackup below expects object bodies too.
// ---------------------------------------------------------------------------
export async function exportBackup(store) {
  const records = [];
  for (const type of BACKUP_TYPES) {
    for (const row of await store.list(type)) {
      records.push({
        id: row.id,
        type: row.type,
        updated_at: row.updated_at,
        device_id: row.device_id,
        deleted: row.deleted ? 1 : 0,
        body: row.body,
      });
    }
  }
  return JSON.stringify({ format: FORMAT, version: VERSION, exportedAt: Date.now(), records }, null, 2);
}

// ---------------------------------------------------------------------------
// parseBackup -- validates the ENTIRE file (format, version, every record's
// shape) before returning anything. Never touches a store -- it doesn't even
// receive one. A truncated or malformed file throws here, before
// importBackup is ever called, which is what makes "validate before
// writing" true by construction rather than by convention: there is no path
// from bad input to a store write, because importBackup only ever runs on
// an object this function already accepted whole.
// ---------------------------------------------------------------------------
export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    fail("This backup file is corrupted or incomplete and can't be read.");
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    fail("This doesn't look like a SamuelOS backup file.");
  }
  if (data.format !== FORMAT) fail("This doesn't look like a SamuelOS backup file.");
  if (!Number.isInteger(data.version) || data.version < 1) {
    fail("This backup file is corrupted or incomplete and can't be read.");
  }
  if (data.version > VERSION) {
    fail("This backup was made by a newer version of SamuelOS than this device understands.");
  }
  if (!Array.isArray(data.records)) fail("This backup file is corrupted or incomplete and can't be read.");

  data.records.forEach(validateRecord);

  return data;
}

// ---------------------------------------------------------------------------
// Shared classification step for both previewImport and importBackup --
// read-only, so calling it can never itself change what's stored. Every
// record in `records` is compared against what's currently in the store via
// incomingWins, the exact rule sync.js and the server use: if the store has
// nothing for that id, or the file's copy wins the LWW comparison, it goes
// in `toApply`; otherwise the local copy is kept and the record is only
// counted, never touched.
//
// This is deliberately mode-independent: "replace" and "merge" differ in
// exactly one place (whether records the file doesn't mention get wiped),
// never in how a same-id conflict is resolved. A backup restore should not
// be able to silently regress an edit made after the backup was taken just
// because the owner picked "replace" instead of "merge" -- the wipe is what
// "replace" means here, not "ignore recency."
// ---------------------------------------------------------------------------
async function planImport(store, records) {
  const existing = await currentRecords(store);
  const counts = { unchanged: 0, added: 0, newer: 0 };
  const toApply = [];

  for (const incoming of records) {
    const stored = existing.get(incoming.id);
    if (!stored) {
      counts.added++;
      toApply.push(incoming);
    } else if (incomingWins(incoming, stored)) {
      counts.newer++;
      toApply.push(incoming);
    } else {
      counts.unchanged++;
    }
  }

  return { counts, toApply, existingIds: [...existing.keys()] };
}

function assertKnownMode(mode) {
  if (mode !== "replace" && mode !== "merge") fail(`Unknown import mode: "${mode}".`);
}

// Read-only preview: the same counts importBackup would return, computed
// without writing anything. This is what lets the UI show the owner
// "N added, N newer, N unchanged" and require a separate confirmation before
// anything actually commits (rule 3 in the task brief).
export async function previewImport(store, parsed, { mode } = {}) {
  assertKnownMode(mode);
  const { counts } = await planImport(store, parsed.records);
  return counts;
}

// ---------------------------------------------------------------------------
// importBackup -- the only function in this file that writes. By the time
// it runs, `parsed` has already survived parseBackup's whole-file validation
// in full, so every record here is well-formed; this function only decides
// what to DO with each one.
// ---------------------------------------------------------------------------
export async function importBackup(store, parsed, { mode }) {
  assertKnownMode(mode);

  const { counts, toApply, existingIds } = await planImport(store, parsed.records);

  if (toApply.length > 0) {
    await store.applyRemote(toApply.map(toWireRecord));
  }

  if (mode === "replace") {
    // "replace" means the file becomes the whole truth: anything the store
    // currently holds (within the known types above) that the file doesn't
    // mention at all is wiped. This is the one behavior that differs from
    // "merge" -- everything else is the same LWW-gated apply step above.
    const fileIds = new Set(parsed.records.map((r) => r.id));
    for (const id of existingIds) {
      if (!fileIds.has(id)) await store.remove(id);
    }
  }

  return counts;
}

// ---------------------------------------------------------------------------
// buildBackupSection -- the DOM half. Fills in the mount point Task 16 left
// in client/ui/settings.js (`dataset.section = "backup"`); settings.js
// imports this instead of building its own placeholder. Same CSP discipline
// as every other section: no innerHTML, no inline style="..." or on*=""
// attributes, every handler via addEventListener, all user-facing text via
// textContent. Not unit-tested (this codebase adds no jsdom -- DOM-heavy
// view code is screenshot/manual-verified, same as habits.js/tasks.js/the
// rest of settings.js).
// ---------------------------------------------------------------------------

function statusLine() {
  const p = document.createElement("p");
  p.className = "settings-error";
  p.setAttribute("role", "status");
  return p;
}

function setStatus(el, text, ok) {
  el.className = ok ? "settings-success" : "settings-error";
  el.textContent = text;
}

function downloadFile(filename, text) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10);
}

function summarize(counts) {
  return `${counts.added} to add, ${counts.newer} to update, ${counts.unchanged} unchanged.`;
}

export function buildBackupSection(store) {
  const wrap = document.createElement("div");
  wrap.className = "settings-section";
  wrap.dataset.section = "backup";

  const heading = document.createElement("h3");
  heading.className = "settings-section-heading";
  heading.textContent = "Backup";
  wrap.append(heading);

  const notice = document.createElement("p");
  notice.className = "settings-hint";
  notice.textContent = UNENCRYPTED_NOTICE;
  wrap.append(notice);

  // --- Export -------------------------------------------------------------
  const exportButton = document.createElement("button");
  exportButton.type = "button";
  exportButton.className = "settings-submit";
  exportButton.textContent = "Export backup";
  const exportStatus = statusLine();

  exportButton.addEventListener("click", async () => {
    exportButton.disabled = true;
    setStatus(exportStatus, "", true);
    try {
      const json = await exportBackup(store);
      downloadFile(`samuelos-backup-${todayStamp()}.json`, json);
      setStatus(exportStatus, "Backup downloaded.", true);
    } catch {
      setStatus(exportStatus, "Could not build the backup.", false);
    } finally {
      exportButton.disabled = false;
    }
  });

  wrap.append(exportButton, exportStatus);

  // --- Import ---------------------------------------------------------------
  const importHint = document.createElement("p");
  importHint.className = "settings-hint";
  importHint.textContent = "Choose a backup file, pick a mode, then review before anything is applied.";
  wrap.append(importHint);

  const fileField = document.createElement("div");
  fileField.className = "settings-field";
  const fileLabel = document.createElement("label");
  fileLabel.className = "settings-label";
  fileLabel.textContent = "Backup file";
  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "application/json,.json";
  fileInput.className = "settings-input";
  fileField.append(fileLabel, fileInput);
  wrap.append(fileField);

  const modeReplaceRow = document.createElement("label");
  modeReplaceRow.className = "settings-toggle-row";
  const modeReplace = document.createElement("input");
  modeReplace.type = "radio";
  modeReplace.name = "backup-import-mode";
  modeReplace.value = "replace";
  modeReplace.className = "settings-checkbox";
  const modeReplaceText = document.createElement("span");
  modeReplaceText.textContent = "Replace -- make my data match this file exactly (removes anything not in it)";
  modeReplaceRow.append(modeReplace, modeReplaceText);

  const modeMergeRow = document.createElement("label");
  modeMergeRow.className = "settings-toggle-row";
  const modeMerge = document.createElement("input");
  modeMerge.type = "radio";
  modeMerge.name = "backup-import-mode";
  modeMerge.value = "merge";
  modeMerge.className = "settings-checkbox";
  modeMerge.checked = true;
  const modeMergeText = document.createElement("span");
  modeMergeText.textContent = "Merge -- add what's missing, never overwrite a newer local record";
  modeMergeRow.append(modeMerge, modeMergeText);

  wrap.append(modeReplaceRow, modeMergeRow);

  const previewButton = document.createElement("button");
  previewButton.type = "button";
  previewButton.className = "settings-action";
  previewButton.textContent = "Review import";

  const summary = document.createElement("p");
  summary.className = "settings-hint";

  const confirmButton = document.createElement("button");
  confirmButton.type = "button";
  confirmButton.className = "settings-danger";
  confirmButton.textContent = "Confirm import";
  confirmButton.disabled = true;

  const importStatus = statusLine();

  let pendingParsed = null;
  let pendingMode = null;

  function resetPending() {
    pendingParsed = null;
    pendingMode = null;
    confirmButton.disabled = true;
  }

  previewButton.addEventListener("click", async () => {
    resetPending();
    summary.textContent = "";
    setStatus(importStatus, "", true);

    const file = fileInput.files && fileInput.files[0];
    if (!file) {
      setStatus(importStatus, "Choose a file first.", false);
      return;
    }
    const mode = modeReplace.checked ? "replace" : "merge";

    previewButton.disabled = true;
    try {
      const text = await file.text();
      const parsed = parseBackup(text);
      const counts = await previewImport(store, parsed, { mode });
      summary.textContent = summarize(counts);
      pendingParsed = parsed;
      pendingMode = mode;
      confirmButton.disabled = false;
    } catch (err) {
      setStatus(importStatus, err.message || "Could not read that file.", false);
    } finally {
      previewButton.disabled = false;
    }
  });

  confirmButton.addEventListener("click", async () => {
    if (!pendingParsed) return;
    confirmButton.disabled = true;
    try {
      const counts = await importBackup(store, pendingParsed, { mode: pendingMode });
      setStatus(importStatus, `Import complete -- ${summarize(counts)}`, true);
      summary.textContent = "";
      fileInput.value = "";
    } catch {
      // The file itself was already fully validated (parseBackup) before
      // this ever ran, so a failure here is something else going wrong
      // mid-write (e.g. IndexedDB itself). Unlike a bad file, that is not
      // guaranteed atomic -- don't claim a safety property the code doesn't
      // actually have.
      setStatus(importStatus, "Import failed partway through. Check Settings again before retrying.", false);
    } finally {
      resetPending();
    }
  });

  wrap.append(previewButton, summary, confirmButton, importStatus);

  return wrap;
}
