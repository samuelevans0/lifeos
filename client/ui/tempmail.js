// The Temp Mail dock overlay. Two-pane on desktop (addresses left, inbox
// right), single-pane-with-back on mobile -- the same split Notes already
// established (client/ui/notes.js) rather than inventing a second pattern.
// A third state, the open message, replaces the inbox pane on mobile and
// sits as a third column on desktop -- matching My Email's message-view
// layout, per the design doc §7.1.
import { mountAddressPane } from "./tempmail-addresses.js";
import { mountInboxPane } from "./tempmail-inbox.js";
import { mountMessageView } from "./tempmail-message.js";

export function mountTempmail(el, { fetchImpl = fetch } = {}) {
  el.textContent = "";

  const overlay = document.createElement("div");
  overlay.className = "tm-overlay";

  const panel = document.createElement("div");
  panel.className = "tm-panel";

  const head = document.createElement("div");
  head.className = "tm-head";
  const title = document.createElement("h1");
  title.className = "tm-title";
  title.textContent = "Temp Mail";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "tm-close";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close Temp Mail");
  closeButton.addEventListener("click", () => { window.location.hash = ""; });
  head.append(title, closeButton);

  const body = document.createElement("div");
  body.className = "tm-body";

  const addressEl = document.createElement("div");
  addressEl.className = "tm-body-addresses";
  const inboxEl = document.createElement("div");
  inboxEl.className = "tm-body-inbox";
  const messageEl = document.createElement("div");
  messageEl.className = "tm-body-message";
  messageEl.hidden = true;

  body.append(addressEl, inboxEl, messageEl);
  panel.append(head, body);
  overlay.append(panel);

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) window.location.hash = "";
  });
  function onKeydown(event) {
    if (event.key !== "Escape") return;
    window.location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  el.append(overlay);

  let selectedAddressId = null;
  let inboxHandle = null;
  let messageDestroy = null;

  function showInbox() {
    messageEl.hidden = true;
    messageEl.textContent = "";
    if (messageDestroy) { messageDestroy(); messageDestroy = null; }
    inboxEl.hidden = false;
    panel.classList.remove("tm-panel-message-open");
  }

  function openMessage(messageId) {
    panel.classList.add("tm-panel-message-open");
    messageEl.hidden = false;
    messageEl.textContent = "";
    messageDestroy = mountMessageView(messageEl, {
      fetchImpl, messageId,
      // Opening a message marks it read server-side (src/api/tempmail.js
      // handleGetMessage), so the inbox pane's already-rendered row -- built
      // before that happened -- is stale by the time Back is pressed.
      // Refresh before revealing (not after, unlike onDeleted below) because
      // .tm-message-view only ever absolutely-overlays the inbox pane
      // (public/app.css) -- the inbox pane is never actually hidden while a
      // message is open, just covered -- so refreshing while still covered
      // updates it with no visible flash of the stale unread row, and
      // showInbox() only reveals it once that's done. showInbox() itself
      // must stay refresh-free since selectAddress() (below) also calls it
      // right before tearing down and remounting a whole new inboxHandle for
      // a different address, where a refresh would just be a wasted fetch
      // against the pane that's about to be discarded.
      onBack: async () => { await inboxHandle.refresh(selectedAddressId); showInbox(); },
      onDeleted: () => { showInbox(); inboxHandle.refresh(selectedAddressId); },
    });
  }

  function selectAddress(addressId) {
    selectedAddressId = addressId;
    showInbox();
    inboxEl.textContent = "";
    inboxHandle = mountInboxPane(inboxEl, {
      fetchImpl, addressId, onOpenMessage: openMessage,
    });
  }

  mountAddressPane(addressEl, { fetchImpl, onSelect: selectAddress, selectedId: null });
  inboxHandle = mountInboxPane(inboxEl, { fetchImpl, addressId: null, onOpenMessage: openMessage });

  return () => document.removeEventListener("keydown", onKeydown);
}
