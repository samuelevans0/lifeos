import { describe, it, expect, vi } from "vitest";
import { openDb, get as idbGet } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";

// Each test opens its own, uniquely-named database so fake-indexeddb state
// from one test can never leak into another.
let dbCounter = 0;
async function freshStore(deviceId = "dev-a") {
  const db = await openDb(`test-store-${dbCounter++}`);
  let t = 1_700_000_000_000;
  const now = () => t++;
  return { store: createStore({ db, deviceId, now }), db };
}

describe("store: local reads/writes", () => {
  it("put() writes are read back via get()", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", { title: "buy milk" });
    const row = await store.get("t1");
    expect(row.id).toBe("t1");
    expect(row.type).toBe("task");
    expect(row.body).toEqual({ title: "buy milk" });
    expect(row.deleted).toBe(0);
  });

  it("list(type) filters records by type", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", { title: "a" });
    await store.put("task", "t2", { title: "b" });
    await store.put("habit", "h1", { name: "run" });

    const tasks = await store.list("task");
    expect(tasks.map((r) => r.id).sort()).toEqual(["t1", "t2"]);

    const habits = await store.list("habit");
    expect(habits.map((r) => r.id)).toEqual(["h1"]);
  });

  it("lists asked for together share a read, but never miss an earlier write", async () => {
    const { store } = await freshStore();
    const before = store.list("habit");
    const write = store.put("habit", "h1", { name: "Water" });
    const after = store.list("habit");
    await write;
    expect(await before).toEqual([]);
    expect((await after).map((row) => row.id)).toEqual(["h1"]);
  });

  it("tombstoned records are excluded from get() and list()", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", { title: "a" });
    await store.remove("t1");

    expect(await store.get("t1")).toBeUndefined();
    expect(await store.list("task")).toEqual([]);
  });
});

describe("store: outbox on write", () => {
  it("every write queues into the outbox", async () => {
    const { store } = await freshStore("dev-a");
    const record = await store.put("task", "t1", { title: "a" });

    const outbox = await store.outbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].id).toBe("t1");
    expect(outbox[0].type).toBe("task");
    expect(outbox[0].device_id).toBe("dev-a");
    expect(outbox[0].updated_at).toBe(record.updated_at);
  });

  it("the queued row's body is a JSON string, not an object", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", { title: "a", done: false });

    const [row] = await store.outbox();
    expect(typeof row.body).toBe("string");
    expect(JSON.parse(row.body)).toEqual({ title: "a", done: false });
  });
});

describe("store: remove()", () => {
  it("writes a tombstone (deleted: 1) instead of deleting the row, and queues it", async () => {
    const { store, db } = await freshStore();
    await store.put("task", "t1", { title: "a" });
    await store.remove("t1");

    // The row must still physically exist in "records" -- a hard delete
    // could not propagate to another device on the next pull.
    const raw = await idbGet(db, "records", "t1");
    expect(raw).toBeDefined();
    expect(raw.deleted).toBe(1);

    const outbox = await store.outbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].id).toBe("t1");
    expect(outbox[0].deleted).toBe(1);
  });
});

describe("store: clearOutbox()", () => {
  it("drains only the named ids", async () => {
    const { store } = await freshStore();
    await store.put("task", "t1", {});
    await store.put("task", "t2", {});
    await store.put("task", "t3", {});

    await store.clearOutbox(["t1", "t3"]);

    const remaining = await store.outbox();
    expect(remaining.map((r) => r.id)).toEqual(["t2"]);
  });
});

describe("store: applyRemote()", () => {
  // The count is what lets client/core/sync.js tell "a pull that changed
  // what is on screen" from "a pull that changed nothing" -- the difference
  // between refreshing the cards and re-rendering them every five minutes
  // for no reason. Counting responses instead of writes would get the LWW
  // case wrong, so the number comes from the write loop itself.
  it("reports how many rows it actually wrote, not how many it was handed", async () => {
    const { store } = await freshStore("dev-a");
    const local = await store.put("task", "keep", { title: "newer local" });
    const wire = (id, updatedAt) => ({
      id,
      type: "task",
      updated_at: updatedAt,
      device_id: "dev-b",
      deleted: 0,
      body: JSON.stringify({ title: id }),
    });

    // Two rows in, one of them older than what is already here.
    expect(await store.applyRemote([wire("fresh", 1000), wire("keep", local.updated_at - 1)])).toBe(1);
    expect(await store.applyRemote([])).toBe(0);
  });

  it("inserts a new remote row", async () => {
    const { store } = await freshStore();
    await store.applyRemote([
      {
        id: "r1",
        type: "task",
        updated_at: 1000,
        device_id: "dev-b",
        deleted: 0,
        body: JSON.stringify({ title: "remote" }),
      },
    ]);

    const row = await store.get("r1");
    expect(row.body).toEqual({ title: "remote" });
    expect(row.device_id).toBe("dev-b");
  });

  it("a newer remote row overwrites a local one", async () => {
    const { store } = await freshStore("dev-a");
    const local = await store.put("task", "r1", { title: "local" });

    await store.applyRemote([
      {
        id: "r1",
        type: "task",
        updated_at: local.updated_at + 1000,
        device_id: "dev-b",
        deleted: 0,
        body: JSON.stringify({ title: "remote" }),
      },
    ]);

    const row = await store.get("r1");
    expect(row.body).toEqual({ title: "remote" });
    expect(row.device_id).toBe("dev-b");
  });

  it("an older remote row does not overwrite a local one", async () => {
    const { store } = await freshStore("dev-a");
    const local = await store.put("task", "r1", { title: "local" });

    await store.applyRemote([
      {
        id: "r1",
        type: "task",
        updated_at: local.updated_at - 1,
        device_id: "dev-b",
        deleted: 0,
        body: JSON.stringify({ title: "remote" }),
      },
    ]);

    const row = await store.get("r1");
    expect(row.body).toEqual({ title: "local" });
    expect(row.device_id).toBe("dev-a");
  });

  it("a remote tombstone marks the local row deleted", async () => {
    const { store } = await freshStore("dev-a");
    const local = await store.put("task", "r1", { title: "local" });

    await store.applyRemote([
      { id: "r1", type: "task", updated_at: local.updated_at + 1000, device_id: "dev-b", deleted: 1 },
    ]);

    expect(await store.get("r1")).toBeUndefined();
    expect(await store.list("task")).toEqual([]);
  });

  it("does not re-queue what it just applied", async () => {
    const { store } = await freshStore();
    await store.applyRemote([
      {
        id: "r1",
        type: "task",
        updated_at: 1000,
        device_id: "dev-b",
        deleted: 0,
        body: JSON.stringify({ title: "remote" }),
      },
    ]);

    // A re-queued row here would mean every pull generates a push and two
    // devices ping-pong forever.
    expect(await store.outbox()).toEqual([]);
  });

  it("isolates a malformed body: the good row lands, the bad one is marked damaged", async () => {
    const { store } = await freshStore();

    // Must not throw -- one bad row must never blank the dashboard.
    await store.applyRemote([
      { id: "good", type: "task", updated_at: 1000, device_id: "dev-b", deleted: 0, body: JSON.stringify({ title: "ok" }) },
      { id: "bad", type: "task", updated_at: 1000, device_id: "dev-b", deleted: 0, body: "{{{" },
    ]);

    const good = await store.get("good");
    expect(good.body).toEqual({ title: "ok" });
    expect(good.damaged).toBeFalsy();

    const bad = await store.get("bad");
    expect(bad.damaged).toBe(true);
  });
});

// Found 2026-09-06: a task typed on a phone PWA and then backgrounded could
// sit unsent for a long time, because nothing pushed until the next timer
// tick or the app being reopened, and iOS suspends a backgrounded page's JS
// rather than letting a timer fire in it. onQueue is the hook wireSync()
// (client/main.js) uses to push right after a mutation instead of waiting.
describe("store: onQueue", () => {
  it("fires after put() queues", async () => {
    const db = await openDb(`test-store-${dbCounter++}`);
    const onQueue = vi.fn();
    const store = createStore({ db, deviceId: "dev-a", onQueue });

    await store.put("task", "t1", { title: "a" });

    expect(onQueue).toHaveBeenCalledTimes(1);
  });

  it("fires after remove() queues a tombstone", async () => {
    const db = await openDb(`test-store-${dbCounter++}`);
    const onQueue = vi.fn();
    const store = createStore({ db, deviceId: "dev-a", onQueue });
    await store.put("task", "t1", { title: "a" });
    onQueue.mockClear();

    await store.remove("t1");

    expect(onQueue).toHaveBeenCalledTimes(1);
  });

  it("does not fire for applyRemote -- would turn every pull into a push", async () => {
    const db = await openDb(`test-store-${dbCounter++}`);
    const onQueue = vi.fn();
    const store = createStore({ db, deviceId: "dev-a", onQueue });

    await store.applyRemote([
      { id: "r1", type: "task", updated_at: 1000, device_id: "dev-b", deleted: 0, body: "{}" },
    ]);

    expect(onQueue).not.toHaveBeenCalled();
  });
});

describe("store: meta()", () => {
  it("round-trips a value and returns undefined for an unset key", async () => {
    const { store } = await freshStore();
    await store.setMeta("cursor", 12345);
    expect(await store.meta("cursor")).toBe(12345);
    expect(await store.meta("nope")).toBeUndefined();
  });
});
