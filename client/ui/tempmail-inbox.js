// The inbox pane for whichever address is selected (or every address, when
// none is). Sender/subject/snippet/relative-time rows; unread indicated by
// font weight, matching the Console chassis's status language rather than
// inventing a fourth marker.

export function relativeTime(atMs, nowMs = Date.now()) {
  const diffSec = Math.floor((nowMs - atMs) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountInboxPane(el, { fetchImpl = fetch, addressId = null, onOpenMessage } = {}) {
  el.textContent = "";
  el.className = "tm-inbox-pane";

  const list = document.createElement("div");
  list.className = "tm-inbox-list";
  el.append(list);

  function renderRow(msg) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "tm-inbox-row";
    if (!msg.read) row.classList.add("tm-inbox-row-unread");

    const sender = document.createElement("span");
    sender.className = "tm-inbox-sender";
    sender.textContent = msg.fromName || msg.fromAddr || "Unknown sender";

    const subject = document.createElement("span");
    subject.className = "tm-inbox-subject";
    subject.textContent = msg.subject || "(no subject)";

    const snippet = document.createElement("span");
    snippet.className = "tm-inbox-snippet";
    snippet.textContent = msg.snippet || "";

    const time = document.createElement("span");
    time.className = "tm-inbox-time";
    time.textContent = relativeTime(msg.createdAt * 1000);

    row.append(sender, subject, snippet, time);
    row.addEventListener("click", () => onOpenMessage(msg.id));
    return row;
  }

  async function refresh(newAddressId = addressId) {
    addressId = newAddressId;
    const query = addressId ? `?address_id=${encodeURIComponent(addressId)}` : "";
    const { messages } = await fetchJson(fetchImpl, `/api/tempmail/inbox${query}`);
    list.textContent = "";
    if (messages.length === 0) {
      const empty = document.createElement("p");
      empty.className = "tm-inbox-empty";
      empty.textContent = "Nothing here yet.";
      list.append(empty);
    } else {
      for (const msg of messages) list.append(renderRow(msg));
    }
  }

  refresh().catch((err) => {
    list.textContent = "";
    const error = document.createElement("p");
    error.className = "tm-inbox-error";
    error.textContent = "Couldn't load the inbox. Reload to try again.";
    list.append(error);
    console.error("inbox pane failed to load:", err);
  });

  return { refresh, destroy() {} };
}
