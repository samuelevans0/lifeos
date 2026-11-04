// The client half of the subscribed feed. Feed events are NOT records: they
// are derived, they are not his, and they are re-derivable, so putting them
// in `records` would push someone else's calendar through his sync, his
// backups and his export.
//
// They are cached in `meta` rather than a new object store deliberately.
// idb.js opens the database at version 1; adding a store means version 2, and
// an upgrade fires `blocked` while another tab of an installed PWA still
// holds the database open. A cache does not justify that risk.

export const FEED_CACHE_KEY = "feed_cache";

function unwrap(entry) {
  // store.meta() returns the stored value. Anything that is not the shape we
  // wrote is treated as absent -- the next successful load overwrites it.
  if (!entry || typeof entry !== "object" || !("feed" in entry)) return null;
  return entry;
}

export function createFeedClient({ store, fetchImpl = fetch }) {
  async function readCache() {
    return unwrap(await store.meta(FEED_CACHE_KEY));
  }

  async function writeCache(feed) {
    await store.setMeta(FEED_CACHE_KEY, { feed, cachedAt: Date.now() });
  }

  async function fromServer(request) {
    const cache = await readCache();
    try {
      const res = await request();
      if (!res.ok) return { feed: cache ? cache.feed : null, offline: true };
      const body = await res.json();
      const feed = body.feed ?? null;
      await writeCache(feed);
      return { feed, offline: false };
    } catch {
      // Offline, or the server is unreachable. Show the last good calendar
      // rather than an empty month -- and SAY it is stale, which is what the
      // offline flag is for.
      return { feed: cache ? cache.feed : null, offline: true };
    }
  }

  return {
    async cached() {
      const cache = await readCache();
      return { feed: cache ? cache.feed : null, offline: false };
    },

    load: () => fromServer(() => fetchImpl("/api/calendar-feed")),

    forceRefresh: () => fromServer(() => fetchImpl("/api/calendar-feed/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })),
  };
}
