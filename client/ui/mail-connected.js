import { renderMessage } from "./mail-thread.js";

async function fetchJson(fetchImpl, path, init) {
  const response = await fetchImpl(path, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Mail request failed (${response.status})`);
  return body;
}

function rowForThread(thread, onOpen) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = thread.unreadCount ? "ml-connected-row ml-connected-row-unread" : "ml-connected-row";
  const sender = document.createElement("span");
  sender.className = "ml-connected-sender";
  sender.textContent = thread.sender || "Unknown sender";
  const subject = document.createElement("span");
  subject.className = "ml-connected-subject";
  subject.textContent = thread.subject || "(no subject)";
  const detail = document.createElement("span");
  detail.className = "ml-connected-detail";
  detail.textContent = thread.accountEmail
    ? `${thread.accountEmail} · ${new Date(thread.lastMessageAt * 1000).toLocaleDateString()}`
    : new Date(thread.lastMessageAt * 1000).toLocaleDateString();
  row.append(sender, subject, detail);
  row.addEventListener("click", () => onOpen(thread));
  return row;
}

function inboxShell(el, titleText) {
  el.textContent = "";
  el.className = "ml-list-pane ml-connected-list";
  const heading = document.createElement("h2");
  heading.className = "ml-connected-heading";
  heading.textContent = titleText;
  const status = document.createElement("p");
  status.className = "ml-note";
  status.textContent = "Loading mail…";
  const list = document.createElement("div");
  list.className = "ml-connected-rows";
  el.append(heading, status, list);
  return { status, list };
}

export function mountConnectedInbox(el, { fetchImpl = fetch, account, onOpenThread }) {
  const { status, list } = inboxShell(el, account.email);
  const tabs = document.createElement("div");
  tabs.className = "ml-connected-tabs";
  const inboxTab = document.createElement("button");
  const sentTab = document.createElement("button");
  for (const [button, label] of [[inboxTab, "Inbox"], [sentTab, "Sent"]]) {
    button.type = "button";
    button.className = "ml-btn";
    button.textContent = label;
    tabs.append(button);
  }
  el.insertBefore(tabs, status);
  const more = document.createElement("button");
  more.type = "button";
  more.className = "ml-btn ml-connected-more";
  more.textContent = "Load more";
  more.hidden = true;
  el.append(more);
  let cursor = null;
  let folder = "inbox";
  let destroyed = false;

  function paintTabs() {
    inboxTab.setAttribute("aria-current", folder === "inbox" ? "page" : "false");
    sentTab.setAttribute("aria-current", folder === "sent" ? "page" : "false");
  }

  async function load(reset = false) {
    if (reset) { cursor = null; list.textContent = ""; }
    more.disabled = true;
    status.textContent = "Loading mail…";
    try {
      const query = new URLSearchParams({ folder });
      if (cursor) query.set("cursor", cursor);
      const result = await fetchJson(fetchImpl, `/api/mail/accounts/${account.id}/inbox?${query}`);
      if (destroyed) return;
      for (const thread of result.threads) list.append(rowForThread(thread, onOpenThread));
      cursor = result.nextCursor;
      more.hidden = !cursor;
      status.textContent = result.partial
        ? "Some conversations couldn't load. Reopen this folder to retry."
        : list.childElementCount ? "" : `No ${folder === "inbox" ? "inbox" : "sent"} mail from the last 30 days.`;
    } catch (err) {
      if (!destroyed) status.textContent = err.message;
    } finally { more.disabled = false; }
  }
  inboxTab.addEventListener("click", () => { folder = "inbox"; paintTabs(); load(true); });
  sentTab.addEventListener("click", () => { folder = "sent"; paintTabs(); load(true); });
  more.addEventListener("click", () => load());
  paintTabs();
  load(true);
  return { refresh: () => load(true), destroy: () => { destroyed = true; } };
}

export function mountAllInboxes(el, { fetchImpl = fetch, onOpenNative, onOpenConnected }) {
  const { status, list } = inboxShell(el, "All inboxes");
  let destroyed = false;
  async function refresh() {
    status.textContent = "Loading mail…";
    const accountsResult = await fetchJson(fetchImpl, "/api/mail/accounts");
    const sources = await Promise.allSettled([
      fetchJson(fetchImpl, "/api/mail/threads?folder_id=inbox"),
      ...accountsResult.accounts.map((account) => fetchJson(fetchImpl, `/api/mail/accounts/${account.id}/inbox`)),
    ]);
    if (destroyed) return;
    const threads = [];
    if (sources[0].status === "fulfilled") {
      for (const thread of sources[0].value.threads) threads.push({ ...thread, native: true, accountEmail: "samuelevans.me" });
    }
    for (let i = 0; i < accountsResult.accounts.length; i++) {
      if (sources[i + 1].status === "fulfilled") threads.push(...sources[i + 1].value.threads);
    }
    threads.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    list.textContent = "";
    for (const thread of threads) list.append(rowForThread(thread, thread.native ? onOpenNative : onOpenConnected));
    const failed = sources.filter((source) => source.status === "rejected").length;
    const partial = sources.some((source) => source.status === "fulfilled" && source.value.partial);
    status.textContent = failed
      ? `${failed} inbox${failed === 1 ? "" : "es"} could not be loaded. Other mail is shown below.`
      : partial ? "Some conversations couldn't load. Reopen this view to retry."
      : threads.length ? "" : "No mail from the last 30 days.";
  }
  refresh().catch((err) => { if (!destroyed) status.textContent = err.message; });
  return { refresh, destroy: () => { destroyed = true; } };
}

export function mountConnectedThread(el, { fetchImpl = fetch, accountId, threadId, onBack, onReply }) {
  el.textContent = "";
  el.className = "ml-thread-view";
  const head = document.createElement("div");
  head.className = "ml-thread-view-head";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "ml-btn ml-btn-back";
  back.textContent = "← Mail";
  back.addEventListener("click", onBack);
  const actions = document.createElement("div");
  actions.className = "ml-thread-view-actions";
  const reply = document.createElement("button");
  reply.type = "button";
  reply.className = "ml-btn";
  reply.textContent = "Reply";
  reply.disabled = true;
  const archive = document.createElement("button");
  archive.type = "button";
  archive.className = "ml-btn";
  archive.textContent = "Archive";
  const trash = document.createElement("button");
  trash.type = "button";
  trash.className = "ml-btn ml-btn-danger";
  trash.textContent = "Trash";
  actions.append(reply, archive, trash);
  head.append(back, actions);
  const subject = document.createElement("h2");
  subject.className = "ml-thread-subject-head";
  const list = document.createElement("div");
  list.className = "ml-thread-messages";
  list.textContent = "Loading conversation…";
  const error = document.createElement("p");
  error.className = "ml-note ml-note-bad";
  el.append(head, subject, error, list);
  let thread = null;
  let messages = [];
  let destroyed = false;

  const query = encodeURIComponent(threadId);
  fetchJson(fetchImpl, `/api/mail/accounts/${accountId}/thread?id=${query}`).then((result) => {
    if (destroyed) return;
    thread = result.thread;
    messages = result.messages;
    subject.textContent = thread.subject;
    list.textContent = "";
    messages.forEach((message, i) => {
      const bodyUrl = `/api/mail/accounts/${accountId}/body?thread=${query}&message=${encodeURIComponent(message.id)}`;
      list.append(renderMessage({ ...message, readAt: message.read ? 1 : null },
        i === messages.length - 1 || !message.read, bodyUrl,
        (attachment) => `/api/mail/accounts/${accountId}/attachment?thread=${query}&message=${encodeURIComponent(message.id)}&attachment=${encodeURIComponent(attachment.id)}`));
    });
    reply.disabled = !messages.some((message) => message.direction === "in" && message.fromAddr);
  }).catch((err) => { if (!destroyed) { list.textContent = ""; error.textContent = err.message; } });

  reply.addEventListener("click", () => {
    const lastInbound = [...messages].reverse().find((message) => message.direction === "in");
    if (!lastInbound) return;
    onReply({
      connectedAccountId: accountId, replyThreadId: threadId, replyMessageId: lastInbound.id,
      subject: thread.subject, to: [lastInbound.fromAddr],
    });
  });

  async function act(action) {
    error.textContent = "";
    try {
      await fetchJson(fetchImpl, `/api/mail/accounts/${accountId}/action`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId, action }),
      });
      onBack();
    } catch (err) { error.textContent = err.message; }
  }
  archive.addEventListener("click", () => act("archive"));
  let armed = false;
  trash.addEventListener("click", () => {
    if (!armed) { armed = true; trash.textContent = "Confirm trash"; return; }
    act("trash");
  });
  return () => { destroyed = true; };
}
