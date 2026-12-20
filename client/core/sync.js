// Reconciles IndexedDB (the local source of truth) with the server: drains
// the outbox upward and pulls remote changes down. Called on load, on
// focus, and on a timer by the app shell (Task 12) -- this module only
// knows how to run one cycle and how to schedule itself.

// onApplied(count) fires once per pull cycle, and only when that cycle
// actually wrote rows to IndexedDB. It exists because "the data arrived" and
// "the screen knows about it" were two different facts with nothing joining
// them: the Habits and Tasks cards mount from IndexedDB once, synchronously,
// at shell paint (client/main.js), and their internal refresh() closures fire
// only after a LOCAL user mutation. On a device whose IndexedDB is empty but
// whose server has data -- a fresh PWA install, a new browser, cleared site
// data -- the cards painted empty, the pull wrote every row, onStatus("idle")
// rendered "Synced" above them, and nothing re-read. An empty dashboard
// claiming to be synced reads as data loss.
//
// Deliberately not fired on every poll: the engine wakes on a five-minute
// timer, on window focus, and on every visibilitychange, and re-rendering
// both cards on each of those for a page of nothing would be its own bug.
// "Wrote rows" means store.applyRemote's own count, not body.rows.length --
// a page of rows that all lose the LWW comparison to newer local edits
// changes nothing on screen and reports nothing here.
export function createSync({
  store,
  fetchImpl = fetch,
  onStatus = () => {},
  onApplied = () => {},
  batchSize = 100,
}) {
  let timer = null;
  let running = false;
  let wakePending = false;

  function stop() {
    wakePending = false;
    if (timer) clearInterval(timer);
    timer = null;
  }

  async function push() {
    const queued = await store.outbox();
    if (queued.length === 0) return;

    for (let i = 0; i < queued.length; i += batchSize) {
      const batch = queued.slice(i, i + batchSize);
      const res = await fetchImpl("/api/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ rows: batch }),
      });
      if (!res.ok) throw new Error(`sync push failed: ${res.status}`);
      await res.json();

      // Clear rejected rows as well as applied ones: a rejection means the
      // server already holds a newer version, so a retry can never win.
      await store.clearOutbox(batch.map((r) => r.id), batch);
    }
  }

  async function pull() {
    let cursor = (await store.meta("cursor")) || 0;
    // Compound cursor: (updated_at, id). A bare updated_at cursor silently
    // drops rows whenever more rows share the last page's updated_at than
    // fit under `limit` -- advancing to that timestamp alone excludes every
    // one of them, permanently, with no error (a backup restore stamping
    // hundreds of rows with the same Date.now(), or any first sync past 100
    // records, both do this in the ordinary course of using the app). Kept
    // as a SEPARATE meta key from "cursor" (rather than folding into one
    // object) so an already-synced device's plain numeric cursor keeps
    // working unchanged the first time it runs this code -- cursorId simply
    // starts absent, and the first request omits sinceId exactly like
    // before.
    let cursorId = (await store.meta("cursorId")) || "";
    let applied = 0;

    for (;;) {
      const params = new URLSearchParams({ since: String(cursor), limit: String(batchSize) });
      if (cursorId) params.set("sinceId", cursorId);
      const res = await fetchImpl(`/api/sync?${params.toString()}`);
      if (!res.ok) throw new Error(`sync pull failed: ${res.status}`);
      const body = await res.json();

      if (body.rows.length > 0) {
        applied += await store.applyRemote(body.rows);
        const last = body.rows[body.rows.length - 1];
        cursor = last.updated_at;
        cursorId = last.id;
        await store.setMeta("cursor", cursor);
        await store.setMeta("cursorId", cursorId);
      }
      if (!body.more || body.rows.length === 0) break;
    }

    // After the whole cycle, not per page: a first sync that pages through
    // 400 rows is one thing that happened to the user's data, and should
    // cost one re-render of each card rather than four.
    if (applied > 0) onApplied(applied);
  }

  async function runOnce() {
    if (running) return;
    running = true;
    onStatus("syncing");
    try {
      await push();
      await pull();
      onStatus("idle");
    } catch (err) {
      // A TypeError from fetch means the network is gone, not that the server
      // is broken. Showing "error" for a subway tunnel is a lie.
      onStatus(err instanceof TypeError ? "offline" : "error");
    } finally {
      running = false;
      if (wakePending) {
        wakePending = false;
        await runOnce();
      }
    }
  }

  return {
    push,
    pull,
    runOnce,
    wake() {
      if (running) wakePending = true;
      else return runOnce();
    },
    stop,
    start(intervalMs = 5 * 60 * 1000) {
      stop();
      timer = setInterval(runOnce, intervalMs);
      return runOnce();
    },
  };
}
