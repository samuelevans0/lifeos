import { describe, it, expect } from "vitest";
import { openDb, clear as idbClear } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { exportBackup, parseBackup, importBackup, previewImport, UNENCRYPTED_NOTICE } from "../../client/ui/backup.js";

// Same isolation convention as tests/client/store.test.js: a fresh,
// uniquely-named fake-indexeddb database per test.
let dbCounter = 0;
async function freshStore(deviceId = "dev-a") {
  const db = await openDb(`test-backup-${dbCounter++}`);
  let t = 1_700_000_000_000;
  const now = () => t++;
  return { store: createStore({ db, deviceId, now }), db };
}

function backupJson(records, overrides = {}) {
  return JSON.stringify({
    format: "samuelos-backup",
    version: 1,
    exportedAt: 1786700000000,
    records,
    ...overrides,
  });
}

describe("backup: round trip", () => {
  it("export, wipe the store, import: records are identical", async () => {
    const { store, db } = await freshStore("dev-a");
    await store.put("task", "t1", { title: "buy milk", done: false });
    await store.put("project", "p1", { name: "Home" });

    const json = await exportBackup(store);

    // Wipe every record -- simulates restoring onto a fresh device.
    await idbClear(db, "records");
    expect(await store.list("task")).toEqual([]);
    expect(await store.list("project")).toEqual([]);

    const parsed = parseBackup(json);
    const counts = await importBackup(store, parsed, { mode: "replace" });

    expect(counts).toEqual({ unchanged: 0, added: 2, newer: 0 });
    const task = await store.get("t1");
    expect(task.body).toEqual({ title: "buy milk", done: false });
    const project = await store.get("p1");
    expect(project.body).toEqual({ name: "Home" });
  });
});

describe("backup: no encryption", () => {
  it("the export contains readable task titles, and the UI copy says so", async () => {
    const { store } = await freshStore();
    const title = "Call the orthodontist about Sam's retainer";
    await store.put("task", "t1", { title });

    const json = await exportBackup(store);
    expect(json).toContain(title);

    // Spec 8 dropped end-to-end encryption; the owner must be told plainly,
    // in these words, not left to infer it from the file being readable.
    expect(UNENCRYPTED_NOTICE.toLowerCase()).toContain("not encrypted");
  });
});

describe("backup: replace mode", () => {
  it("wipes records absent from the file", async () => {
    const { store } = await freshStore();
    await store.put("task", "a", { title: "in the file" });
    await store.put("task", "b", { title: "also in the file" });

    const json = await exportBackup(store);

    // Created locally AFTER the export -- absent from the file.
    await store.put("task", "c", { title: "not in the file" });
    expect(await store.get("c")).toBeDefined();

    const parsed = parseBackup(json);
    await importBackup(store, parsed, { mode: "replace" });

    expect(await store.get("c")).toBeUndefined();
    expect((await store.get("a")).body).toEqual({ title: "in the file" });
    expect((await store.get("b")).body).toEqual({ title: "also in the file" });
  });

  // Review fix: replace must actually replace. The primary use case is
  // restoring to a known-good state after a bad local edit -- if a record
  // that's chronologically newer locally survives a replace import, the
  // feature silently fails at the exact moment it's needed most.
  it("overwrites a local record even when the local one is newer than the file's", async () => {
    const { store } = await freshStore("dev-a");
    await store.put("task", "a", { title: "bad edit made after the backup" });

    const json = backupJson([
      { id: "a", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: { title: "known-good, from the file" } },
    ]);
    const parsed = parseBackup(json);
    await importBackup(store, parsed, { mode: "replace" });

    const row = await store.get("a");
    expect(row.body).toEqual({ title: "known-good, from the file" });
  });

  it("queues restored records in the outbox, so a second device receives them on the next sync", async () => {
    const { store } = await freshStore("dev-a");
    const json = backupJson([
      { id: "a", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: { title: "restored" } },
    ]);
    const parsed = parseBackup(json);
    await importBackup(store, parsed, { mode: "replace" });

    const outbox = await store.outbox();
    expect(outbox.map((r) => r.id)).toContain("a");
  });

  it("honors a tombstone in the file instead of resurrecting a locally-live record", async () => {
    const { store } = await freshStore("dev-a");
    await store.put("task", "a", { title: "still alive locally" });

    const json = backupJson([{ id: "a", type: "task", updated_at: 1, device_id: "dev-b", deleted: 1, body: {} }]);
    const parsed = parseBackup(json);
    await importBackup(store, parsed, { mode: "replace" });

    expect(await store.get("a")).toBeUndefined();
  });

  // Review fix: the pre-commit summary has to describe what replace will
  // actually do. Recency is irrelevant to replace's apply step, so the
  // counts must be based on whether content differs, not on incomingWins --
  // otherwise a record about to be overwritten could be reported as
  // "unchanged", which reads like safety when it's actually a warning being
  // silenced.
  it("counts reflect content, not recency -- a locally newer but differing record counts as about to change, never unchanged", async () => {
    const { store } = await freshStore("dev-a");
    await store.put("task", "a", { title: "local, newer, but different content" });
    await store.put("task", "b", { title: "already matches the file" });

    const json = backupJson([
      { id: "a", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: { title: "from the file, older, different content" } },
      { id: "b", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: { title: "already matches the file" } },
      { id: "c", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: { title: "brand new" } },
    ]);
    const parsed = parseBackup(json);

    const preview = await previewImport(store, parsed, { mode: "replace" });
    expect(preview).toEqual({ unchanged: 1, added: 1, newer: 1 });

    const committed = await importBackup(store, parsed, { mode: "replace" });
    expect(committed).toEqual(preview);
    expect((await store.get("a")).body.title).toBe("from the file, older, different content");
  });
});

describe("backup: merge mode", () => {
  // Paired directly with "backup: replace mode"'s "overwrites a local
  // record even when the local one is newer than the file's" -- identical
  // setup, opposite outcome. This is the proof the two modes now genuinely
  // differ rather than collapsing into one apply step with two deletion
  // policies.
  it("keeps the local record in the identical scenario replace would overwrite", async () => {
    const { store } = await freshStore("dev-a");
    await store.put("task", "a", { title: "bad edit made after the backup" });

    const json = backupJson([
      { id: "a", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: { title: "known-good, from the file" } },
    ]);
    const parsed = parseBackup(json);
    await importBackup(store, parsed, { mode: "merge" });

    const row = await store.get("a");
    expect(row.body).toEqual({ title: "bad edit made after the backup" });
  });

  it("keeps a local record newer than the file's, using the same LWW rule as sync", async () => {
    const { store } = await freshStore("dev-a");
    const original = await store.put("task", "a", { title: "original" });
    const json = await exportBackup(store); // captures "original" at original.updated_at

    // Edited locally AFTER the export -- local is now newer than the file.
    await store.put("task", "a", { title: "edited locally" });

    const parsed = parseBackup(json);
    await importBackup(store, parsed, { mode: "merge" });

    const row = await store.get("a");
    expect(row.body).toEqual({ title: "edited locally" });
    expect(row.updated_at).toBeGreaterThan(original.updated_at);
  });

  it("reports accurate unchanged/added/newer counts", async () => {
    const { store } = await freshStore("dev-a");
    const a = await store.put("task", "a", { title: "local a, newer" });
    const c = await store.put("task", "c", { title: "local c, older" });

    // Hand-built file (not derived from exportBackup) so each record's
    // relative recency can be controlled precisely:
    //   a: file's copy is OLDER than local  -> unchanged (local kept)
    //   b: not present locally at all        -> added
    //   c: file's copy is NEWER than local   -> newer (file applied)
    const json = backupJson([
      { id: "a", type: "task", updated_at: a.updated_at - 500, device_id: "dev-b", deleted: 0, body: { title: "file a, older" } },
      { id: "b", type: "task", updated_at: 1000, device_id: "dev-b", deleted: 0, body: { title: "file b, new" } },
      { id: "c", type: "task", updated_at: c.updated_at + 500, device_id: "dev-b", deleted: 0, body: { title: "file c, newer" } },
    ]);

    const parsed = parseBackup(json);
    const counts = await importBackup(store, parsed, { mode: "merge" });

    expect(counts).toEqual({ unchanged: 1, added: 1, newer: 1 });
    expect((await store.get("a")).body.title).toBe("local a, newer");
    expect((await store.get("b")).body.title).toBe("file b, new");
    expect((await store.get("c")).body.title).toBe("file c, newer");
  });

  // Beyond the brief's nine: proves the "counts before committing" guarantee
  // (rule 3) is real -- previewImport must be able to report the exact same
  // counts importBackup will, without writing anything itself.
  it("previewImport reports the same counts as importBackup, without writing", async () => {
    const { store } = await freshStore("dev-a");
    await store.put("task", "a", { title: "keep me" });

    const json = backupJson([
      { id: "a", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: { title: "older file copy" } },
      { id: "b", type: "task", updated_at: 999999999999, device_id: "dev-b", deleted: 0, body: { title: "new from file" } },
    ]);
    const parsed = parseBackup(json);

    const preview = await previewImport(store, parsed, { mode: "merge" });
    expect(preview).toEqual({ unchanged: 1, added: 1, newer: 0 });
    // Nothing written yet.
    expect(await store.get("b")).toBeUndefined();
    expect((await store.get("a")).body.title).toBe("keep me");

    const committed = await importBackup(store, parsed, { mode: "merge" });
    expect(committed).toEqual(preview);
  });
});

describe("backup: malformed files are rejected atomically", () => {
  it("a truncated file is rejected atomically, writing nothing", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", { title: "keep me" });
    await store.put("task", "t2", { title: "keep me too" });
    await store.put("habit", "h1", { name: "Run" });

    const json = await exportBackup(store);
    // Simulate a download that stopped partway through -- cuts the file
    // somewhere inside the records array, guaranteed invalid JSON.
    const truncated = json.slice(0, Math.floor(json.length / 2));

    expect(() => parseBackup(truncated)).toThrow();

    // The whole point: nothing was written. Store is exactly as it was.
    expect((await store.get("t1")).body).toEqual({ title: "keep me" });
    expect((await store.get("t2")).body).toEqual({ title: "keep me too" });
    expect((await store.get("h1")).body).toEqual({ name: "Run" });
    expect(await store.list("task")).toHaveLength(2);
  });

  it("a file with a future version is rejected", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", { title: "untouched" });

    const json = backupJson(
      [{ id: "a", type: "task", updated_at: 1, device_id: "dev-b", deleted: 0, body: {} }],
      { version: 2 },
    );

    expect(() => parseBackup(json)).toThrow();
    expect((await store.get("t1")).body).toEqual({ title: "untouched" });
  });

  it("a file with the wrong format string is rejected", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", { title: "untouched" });

    const json = JSON.stringify({
      format: "some-other-app-backup",
      version: 1,
      exportedAt: 1786700000000,
      records: [],
    });

    expect(() => parseBackup(json)).toThrow();
    expect((await store.get("t1")).body).toEqual({ title: "untouched" });
  });
});

describe("backup: habit history", () => {
  it("habit_entry and habit_pause records survive a round trip", async () => {
    const { store, db } = await freshStore("dev-a");
    await store.put("habit", "h1", { name: "Run", createdOn: "2026-01-01" });
    await store.put("habit_entry", "entry:h1:2026-08-10", { habitId: "h1", date: "2026-08-10", value: 1 });
    await store.put("habit_entry", "entry:h1:2026-08-11", { habitId: "h1", date: "2026-08-11", value: 1 });
    await store.put("habit_pause", "pause:h1:1", { habitId: "h1", reason: "sick", from: "2026-08-05", to: "2026-08-07" });

    const json = await exportBackup(store);
    await idbClear(db, "records");

    const parsed = parseBackup(json);
    await importBackup(store, parsed, { mode: "replace" });

    const entry1 = await store.get("entry:h1:2026-08-10");
    const entry2 = await store.get("entry:h1:2026-08-11");
    const pause = await store.get("pause:h1:1");

    expect(entry1.body).toEqual({ habitId: "h1", date: "2026-08-10", value: 1 });
    expect(entry2.body).toEqual({ habitId: "h1", date: "2026-08-11", value: 1 });
    expect(pause.body).toEqual({ habitId: "h1", reason: "sick", from: "2026-08-05", to: "2026-08-07" });

    expect(await store.list("habit_entry")).toHaveLength(2);
    expect(await store.list("habit_pause")).toHaveLength(1);
  });
});
