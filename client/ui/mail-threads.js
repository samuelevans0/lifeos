// The thread list for whichever folder is selected. One line per thread:
// subject and relative time, unread indicated by weight (matching the
// Console chassis convention Temp Mail's inbox pane already uses, not a
// new dot marker).

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountThreadList(el, { fetchImpl = fetch, folderId, onOpenThread }) {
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
    const row = document.createElement("button");
    row.type = "button";
    row.className = thread.unreadCount > 0 ? "ml-thread-row ml-thread-row-unread" : "ml-thread-row";
    row.dataset.id = thread.id;
    const subject = document.createElement("span");
    subject.className = "ml-thread-subject";
    subject.textContent = thread.subject || "(no subject)";
    const time = document.createElement("span");
    time.className = "ml-thread-time";
    time.textContent = relativeTime(thread.lastMessageAt * 1000);
    row.append(subject, time);
    return row;
  }

  async function refresh() {
    const { threads } = await fetchJson(fetchImpl, `/api/mail/threads?folder_id=${encodeURIComponent(folderId)}`);
    list.textContent = "";
    if (threads.length === 0) {
      const empty = document.createElement("p");
      empty.className = "ml-note";
      empty.textContent = "Nothing here.";
      list.append(empty);
      return;
    }
    for (const thread of threads) list.append(renderRow(thread));
  }

  refresh().catch((err) => {
    console.error("thread list failed to load:", err);
    const error = document.createElement("p");
    error.className = "ml-note ml-note-bad";
    error.textContent = "Couldn't load this folder.";
    list.replaceChildren(error);
  });

  return {
    refresh,
    destroy() { list.removeEventListener("click", onClick); },
  };
}
export function relativeTime(atMs, nowMs = Date.now()) {
  const diffSec = Math.floor((nowMs - atMs) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}
