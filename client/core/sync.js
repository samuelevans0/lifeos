// Reconciles IndexedDB (the local source of truth) with the server: drains
// the outbox upward and pulls remote changes down. Called on load, on
// focus, and on a timer by the app shell (Task 12) -- this module only
// knows how to run one cycle and how to schedule itself.

export function createSync({ store, fetchImpl = fetch, onStatus = () => {}, batchSize = 100 }) {
  let timer = null;
  let running = false;

  function stop() {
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
      await store.clearOutbox(batch.map((r) => r.id));
    }
  }

  async function pull() {
    let cursor = (await store.meta("cursor")) || 0;

    for (;;) {
      const res = await fetchImpl(`/api/sync?since=${cursor}&limit=${batchSize}`);
      if (!res.ok) throw new Error(`sync pull failed: ${res.status}`);
      const body = await res.json();

      if (body.rows.length > 0) {
        await store.applyRemote(body.rows);
        cursor = body.rows[body.rows.length - 1].updated_at;
        await store.setMeta("cursor", cursor);
      }
      if (!body.more || body.rows.length === 0) break;
    }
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
    }
  }

  return {
    push,
    pull,
    runOnce,
    stop,
    start(intervalMs = 5 * 60 * 1000) {
      stop();
      timer = setInterval(runOnce, intervalMs);
      return runOnce();
    },
  };
}
