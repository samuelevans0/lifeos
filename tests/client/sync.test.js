import { describe, it, expect, vi } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createSync } from "../../client/core/sync.js";

// Each test opens its own, uniquely-named database so fake-indexeddb state
// from one test can never leak into another. Same pattern as store.test.js.
let dbCounter = 0;
async function freshStore(deviceId = "dev-a") {
  const db = await openDb(`test-sync-${dbCounter++}`);
  let t = 1_700_000_000_000;
  const now = () => t++;
  return createStore({ db, deviceId, now });
}

// A vi.fn() fake keyed on "METHOD /path" (query string stripped from the
// key, since pull's cursor varies the query on every call). A route may be
// a fixed response object, or a function(url, init) for responses that vary
// per call (pagination) or that need to throw (offline / server error).
function fakeFetch(routes) {
  return vi.fn(async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const path = String(url).split("?")[0];
    const key = `${method} ${path}`;
    const route = routes[key];
    if (!route) throw new Error(`fakeFetch: no route registered for "${key}"`);
    return typeof route === "function" ? route(url, init) : route;
  });
}

const ok = (body, status = 200) => ({ ok: true, status, json: async () => body });
const serverError = (status = 500, body = { error: "boom" }) => ({ ok: false, status, json: async () => body });

const wireRow = (id, updatedAt, overrides = {}) => ({
  id,
  type: "task",
  updated_at: updatedAt,
  device_id: "dev-remote",
  deleted: 0,
  body: JSON.stringify({ n: updatedAt }),
  ...overrides,
});

describe("sync: push", () => {
  it("keeps edits made to the same key during an upload", async () => {
    const store = await freshStore();
    await store.put("task", "a", { title: "first" });
    const sync = createSync({ store, fetchImpl: async () => {
      await store.put("task", "a", { title: "second" });
      return ok({ applied: 1, rejected: [] });
    } });
    await sync.push();
    const pending = await store.outbox();
    expect(pending).toHaveLength(1);
    expect(JSON.parse(pending[0].body).title).toBe("second");
  });

  it("sends the outbox and clears what was applied", async () => {
    const store = await freshStore();
    await store.put("task", "t1", { title: "a" });
    await store.put("task", "t2", { title: "b" });
    const queuedBefore = await store.outbox();

    const fetchImpl = fakeFetch({
      "POST /api/sync": ok({ applied: 2, rejected: [] }),
    });
    const sync = createSync({ store, fetchImpl });

    await sync.push();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("/api/sync");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ rows: queuedBefore });

    expect(await store.outbox()).toEqual([]);
  });

  it("clears a rejected row too, since the server holds the winner and retrying can never win", async () => {
    const store = await freshStore();
    await store.put("task", "keep", { title: "a" });
    await store.put("task", "lose", { title: "b" });

    const fetchImpl = fakeFetch({
      // The server reports "lose" as rejected -- some newer write already
      // won on the server -- but push() must still drop it from the
      // outbox, or it would retry a losing write forever.
      "POST /api/sync": ok({ applied: 1, rejected: [{ id: "lose", updated_at: 999999 }] }),
    });
    const sync = createSync({ store, fetchImpl });

    await sync.push();

    const remaining = await store.outbox();
    expect(remaining).toEqual([]);
  });

  it("keeps the outbox when the request throws", async () => {
    const store = await freshStore();
    await store.put("task", "t1", { title: "a" });
    const queuedBefore = await store.outbox();

    const fetchImpl = fakeFetch({
      "POST /api/sync": () => {
        throw new Error("connection reset");
      },
    });
    const sync = createSync({ store, fetchImpl });

    await expect(sync.push()).rejects.toThrow("connection reset");

    // The rows are still pending -- they must survive to the next attempt.
    expect(await store.outbox()).toEqual(queuedBefore);
  });

  it("does nothing when the outbox is empty", async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({});
    const sync = createSync({ store, fetchImpl });

    await sync.push();

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("chunks 250 queued rows into three requests at batchSize: 100", async () => {
    const store = await freshStore();
    for (let i = 0; i < 250; i++) {
      await store.put("task", `t${i}`, { n: i });
    }
    expect(await store.outbox()).toHaveLength(250);

    const fetchImpl = fakeFetch({
      "POST /api/sync": ok({ applied: 100, rejected: [] }),
    });
    const sync = createSync({ store, fetchImpl, batchSize: 100 });

    await sync.push();

    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const batchSizes = fetchImpl.mock.calls.map(([, init]) => JSON.parse(init.body).rows.length);
    expect(batchSizes).toEqual([100, 100, 50]);

    expect(await store.outbox()).toEqual([]);
  });
});

describe("sync: pull", () => {
  it("advances the cursor to the newest row seen", async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": ok({ rows: [wireRow("r1", 1000), wireRow("r2", 2000)], more: false }),
    });
    const sync = createSync({ store, fetchImpl });

    await sync.pull();

    expect(await store.meta("cursor")).toBe(2000);
  });

  it("follows pagination until more is false", async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": (url) => {
        const since = new URL(url, "http://local").searchParams.get("since");
        if (since === "0") {
          return ok({ rows: [wireRow("p1", 500), wireRow("p2", 600)], more: true });
        }
        if (since === "600") {
          return ok({ rows: [wireRow("p3", 700)], more: false });
        }
        throw new Error(`unexpected since=${since}`);
      },
    });
    const sync = createSync({ store, fetchImpl });

    await sync.pull();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await store.meta("cursor")).toBe(700);
    expect(await store.get("p1")).toBeDefined();
    expect(await store.get("p2")).toBeDefined();
    expect(await store.get("p3")).toBeDefined();
  });

  // Review finding (final whole-branch review, item 2 -- CRITICAL): the
  // pre-fix cursor was the bare updated_at of the last row on a page. If
  // MORE rows share that exact timestamp than fit on one page (a backup
  // restore stamps every restored row with the same Date.now() via
  // store.put, or any first full sync past 100 records does this in the
  // ordinary course of using the app), advancing the cursor to that bare
  // timestamp excludes every one of them on the next request -- forever,
  // silently, with no symptom. This constructs exactly that shape: three
  // rows tied at updated_at: 1000, with only two fitting per page
  // (batchSize: 2). Confirmed RED before the fix: the pre-fix client's
  // second request carried no id tie-break at all (just since=1000), which
  // matches neither route registered below, so fakeFetch throws "no route
  // registered" and the test fails outright -- the fixed client must send
  // since=1000&sinceId=b to reach row "c".
  it("does not drop rows sharing the page-boundary updated_at (compound cursor)", async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": (url) => {
        const params = new URL(url, "http://local").searchParams;
        const since = params.get("since");
        const sinceId = params.get("sinceId");
        if (since === "0" && !sinceId) {
          // Two of the three rows tied at updated_at: 1000 -- exactly a
          // full page, with a third row of the same timestamp still to come.
          return ok({ rows: [wireRow("a", 1000), wireRow("b", 1000)], more: true });
        }
        if (since === "1000" && sinceId === "b") {
          return ok({ rows: [wireRow("c", 1000)], more: false });
        }
        throw new Error(`unexpected query: since=${since} sinceId=${sinceId}`);
      },
    });
    const sync = createSync({ store, fetchImpl, batchSize: 2 });

    await sync.pull();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await store.get("a")).toBeDefined();
    expect(await store.get("b")).toBeDefined();
    // The row the bare-timestamp cursor used to lose permanently.
    expect(await store.get("c")).toBeDefined();
  });

  it("starts from cursor 0 on a first run", async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": ok({ rows: [], more: false }),
    });
    const sync = createSync({ store, fetchImpl, batchSize: 100 });

    await sync.pull();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe("/api/sync?since=0&limit=100");
  });

  it("does not move the cursor when the page is empty", async () => {
    const store = await freshStore();
    await store.setMeta("cursor", 4242);

    const fetchImpl = fakeFetch({
      // A server that (wrongly) claims more:true alongside an empty page
      // must still not be looped on forever, and must not move the cursor.
      "GET /api/sync": ok({ rows: [], more: true }),
    });
    const sync = createSync({ store, fetchImpl });

    await sync.pull();

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await store.meta("cursor")).toBe(4242);
  });
});

// Item 3 of this round. createSync exposed only onStatus, so a pull that
// landed rows had no way to tell anyone. The Habits and Tasks cards mount
// from IndexedDB once, synchronously, at shell paint and only re-render
// after a LOCAL mutation -- so on a device whose IndexedDB is empty but
// whose server has data (a fresh PWA install, a new browser, cleared site
// data) the cards painted empty, the pull wrote every row, onStatus("idle")
// rendered "Synced", and nothing re-read. An empty dashboard with "Synced"
// written above it, until the app was reopened.
describe("sync: onApplied", () => {
  it("fires with the row count when a pull actually writes rows", async () => {
    const store = await freshStore();
    const onApplied = vi.fn();
    const fetchImpl = fakeFetch({
      "GET /api/sync": ok({ rows: [wireRow("r1", 1000), wireRow("r2", 2000)], more: false }),
    });
    const sync = createSync({ store, fetchImpl, onApplied });

    await sync.pull();

    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onApplied).toHaveBeenCalledWith(2);
  });

  // The reason this is "applied" and not "polled": the engine wakes on a
  // 5-minute timer, on focus, and on every visibilitychange. Firing on
  // every one of those would re-render both cards constantly for nothing.
  it("does not fire when the pull returns no rows", async () => {
    const store = await freshStore();
    const onApplied = vi.fn();
    const fetchImpl = fakeFetch({
      "GET /api/sync": ok({ rows: [], more: false }),
    });
    const sync = createSync({ store, fetchImpl, onApplied });

    await sync.pull();

    expect(onApplied).not.toHaveBeenCalled();
  });

  // "Wrote rows" means the store wrote them, not that the server sent them.
  // A row the local device already has a newer version of is dropped by
  // applyRemote's LWW gate, and a page of nothing but those changes nothing
  // on screen -- so it must not claim it did.
  it("does not fire when every returned row loses the LWW comparison", async () => {
    const store = await freshStore();
    await store.put("task", "t1", { title: "newer local edit" });
    const onApplied = vi.fn();
    const fetchImpl = fakeFetch({
      // updated_at 1000 is far older than freshStore's clock, so incomingWins
      // is false and applyRemote skips it.
      "GET /api/sync": ok({ rows: [wireRow("t1", 1000)], more: false }),
    });
    const sync = createSync({ store, fetchImpl, onApplied });

    await sync.pull();

    expect(onApplied).not.toHaveBeenCalled();
    expect((await store.get("t1")).body.title).toBe("newer local edit");
  });

  it("fires once per pull cycle, not once per page", async () => {
    const store = await freshStore();
    const onApplied = vi.fn();
    const fetchImpl = fakeFetch({
      "GET /api/sync": (url) => {
        const since = new URL(url, "http://local").searchParams.get("since");
        if (since === "0") return ok({ rows: [wireRow("p1", 500), wireRow("p2", 600)], more: true });
        return ok({ rows: [wireRow("p3", 700)], more: false });
      },
    });
    const sync = createSync({ store, fetchImpl, batchSize: 2, onApplied });

    await sync.pull();

    // Three rows across two pages -- one signal, one re-render.
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(onApplied).toHaveBeenCalledWith(3);
  });
});

describe("sync: status", () => {
  it('reports "offline" (not "error") when fetch throws a TypeError', async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const onStatus = vi.fn();
    const sync = createSync({ store, fetchImpl, onStatus });

    await sync.runOnce();

    expect(onStatus.mock.calls.map((c) => c[0])).toEqual(["syncing", "offline"]);
  });

  it('reports "error" on a 500', async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": serverError(500),
    });
    const onStatus = vi.fn();
    const sync = createSync({ store, fetchImpl, onStatus });

    await sync.runOnce();

    expect(onStatus.mock.calls.map((c) => c[0])).toEqual(["syncing", "error"]);
  });

  it('ends "idle" on success', async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": ok({ rows: [], more: false }),
    });
    const onStatus = vi.fn();
    const sync = createSync({ store, fetchImpl, onStatus });

    await sync.runOnce();

    expect(onStatus.mock.calls.map((c) => c[0])).toEqual(["syncing", "idle"]);
  });
});

// Beyond the brief's twelve enumerated cases: the self-review checklist also
// requires confirming that runOnce() cannot run twice concurrently and that
// start() returns the first run rather than only scheduling it. Both are
// easy to verify directly, so they get real tests rather than an eyeballed
// read of the code.
describe("sync: runOnce concurrency guard and start()", () => {
  it("a second concurrent runOnce() is a no-op while one is in flight", async () => {
    const store = await freshStore();

    let releasePull;
    const gate = new Promise((resolve) => {
      releasePull = resolve;
    });
    const fetchImpl = fakeFetch({
      "GET /api/sync": async () => {
        await gate;
        return ok({ rows: [], more: false });
      },
    });
    const onStatus = vi.fn();
    const sync = createSync({ store, fetchImpl, onStatus });

    const first = sync.runOnce();
    const second = sync.runOnce();
    releasePull();
    await Promise.all([first, second]);

    // Only one in-flight GET, and only one "syncing" -> "idle" cycle: the
    // second call returned early instead of racing the first.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onStatus.mock.calls.map((c) => c[0])).toEqual(["syncing", "idle"]);
  });

  it("start() returns the first run, not just a scheduling handle", async () => {
    const store = await freshStore();
    const fetchImpl = fakeFetch({
      "GET /api/sync": ok({ rows: [], more: false }),
    });
    const onStatus = vi.fn();
    const sync = createSync({ store, fetchImpl, onStatus });

    const result = sync.start(60_000);
    expect(result).toBeInstanceOf(Promise);
    await result;

    // The awaited return value is the completed first run, not undefined.
    expect(onStatus.mock.calls.map((c) => c[0])).toEqual(["syncing", "idle"]);

    sync.stop();
  });
});

it("retries a pending offline push once when connectivity returns mid-request", async () => {
  const store = await freshStore();
  await store.put("task", "offline", { title: "queued" });
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const post = vi.fn().mockImplementationOnce(() => {
    started.resolve();
    return pending.promise;
  }).mockResolvedValue(ok({ applied: 1, rejected: [] }));
  const sync = createSync({ store, fetchImpl: fakeFetch({
    "POST /api/sync": post,
    "GET /api/sync": ok({ rows: [], more: false }),
  }) });
  const first = sync.runOnce();
  await started.promise;
  sync.wake();
  sync.wake();
  pending.reject(new TypeError("offline"));
  await first;
  expect(post).toHaveBeenCalledTimes(2);
  expect(await store.outbox()).toEqual([]);
});
