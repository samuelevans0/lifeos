// The inbox list for whichever address is selected. Two lines per message:
// sender and time on top, subject then snippet below, with an accent dot in
// the gutter for anything unread.

export function relativeTime(atMs, nowMs = Date.now()) {
  const diffSec = Math.floor((nowMs - atMs) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

// What the rendered list actually depends on. The refresher re-fetches every
// ten seconds and almost every one of those passes returns exactly what is
// already on screen; rebuilding the list anyway threw away the reader's
// scroll position mid-message and made a still list flicker. Compare this
// first and skip the rebuild when nothing a person can see has changed.
// Relative times are in the signature via a one-minute bucket, so "5m ago"
// still ticks over without a rebuild every ten seconds.
export function inboxSignature(messages, nowMs = Date.now()) {
  return messages
    .map((m) => `${m.id}:${m.read ? 1 : 0}:${Math.floor((nowMs - m.createdAt * 1000) / 60000)}`)
    .join("|");
}

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

// The last messages seen for each address this page load, same reasoning as
// the address landing's cache: mail lives on the server, so without this an
// inbox opens empty and stays empty for a round trip, every single time.
// Keyed by address so one inbox never shows another's mail for a frame.
const lastMessages = new Map();

export function mountInboxPane(el, { fetchImpl = fetch, addressId = null, onOpenMessage } = {}) {
  el.textContent = "";
  el.className = "tm-inbox-pane";

  const list = document.createElement("div");
  list.className = "tm-list";
  el.append(list);

  // One listener for the whole list instead of one per row: rows are rebuilt
  // on every change, and re-binding a handler per row per rebuild is work
  // that buys nothing over reading the id back off the row that was hit.
  function onListClick(event) {
    const row = event.target.closest(".tm-row");
    if (row && row.dataset.id) onOpenMessage(row.dataset.id);
  }
  list.addEventListener("click", onListClick);

  function renderRow(msg) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = msg.read ? "tm-row" : "tm-row tm-row-unread";
    row.dataset.id = msg.id;

    const dot = document.createElement("span");
    dot.className = "tm-row-dot";
    dot.setAttribute("aria-hidden", "true");

    const from = document.createElement("span");
    from.className = "tm-row-from";
    from.textContent = msg.fromName || msg.fromAddr || "Unknown sender";

    const time = document.createElement("span");
    time.className = "tm-row-time";
    time.textContent = relativeTime(msg.createdAt * 1000);

    const line = document.createElement("span");
    line.className = "tm-row-line";
    const subject = document.createElement("span");
    subject.className = "tm-row-subject";
    subject.textContent = msg.subject || "(no subject)";
    line.append(subject);
    if (msg.snippet) {
      const snippet = document.createElement("span");
      snippet.className = "tm-row-snippet";
      snippet.textContent = msg.snippet;
      line.append(snippet);
    }

    row.append(dot, from, time, line);
    return row;
  }

  let signature = null;

  function paint(messages) {
    const next = inboxSignature(messages);
    if (next === signature) return;
    signature = next;

    const frag = document.createDocumentFragment();
    if (messages.length === 0) {
      const empty = document.createElement("p");
      empty.className = "tm-note";
      empty.textContent = "Nothing here yet.";
      frag.append(empty);
    } else {
      for (const msg of messages) frag.append(renderRow(msg));
    }
    list.replaceChildren(frag);
  }

  async function refresh(newAddressId = addressId) {
    // A different address is a different list; its signature must never be
    // matched against the previous address's.
    if (newAddressId !== addressId) signature = null;
    addressId = newAddressId;
    const query = addressId ? `?address_id=${encodeURIComponent(addressId)}` : "";
    const { messages } = await fetchJson(fetchImpl, `/api/tempmail/inbox${query}`);
    lastMessages.set(addressId, messages);
    paint(messages);
  }

  // Last time's mail for this address goes up immediately; the fetch below
  // reconciles it. Only an inbox that has genuinely never been opened this
  // page load shows the loading line.
  const cached = lastMessages.get(addressId);
  if (cached) {
    paint(cached);
  } else {
    const loading = document.createElement("p");
    loading.className = "tm-note";
    loading.textContent = "Loading inbox…";
    list.append(loading);
  }

  refresh().catch((err) => {
    signature = null;
    if (!lastMessages.has(addressId)) {
      const error = document.createElement("p");
      error.className = "tm-note tm-note-bad";
      error.textContent = "Couldn't load the inbox. Reload to try again.";
      list.replaceChildren(error);
    }
    console.error("inbox pane failed to load:", err);
  });

  return {
    refresh,
    destroy() { list.removeEventListener("click", onListClick); },
  };
}
