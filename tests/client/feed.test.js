// The client half of the subscribed feed. The offline cases are the point:
// a local-first app that shows an empty calendar the moment the network
// drops has the same shape as the "empty dashboard labelled Synced" bug.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createFeedClient, FEED_CACHE_KEY } from "../../client/core/feed.js";

let dbCounter = 0;
async function freshStore() {
  const db = await openDb(`test-feed-${dbCounter++}`);
  return createStore({ db, deviceId: "dev-a" });
}

const FEED = {
  id: "f1", label: "Phone", url: "https://x.test/a.ics",
  events: [{ uid: "u1", title: "Dentist", date: "2026-08-22", allDay: true }],
  eventCount: 1, skipped: 0, unsupported: [],
  lastAttemptAt: 100, lastSuccessAt: 100, lastError: null,
};

const ok = (payload) => async () => new Response(JSON.stringify(payload), {
  status: 200, headers: { "content-type": "application/json" },
});

describe("createFeedClient", () => {
  it("returns a null feed before anything is cached or fetched", async () => {
    const store = await freshStore();
    const client = createFeedClient({ store, fetchImpl: ok({ feed: null }) });
    expect(await client.cached()).toEqual({ feed: null, offline: false });
  });

  it("load() fetches and caches", async () => {
    const store = await freshStore();
    const client = createFeedClient({ store, fetchImpl: ok({ feed: FEED }) });

    const got = await client.load();
    expect(got.feed.events[0].title).toBe("Dentist");
    expect(got.offline).toBe(false);

    const cached = await store.meta(FEED_CACHE_KEY);
    expect(cached.feed.eventCount).toBe(1);
  });

  it("cached() reads the last good response without touching the network", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();

    let called = false;
    const client = createFeedClient({
      store,
      fetchImpl: async () => { called = true; return new Response("{}"); },
    });
    const got = await client.cached();
    expect(called).toBe(false);
    expect(got.feed.events[0].title).toBe("Dentist");
  });

  it("falls back to the cache and flags offline when the fetch throws", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();

    const client = createFeedClient({
      store,
      fetchImpl: async () => { throw new TypeError("Failed to fetch"); },
    });
    const got = await client.load();
    expect(got.offline).toBe(true);
    expect(got.feed.events[0].title).toBe("Dentist");
  });

  it("falls back to the cache on a non-ok response too", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();
    const client = createFeedClient({
      store, fetchImpl: async () => new Response("nope", { status: 500 }),
    });
    const got = await client.load();
    expect(got.offline).toBe(true);
    expect(got.feed.eventCount).toBe(1);
  });

  it("clears the cache when the server says there is no feed", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();
    await createFeedClient({ store, fetchImpl: ok({ feed: null }) }).load();
    expect((await store.meta(FEED_CACHE_KEY)).feed).toBeNull();
  });

  it("forceRefresh posts first, then caches what comes back", async () => {
    const store = await freshStore();
    const seen = [];
    const client = createFeedClient({
      store,
      fetchImpl: async (url, init) => {
        seen.push(`${(init && init.method) || "GET"} ${url}`);
        return new Response(JSON.stringify({ status: "updated", feed: FEED }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      },
    });

    const got = await client.forceRefresh();
    expect(seen).toEqual(["POST /api/calendar-feed/refresh"]);
    expect(got.feed.eventCount).toBe(1);
    expect((await store.meta(FEED_CACHE_KEY)).feed.eventCount).toBe(1);
  });

  it("survives a cache entry that is not the shape it expects", async () => {
    const store = await freshStore();
    await store.setMeta(FEED_CACHE_KEY, "garbage");
    const client = createFeedClient({ store, fetchImpl: async () => { throw new Error("down"); } });
    expect(await client.cached()).toEqual({ feed: null, offline: false });
  });

  // The cache must never become a second source of truth for records. It
  // holds someone else's calendar, which is exactly what must not ride his
  // sync, his backups or his export.
  it("writes nothing to the records store", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();
    expect(await store.list("event")).toEqual([]);
    expect(await store.outbox()).toEqual([]);
  });
});
