// The Temp Mail overlay shell: a list of addresses, one address's inbox, and
// one open message, shown one at a time. The create/settings dialog for an
// address lives here too.
import { addressDisplayName, expiryProgress, formatExpiry } from "./tempmail-addresses.js";
import { mountAddressLanding } from "./tempmail-address-landing.js";
import { mountInboxPane } from "./tempmail-inbox.js";
import { mountMessageView } from "./tempmail-message.js";
import { createTempmailRefresher } from "./tempmail.js";

const MAIL_DOMAIN = "374585.xyz";

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

function field(name, control, hint = "") {
  const label = document.createElement("label");
  label.className = "tm-field";
  const text = document.createElement("span");
  text.className = "tm-field-label";
  text.textContent = name;
  label.append(text, control);
  if (hint) {
    const note = document.createElement("small");
    note.className = "tm-field-hint";
    note.textContent = hint;
    label.append(note);
  }
  return label;
}

function localDate(timestamp) {
  const date = new Date(timestamp * 1000);
  return new Date(date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function addressEmail(address) {
  return address.email || `${address.localPart}@${MAIL_DOMAIN}`;
}

function mountAddressDialog(panel, { fetchImpl, address, onSaved, onClose }) {
  const isEditing = !!address;
  const backdrop = document.createElement("div");
  backdrop.className = "tm-dialog-backdrop";
  const form = document.createElement("form");
  form.className = "tm-dialog";
  form.setAttribute("aria-label", isEditing ? "Address settings" : "Create a new temporary address");

  const heading = document.createElement("h2");
  heading.className = "tm-h2";
  heading.textContent = isEditing ? "Address settings" : "New address";
  const intro = document.createElement("p");
  intro.className = "tm-sub";
  intro.textContent = isEditing
    ? "Change what this address is for, or when it burns."
    : "Leave the address name blank for a random one.";
  form.append(heading, intro);
  if (isEditing) {
    const who = document.createElement("p");
    who.className = "tm-dialog-address";
    who.textContent = addressEmail(address);
    form.append(who);
  }

  // The local part and the domain read as one address, so they are drawn as
  // one control: the input is borderless inside a bordered shell that
  // carries the focus ring for both halves.
  const localPart = document.createElement("input");
  localPart.autocomplete = "off";
  localPart.spellcheck = false;
  localPart.placeholder = "anything-you-like";
  const localControl = document.createElement("div");
  localControl.className = "tm-input-joined";
  localControl.append(localPart);
  const localField = field("Address name", localControl);
  if (!isEditing) {
    const domain = document.createElement("span");
    domain.className = "tm-input-suffix";
    domain.textContent = `@${MAIL_DOMAIN}`;
    localControl.append(domain);
  }

  const title = document.createElement("input");
  title.className = "tm-input";
  title.placeholder = "What is this for?";
  title.value = address?.title || address?.label || "";
  const description = document.createElement("textarea");
  description.className = "tm-input";
  description.rows = 3;
  description.placeholder = "A note for yourself (optional)";
  description.value = address?.description || "";

  const modes = [["hours", "After a number of hours"], ["date", "On a certain date"], ["manual", "Whenever I choose"]];
  const initialMode = isEditing && address.expiresAt == null ? "manual" : "hours";
  const mode = document.createElement("select");
  mode.className = "tm-input";
  mode.name = "burn-mode";
  for (const [value, label] of modes) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    option.selected = value === initialMode;
    mode.append(option);
  }

  const hours = document.createElement("input");
  hours.type = "text";
  hours.className = "tm-input";
  hours.inputMode = "decimal";
  hours.autocomplete = "off";
  hours.value = address?.expiresAt
    ? Math.max(0.1, Math.round((address.expiresAt - Date.now() / 1000) / 360) / 10)
    : "24";
  hours.placeholder = "Hours, e.g. 24.5";
  const date = document.createElement("input");
  date.type = "date";
  date.className = "tm-input";
  date.min = localDate(Math.floor(Date.now() / 1000));
  date.value = address?.expiresAt ? localDate(address.expiresAt) : "";

  const hoursField = field("Hours from now", hours);
  const dateField = field("Burn on", date);
  const burn = document.createElement("div");
  burn.className = "tm-dialog-burn";
  burn.append(field("Burn schedule", mode), hoursField, dateField);

  function syncMode() {
    hoursField.hidden = mode.value !== "hours";
    dateField.hidden = mode.value !== "date";
    hours.required = mode.value === "hours";
    date.required = mode.value === "date";
  }
  mode.addEventListener("change", syncMode);
  syncMode();

  const error = document.createElement("p");
  error.className = "tm-dialog-error";
  const actions = document.createElement("div");
  actions.className = "tm-dialog-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "tm-btn";
  cancel.textContent = "Cancel";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "tm-btn tm-btn-primary";
  submit.textContent = isEditing ? "Save changes" : "Create address";
  actions.append(cancel, submit);

  if (!isEditing) form.append(localField);
  form.append(field("Title", title), field("Description", description), burn, error, actions);
  backdrop.append(form);
  panel.append(backdrop);

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    backdrop.remove();
    onClose();
  }
  cancel.addEventListener("click", close);
  backdrop.addEventListener("click", (event) => { if (event.target === backdrop) close(); });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    const burnMode = mode.value;
    const payload = { title: title.value, description: description.value, burnMode };
    if (!isEditing) payload.localPart = localPart.value.trim().toLowerCase();
    if (burnMode === "hours") payload.expiryHours = Number(hours.value);
    if (burnMode === "date") payload.expiresAt = Math.floor(new Date(`${date.value}T23:59:59`).getTime() / 1000);
    submit.disabled = true;
    submit.textContent = isEditing ? "Saving…" : "Creating…";
    try {
      const result = await fetchJson(
        fetchImpl,
        isEditing ? `/api/tempmail/addresses/${address.id}` : "/api/tempmail/addresses",
        {
          method: isEditing ? "PATCH" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      close();
      onSaved(isEditing ? result.address : result);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
      submit.textContent = isEditing ? "Save changes" : "Create address";
    }
  });

  if (!isEditing) localPart.focus();
  return { close };
}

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
  closeButton.className = "tm-btn tm-btn-quiet";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close Temp Mail");
  closeButton.addEventListener("click", () => { window.location.hash = ""; });
  head.append(title, closeButton);

  const body = document.createElement("div");
  body.className = "tm-body";

  const landingEl = document.createElement("div");

  const inboxView = document.createElement("div");
  inboxView.className = "tm-inbox-view";
  inboxView.hidden = true;
  const inboxHead = document.createElement("div");
  inboxHead.className = "tm-inbox-head";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "tm-btn tm-btn-back";
  back.textContent = "← Addresses";
  const inboxTitle = document.createElement("div");
  inboxTitle.className = "tm-inbox-title";
  const inboxName = document.createElement("strong");
  inboxName.className = "tm-inbox-name";
  // Address and countdown are both machine-written facts about the same
  // thing, so they sit on one line rather than stacking the header three
  // deep -- on a phone that difference is most of the screen's first third.
  const inboxMeta = document.createElement("div");
  inboxMeta.className = "tm-inbox-meta";
  const inboxAddress = document.createElement("span");
  inboxAddress.className = "tm-inbox-email";
  const inboxExpiry = document.createElement("span");
  inboxMeta.append(inboxAddress, inboxExpiry);
  inboxTitle.append(inboxName, inboxMeta);
  const inboxActions = document.createElement("div");
  inboxActions.className = "tm-inbox-actions";
  const settings = document.createElement("button");
  settings.type = "button";
  settings.className = "tm-btn";
  settings.textContent = "Settings";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "tm-btn tm-btn-danger";
  remove.textContent = "Delete";
  inboxActions.append(settings, remove);
  inboxHead.append(back, inboxTitle, inboxActions);
  const inboxEl = document.createElement("div");
  inboxView.append(inboxHead, inboxEl);

  const messageEl = document.createElement("div");
  messageEl.hidden = true;

  body.append(landingEl, inboxView, messageEl);
  panel.append(head, body);
  overlay.append(panel);
  el.append(overlay);

  let selectedAddress = null;
  let addressHandle = null;
  let inboxHandle = null;
  let messageDestroy = null;
  let dialog = null;

  function clearMessage() {
    messageEl.hidden = true;
    messageEl.textContent = "";
    if (messageDestroy) { messageDestroy(); messageDestroy = null; }
  }

  function disarmDelete() {
    remove.textContent = "Delete";
    remove.classList.remove("tm-btn-armed");
  }

  function showAddressList() {
    clearMessage();
    selectedAddress = null;
    landingEl.hidden = false;
    inboxView.hidden = true;
    panel.classList.remove("tm-panel-inbox-open", "tm-panel-message-open");
    inboxHandle?.destroy();
    inboxHandle = null;
    inboxEl.textContent = "";
    disarmDelete();
    void addressHandle.refresh();
  }

  function showInbox(address) {
    selectedAddress = address;
    clearMessage();
    landingEl.hidden = true;
    inboxView.hidden = false;
    panel.classList.add("tm-panel-inbox-open");
    panel.classList.remove("tm-panel-message-open");
    disarmDelete();
    inboxName.textContent = addressDisplayName(address);
    inboxAddress.textContent = addressEmail(address);
    const expiry = formatExpiry(address.expiresAt);
    inboxExpiry.textContent = expiry.text;
    inboxExpiry.className = expiry.urgent ? "tm-inbox-expiry tm-urgent" : "tm-inbox-expiry";
    // Same burn bar as the address cards, drawn along the bottom of this
    // header so the address's remaining life stays visible while reading it.
    const left = expiryProgress(address);
    inboxHead.style.setProperty("--tm-burn-left", left == null ? "0%" : `${(left * 100).toFixed(1)}%`);
    inboxEl.textContent = "";
    inboxHandle?.destroy();
    inboxHandle = mountInboxPane(inboxEl, { fetchImpl, addressId: address.id, onOpenMessage: openMessage });
  }

  // Opening a message marks it read server-side, so the inbox row behind it
  // is stale by the time this runs. The inbox pane is only ever covered by
  // the message view, never unmounted, so refreshing here updates it with no
  // visible flash -- and a failed refresh must not stop Back working.
  function closeMessage() {
    clearMessage();
    panel.classList.remove("tm-panel-message-open");
    inboxHandle?.refresh(selectedAddress?.id).catch((err) => {
      console.error("inbox refresh failed on back:", err);
    });
  }

  function openMessage(messageId) {
    panel.classList.add("tm-panel-message-open");
    messageEl.hidden = false;
    messageEl.textContent = "";
    messageDestroy = mountMessageView(messageEl, {
      fetchImpl, messageId, onBack: closeMessage, onDeleted: closeMessage,
    });
  }

  function openDialog(address = null) {
    if (dialog) return;
    dialog = mountAddressDialog(panel, {
      fetchImpl, address,
      onClose: () => { dialog = null; },
      onSaved: (saved) => { showInbox(saved); void addressHandle.refresh(); },
    });
  }

  back.addEventListener("click", showAddressList);
  settings.addEventListener("click", () => { if (selectedAddress) openDialog(selectedAddress); });
  remove.addEventListener("click", async () => {
    if (!selectedAddress) return;
    if (!remove.classList.contains("tm-btn-armed")) {
      remove.textContent = "Confirm delete";
      remove.classList.add("tm-btn-armed");
      return;
    }
    remove.disabled = true;
    try {
      await fetchJson(fetchImpl, `/api/tempmail/addresses/${selectedAddress.id}`, { method: "DELETE" });
      showAddressList();
    } finally {
      remove.disabled = false;
      disarmDelete();
    }
  });

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) window.location.hash = "";
  });
  // Escape unwinds one step at a time -- dialog, then message, then inbox,
  // then the overlay itself -- rather than closing the whole app from three
  // screens deep.
  function onKeydown(event) {
    if (event.key !== "Escape") return;
    if (dialog) dialog.close();
    else if (!messageEl.hidden) closeMessage();
    else if (selectedAddress) showAddressList();
    else window.location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  addressHandle = mountAddressLanding(landingEl, { fetchImpl, onSelect: showInbox, onCreate: () => openDialog() });

  const refresher = createTempmailRefresher({
    refreshAddresses: () => addressHandle.refresh(),
    refreshInbox: () => (inboxHandle ? inboxHandle.refresh(selectedAddress.id) : Promise.resolve()),
  });
  function onWake() {
    if (document.visibilityState === "visible") void refresher.refresh({ force: true });
  }
  document.addEventListener("visibilitychange", onWake);
  window.addEventListener("focus", onWake);

  return () => {
    refresher.destroy();
    dialog?.close();
    clearMessage();
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("visibilitychange", onWake);
    window.removeEventListener("focus", onWake);
    addressHandle.destroy();
    inboxHandle?.destroy();
  };
}
