// One temporary address's inbox, shown inside Mail's list pane.
//
// Temporary addresses used to be their own app with its own dock icon and
// its own overlay shell (tempmail-menu.js, since removed). They are now one
// more kind of inbox, so this is what an address looks like from inside
// Mail: a small header naming the address and how much life it has left,
// then the same message rows the old overlay used, then the same message
// view Mail opens for any other thread.
//
// The header exists because an address is not a folder: the single fact you
// need while reading one is whether it is about to burn, so the countdown
// and its bar stay pinned above the messages instead of living one level up
// in the sidebar where you cannot see them.

import { addressDisplayName, addressEmail, expiryProgress, formatExpiry } from "./tempmail-addresses.js";
import { mountInboxPane } from "./tempmail-inbox.js";
import { lineIcon } from "./line-icon.js";

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountTempInbox(el, { fetchImpl = fetch, address, onOpenMessage, onBack, onSettings, onDeleted }) {
  el.textContent = "";
  el.className = "ml-temp";

  const head = document.createElement("div");
  head.className = "ml-temp-head";

  const back = document.createElement("button");
  back.type = "button";
  back.className = "ml-btn ml-btn-back ml-temp-back";
  back.replaceChildren(lineIcon("back", 16));
  back.setAttribute("aria-label", "Back to inboxes");
  back.addEventListener("click", () => onBack?.());

  const title = document.createElement("div");
  title.className = "ml-temp-title";
  const name = document.createElement("span");
  name.className = "ml-temp-name";
  const meta = document.createElement("span");
  meta.className = "ml-temp-meta";
  title.append(name, meta);

  const actions = document.createElement("div");
  actions.className = "ml-temp-actions";
  const settings = document.createElement("button");
  settings.type = "button";
  settings.className = "ml-btn";
  settings.replaceChildren(lineIcon("settings", 16));
  settings.setAttribute("aria-label", "Address settings");
  settings.addEventListener("click", () => onSettings?.(address));
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "ml-btn ml-temp-remove";
  remove.replaceChildren(lineIcon("trash", 16));
  remove.setAttribute("aria-label", "Delete address");
  remove.title = "Delete address";
  actions.append(settings, remove);

  const burn = document.createElement("div");
  burn.className = "ml-burn ml-temp-burn";
  const burnFill = document.createElement("span");
  burnFill.className = "ml-burn-fill";
  burn.append(burnFill);
  burn.hidden = true;

  head.append(back, title, actions, burn);

  const listEl = document.createElement("div");
  el.append(head, listEl);

  let inboxHandle = mountInboxPane(listEl, { fetchImpl, addressId: address.id, onOpenMessage });
  // mountInboxPane owns its container's class, so this goes on after it has
  // set its own: the pane is the scrolling row of this grid, and Mail needs
  // to say so.
  listEl.classList.add("ml-temp-list");

  function paintHeader() {
    name.textContent = addressDisplayName(address);
    meta.textContent = addressEmail(address);
    const expiry = formatExpiry(address.expiresAt);
    const left = expiryProgress(address);
    if (left == null) {
      burn.hidden = true;
      meta.textContent = `${addressEmail(address)} · ${expiry.text}`;
    } else {
      burn.hidden = false;
      burnFill.className = expiry.urgent ? "ml-burn-fill ml-burn-fill-urgent" : "ml-burn-fill";
      burnFill.style.width = `${(left * 100).toFixed(1)}%`;
      meta.textContent = `${addressEmail(address)} · ${expiry.text}`;
    }
  }
  paintHeader();

  // Two steps, because one tap on a small trash button next to a settings
  // cog is too easy to hit by accident and an address cannot be brought back.
  function disarmDelete() {
    remove.classList.remove("ml-btn-armed");
    remove.replaceChildren(lineIcon("trash", 16));
    remove.title = "Delete address";
  }

  remove.addEventListener("click", async () => {
    if (!remove.classList.contains("ml-btn-armed")) {
      remove.classList.add("ml-btn-armed");
      remove.replaceChildren("Confirm delete");
      remove.title = "";
      return;
    }
    remove.disabled = true;
    try {
      await fetchJson(fetchImpl, `/api/tempmail/addresses/${address.id}`, { method: "DELETE" });
      disarmDelete();
      onDeleted?.();
    } catch (err) {
      console.error("delete address failed:", err);
      remove.disabled = false;
      disarmDelete();
      meta.textContent = "Couldn't delete this address. Try again.";
    }
  });

  async function refresh() {
    paintHeader();
    await inboxHandle.refresh(address.id);
  }

  return {
    refresh,
    destroy() { inboxHandle.destroy(); },
  };
}