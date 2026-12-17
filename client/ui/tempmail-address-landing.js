import { addressDisplayName, expiryProgress, formatExpiry, sortAddressesNewestFirst } from "./tempmail-addresses.js";

async function fetchJson(fetchImpl, path) {
  const res = await fetchImpl(path);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

// The last address list this page load saw, kept after the overlay closes.
// Opening Temp Mail used to paint an empty panel and hold it there for a
// whole network round trip -- the addresses live on the server, so there was
// nothing local to show. There is now: whatever was on screen last time. It
// paints immediately and the fetch reconciles it a moment later, and the
// signature check means an unchanged list is never repainted at all.
//
// Deliberately module scope, not the store or localStorage: this is a render
// shortcut for the current page load, not a second copy of the truth, and it
// dies with the tab the way a cache should.
let lastAddresses = null;

// Started from the dock the moment the tile is pressed, before the overlay
// mounts. The head start is the press-to-release time plus the mount, which
// is a useful slice of a round trip on a phone.
let inFlight = null;
export function prefetchAddresses(fetchImpl = fetch) {
  if (!inFlight) {
    inFlight = fetchJson(fetchImpl, "/api/tempmail/addresses")
      .catch(() => null)
      .finally(() => { inFlight = null; });
  }
  return inFlight;
}

// Same reasoning as the inbox list's signature (tempmail-inbox.js): the
// ten-second poll returns an unchanged list nearly every time, and rebuilding
// it anyway made a still screen flicker. The burn bar is bucketed to a
// percent so it advances visibly without forcing a rebuild every pass.
export function addressSignature(addresses, nowSec = Math.floor(Date.now() / 1000)) {
  return addresses
    .map((a) => {
      const left = expiryProgress(a, nowSec);
      return [
        a.id, a.label || "", a.unreadCount || 0,
        formatExpiry(a.expiresAt, nowSec).text,
        left == null ? "-" : Math.round(left * 100),
      ].join(":");
    })
    .join("|");
}

// The first Temp Mail screen is deliberately just a choice of addresses.
// Mail belongs to an address, so showing every inbox beside the list created
// a cramped interface and made the actual navigation unclear.
export function mountAddressLanding(el, { fetchImpl = fetch, onSelect, onCreate } = {}) {
  el.textContent = "";
  el.className = "tm-landing";

  const intro = document.createElement("div");
  intro.className = "tm-landing-head";
  const headings = document.createElement("div");
  const heading = document.createElement("h2");
  heading.className = "tm-h2";
  heading.textContent = "Your addresses";
  headings.append(heading);
  const createButton = document.createElement("button");
  createButton.type = "button";
  createButton.className = "tm-btn tm-btn-primary";
  createButton.textContent = "New address";
  createButton.addEventListener("click", onCreate);
  intro.append(headings, createButton);

  const list = document.createElement("div");
  list.className = "tm-list tm-list-addresses";
  const error = document.createElement("p");
  error.className = "tm-note tm-note-bad";
  el.append(intro, list, error);

  let rendered = [];
  function onListClick(event) {
    const card = event.target.closest(".tm-addr");
    if (!card) return;
    const addr = rendered.find((a) => a.id === card.dataset.id);
    if (addr) onSelect(addr);
  }
  list.addEventListener("click", onListClick);

  function card(addr, nowSec) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = addr.unreadCount ? "tm-addr tm-addr-unread" : "tm-addr";
    button.dataset.id = addr.id;

    const name = document.createElement("span");
    name.className = "tm-addr-name";
    name.textContent = addressDisplayName(addr);

    const email = document.createElement("span");
    email.className = "tm-addr-email";
    email.textContent = addr.email || `${addr.localPart}@374585.xyz`;

    const meta = document.createElement("span");
    meta.className = "tm-addr-meta";
    if (addr.unreadCount) {
      const unread = document.createElement("span");
      unread.className = "tm-addr-unread-count";
      unread.textContent = `${addr.unreadCount} new`;
      meta.append(unread);
    }
    const expiry = formatExpiry(addr.expiresAt, nowSec);
    const expiryText = document.createElement("span");
    expiryText.className = expiry.urgent ? "tm-addr-expiry tm-urgent" : "tm-addr-expiry";
    expiryText.textContent = expiry.text;
    meta.append(expiryText);

    button.append(name, email, meta);

    // The burn bar. An address here exists to be thrown away, and how much
    // life it has left is the one thing about it worth seeing without
    // reading: the fill drains left to right over the address's whole span.
    // An address with no end date has no proportion to draw, so it gets no
    // bar at all -- an empty track along the bottom edge is indistinguishable
    // from a border, which says something this card does not mean.
    const left = expiryProgress(addr, nowSec);
    if (left != null) {
      const burn = document.createElement("span");
      burn.className = "tm-burn";
      const fill = document.createElement("span");
      fill.className = expiry.urgent ? "tm-burn-fill tm-burn-fill-urgent" : "tm-burn-fill";
      fill.style.width = `${(left * 100).toFixed(1)}%`;
      burn.append(fill);
      button.append(burn);
    }
    return button;
  }

  let signature = null;

  function paint(sorted) {
    const nowSec = Math.floor(Date.now() / 1000);
    const next = addressSignature(sorted, nowSec);
    rendered = sorted;
    if (next === signature) return;
    signature = next;

    const frag = document.createDocumentFragment();
    if (!sorted.length) {
      const empty = document.createElement("p");
      empty.className = "tm-note";
      empty.textContent = "No addresses yet.";
      frag.append(empty);
    } else {
      for (const address of sorted) frag.append(card(address, nowSec));
    }
    list.replaceChildren(frag);
  }

  // A prefetch started at the dock, if the pointer went near the tile before
  // this mounted. It answers the FIRST refresh only. Every later one -- the
  // ten-second poll, the refresh after creating or deleting an address -- has
  // to go to the server itself: those run precisely when something just
  // changed, and a request that was already in flight before the change
  // cannot know about it.
  let pending = inFlight;

  async function refresh() {
    const reuse = pending;
    pending = null;
    const body = (reuse && (await reuse)) || (await fetchJson(fetchImpl, "/api/tempmail/addresses"));
    const sorted = sortAddressesNewestFirst(body.addresses);
    lastAddresses = sorted;
    error.textContent = "";
    paint(sorted);
    return sorted;
  }

  // Whatever was on screen last time goes up now, synchronously, so the panel
  // opens with content rather than with a gap where content will be.
  if (lastAddresses) paint(lastAddresses);

  async function loadAddresses() {
    error.className = "tm-note";
    error.textContent = lastAddresses ? "" : "Loading addresses…";
    try {
      await refresh();
    } catch {
      signature = null;
      error.textContent = lastAddresses ? "Showing saved addresses. " : "Couldn’t load addresses. ";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "tm-btn";
      retry.textContent = "Retry";
      retry.addEventListener("click", loadAddresses);
      error.append(retry);
    }
  }
  void loadAddresses();

  return {
    refresh,
    destroy() { list.removeEventListener("click", onListClick); },
  };
}
