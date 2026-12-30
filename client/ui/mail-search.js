// Search results render as a flat thread list -- the same row component
// mail-threads.js's list uses -- regardless of which folder each hit's
// thread lives in.
import { relativeTime } from "./mail-threads.js";
import { withoutTrashed } from "./mail-trash.js";

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountSearch(el, { fetchImpl = fetch, query, onOpenThread }) {
  el.textContent = "";
  el.className = "ml-thread-list";
  const list = document.createElement("div");
  el.append(list);

  function onClick(event) {
    const row = event.target.closest(".ml-thread-row");
    if (row && row.dataset.id) onOpenThread(row.dataset.id);
  }
  list.addEventListener("click", onClick);

  function renderRow(thread) {
    const row = document.createElement("div");
    row.className = "ml-thread-row ml-thread-row-nocheck";
    row.dataset.id = thread.id;
    const open = document.createElement("button");
    open.type = "button";
    open.className = "ml-thread-open";
    const sender = document.createElement("span");
    sender.className = "ml-thread-sender";
    sender.textContent = thread.sender || "Unknown";
    const subject = document.createElement("span");
    subject.className = "ml-thread-subject";
    subject.textContent = thread.subject || "(no subject)";
    open.append(sender, subject);
    const time = document.createElement("span");
    time.className = "ml-thread-time";
    time.textContent = relativeTime(thread.lastMessageAt * 1000);
    row.append(open, time);
    return row;
  }

  async function refresh() {
    try {
      const requestedAt = Date.now();
      const result = await fetchJson(fetchImpl, `/api/mail/search?q=${encodeURIComponent(query)}`);
      const threads = result.threads.filter((thread) => thread.folderId === "trash"
        || withoutTrashed([{ ...thread, native: true }], requestedAt).length);
      list.textContent = "";
      if (threads.length === 0) {
        const empty = document.createElement("p");
        empty.className = "ml-note";
        empty.textContent = `No results for "${query}".`;
        list.append(empty);
        return;
      }
      for (const thread of threads) list.append(renderRow(thread));
    } catch (err) {
      console.error("search failed:", err);
      const error = document.createElement("p");
      error.className = "ml-note ml-note-bad";
      error.textContent = "Search failed.";
      list.replaceChildren(error);
    }
  }
  refresh();

  return {
    // Leaving a result returns here; only a refresh he asked for searches again.
    refresh: ({ force = false } = {}) => force ? refresh() : Promise.resolve(),
    drop(threads) {
      for (const { id } of threads) list.querySelector(`.ml-thread-row[data-id="${CSS.escape(id)}"]`)?.remove();
    },
    destroy() { list.removeEventListener("click", onClick); },
  };
}
