import { EMAIL_FRAME_SANDBOX } from "./email-frame.js";
import { rememberThread } from "./mail-thread.js";

// Fetches the conversations on screen before they are tapped, so opening one
// needs no request. Held in memory only, until Mail closes. Nothing is marked
// read, and no email image loads, until the message is really opened.
export function mailPreloader(fetchImpl, recent) {
  const rows = new WeakMap();
  const pending = new Map();
  const active = new Set();
  const stamps = new Map();
  const controller = new AbortController();
  let warmed = false;
  const keyOf = (row) => row.native ? row.id : JSON.stringify([row.accountId, row.id]);

  // Loads the empty mail frame once so later ones come from the browser cache.
  function warm(src) {
    if (warmed) return;
    warmed = true;
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.sandbox = EMAIL_FRAME_SANDBOX;
    frame.addEventListener("load", () => frame.remove(), { once: true });
    frame.src = src;
    document.body.append(frame);
  }

  async function prepare(key, row, stamp) {
    const previous = recent.get(key);
    const id = encodeURIComponent(row.id);
    const path = row.native ? `/api/mail/threads/${id}?preview=1`
      : `/api/mail/accounts/${encodeURIComponent(row.accountId)}/thread?id=${id}&preview=1`;
    const response = await fetchImpl(path, { signal: controller.signal, priority: "low" });
    if (!response.ok) return;
    const result = await response.json();
    // Opened meanwhile: what the open message loaded is newer than this.
    if (!result.messages?.length || controller.signal.aborted || recent.get(key) !== previous) return;
    rememberThread(recent, key, result);
    stamps.set(key, stamp);
    for (const old of stamps.keys()) if (!recent.has(old)) stamps.delete(old);
    if (result.body) warm(result.body.frame);
  }

  function pump() {
    while (!controller.signal.aborted && active.size < 3 && pending.size) {
      const [element, row] = pending.entries().next().value;
      pending.delete(element);
      const key = keyOf(row);
      const stamp = JSON.stringify([row.lastMessageAt, row.messageCount]);
      if (active.has(key) || (recent.has(key) && stamps.get(key) === stamp)) continue;
      active.add(key);
      prepare(key, row, stamp).catch(() => {}).finally(() => {
        active.delete(key);
        pump();
      });
    }
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) pending.set(entry.target, rows.get(entry.target));
      else pending.delete(entry.target);
    }
    pump();
  });
  function reset() {
    observer.disconnect();
    pending.clear();
  }
  return {
    watch(element, row) { rows.set(element, row); observer.observe(element); },
    reset,
    destroy() {
      reset();
      controller.abort();
      recent.clear();
    },
  };
}
