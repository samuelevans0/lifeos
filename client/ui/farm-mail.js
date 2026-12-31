import { owner, key } from "../core/account.js";
import { renderMessage } from "./mail-thread.js";
import { rowForThread } from "./mail-connected.js";
import { waitingRows } from "./mail-waiting.js";

const preference = key("feature.farmMail");
export const farmVisible = () => owner && localStorage.getItem(preference) === "on";

function node(tag, className, text = "") {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function button(text, action) {
  const el = node("button", "ml-btn", text);
  el.type = "button";
  el.addEventListener("click", action);
  return el;
}

export function farmSwitch(label, status, pending) {
  const row = node("label", "settings-toggle-row");
  const input = node("input", "settings-checkbox check");
  input.type = "checkbox";
  input.disabled = pending;
  input.checked = !pending && farmVisible();
  input.addEventListener("change", () => {
    try {
      localStorage.setItem(preference, input.checked ? "on" : "off");
      status.textContent = "";
    } catch {
      input.checked = !input.checked;
      status.textContent = "Couldn’t save this setting on this device.";
    }
  });
  row.append(input, node("span", "", pending ? label + " inbox (setup pending)" : "Show " + label + " inbox on this device"));
  return row;
}

export function watchFarm(callback) {
  function change(event) {
    if (event.key === preference || event.key === null) callback(farmVisible());
  }
  globalThis.addEventListener?.("storage", change);
  return () => globalThis.removeEventListener?.("storage", change);
}

async function request(fetchImpl, signal, query = "", payload) {
  if (!farmVisible()) throw new Error("Inbox hidden");
  const response = await fetchImpl("/api/mail/farm" + query, {
    signal, cache: "no-store",
    ...(payload && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function timestamp(date) {
  return typeof date === "number" && date < 1e12 ? date : new Date(date).getTime() / 1000;
}

export function mountFarmInbox(el, { fetchImpl, account, onOpen }) {
  el.className = "ml-list-pane ml-connected-list";
  const rows = node("div", "ml-connected-rows");
  const status = node("p", "ml-note");
  status.setAttribute("role", "status");
  const more = button("Load more", () => load(cursor));
  const waiting = waitingRows();
  el.append(node("h2", "ml-connected-heading", account.email), status, waiting, rows, more);
  let cursor = null;
  let controller;
  async function load(after) {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    more.hidden = true;
    if (after) status.textContent = "";
    waiting.hidden = rows.childElementCount > 0 || !!status.textContent;
    try {
      const data = await request(fetchImpl, signal, after ? "?after=" + encodeURIComponent(after) : "");
      if (signal.aborted) return;
      waiting.hidden = true;
      if (!after) rows.replaceChildren();
      for (const message of data.messages) {
        const { row, avatar, copy, checkbox } = rowForThread({
          sender: message.from, subject: message.subject, lastMessageAt: timestamp(message.date),
        });
        checkbox.replaceWith(node("span", "ml-connected-check"));
        avatar.setAttribute("aria-label", "Open message from " + message.from);
        row.addEventListener("click", () => onOpen(message));
        copy.lastElementChild.remove();
        rows.append(row);
      }
      status.textContent = rows.childElementCount ? "" : "No messages";
      status.classList.toggle("ml-empty-inbox", !rows.childElementCount);
      cursor = data.next;
      more.textContent = "Load more";
      more.hidden = !cursor;
    } catch {
      if (signal.aborted) return;
      waiting.hidden = true;
      status.textContent = "Couldn’t load mail.";
      status.classList.remove("ml-empty-inbox");
      cursor = after;
      more.textContent = "Try again";
      more.hidden = false;
    }
  }
  const refresh = () => load(null);
  refresh();
  return { refresh, destroy: () => controller.abort() };
}

export function mountFarmMessage(el, { fetchImpl, message, onBack, onReply }) {
  el.className = "ml-thread-view";
  const controller = new AbortController();
  const { signal } = controller;
  const head = node("div", "ml-thread-view-head");
  const back = button("Back", onBack);
  back.classList.add("ml-btn-back");
  const actions = node("div", "ml-thread-view-actions");
  head.append(back, actions);
  const list = node("div", "ml-thread-messages");
  const subject = node("h2", "ml-thread-subject-head", message.subject || "(no subject)");
  el.append(head, subject, list);
  async function read() {
    list.replaceChildren(node("p", "ml-note", "Loading message…"));
    try {
      const data = await request(fetchImpl, signal, "?id=" + encodeURIComponent(message.id));
      if (signal.aborted) return;
      list.replaceChildren(renderMessage({
        id: data.id, fromAddr: data.from, createdAt: timestamp(data.date), textBody: data.text,
      }, true));
      if (data.from) actions.append(button("Reply", () => onReply(data)));
      else actions.append(node("span", "ml-note", "No reply address"));
    } catch {
      if (!signal.aborted) list.replaceChildren(node("p", "ml-note", "Couldn’t open message."), button("Try again", read));
    }
  }
  read();
  return () => controller.abort();
}

export function mountFarmCompose(el, { fetchImpl, account, reply, onSent, onCancel }) {
  el.className = "ml-compose";
  const controller = new AbortController();
  const form = node("form", "ml-compose-form");
  form.append(node("h2", "ml-compose-heading", (reply ? "Reply from " : "Send from ") + account.email));
  function field(name, type, value) {
    const label = node("label", "ml-compose-label", name);
    const input = node(type === "textarea" ? "textarea" : "input", "ml-input");
    label.htmlFor = input.id = "farm-" + name;
    if (type === "textarea") input.classList.add("ml-compose-body");
    else input.type = type;
    input.required = !reply || type === "textarea";
    input.readOnly = !!reply && type !== "textarea";
    input.value = value || "";
    form.append(label, input);
    return input;
  }
  const to = field("To", "email", reply?.from);
  const subject = field("Subject", "text", reply?.subject);
  const body = field("Message", "textarea");
  to.maxLength = 254;
  subject.maxLength = 200;
  body.maxLength = 20000;
  const status = node("p", "ml-note ml-note-bad");
  status.setAttribute("role", "alert");
  const actions = node("div", "ml-compose-actions");
  const send = node("button", "ml-btn ml-btn-primary", "Send");
  send.type = "submit";
  actions.append(button("Cancel", onCancel), send);
  form.append(status, actions);
  el.append(form);
  let key;
  form.addEventListener("input", () => { key = null; });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (send.disabled) return;
    if (!body.value.trim() || (!reply && !subject.value.trim())) {
      status.textContent = reply ? "Enter a message." : "Enter a subject and message.";
      return;
    }
    key ||= crypto.randomUUID();
    const payload = reply ? { id: reply.id } : { to: to.value.trim(), subject: subject.value.trim() };
    send.disabled = true;
    for (const input of [to, subject, body]) input.disabled = true;
    status.textContent = "";
    send.textContent = "Sending…";
    try {
      const result = await request(fetchImpl, controller.signal, "", { ...payload, body: body.value, key });
      if (!result.sent) throw new Error("Unconfirmed");
    } catch (error) {
      if (controller.signal.aborted) return;
      status.textContent = error.message === "429" ? "Sending limit reached. Try again later."
        : error.message === "400" ? "Check the recipient and subject."
        : "Couldn’t confirm delivery. Retry without editing to avoid a duplicate.";
      send.disabled = false;
      for (const input of [to, subject, body]) input.disabled = false;
      send.textContent = "Retry";
      return;
    }
    if (!controller.signal.aborted) onSent();
  });
  return () => controller.abort();
}
