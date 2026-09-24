import { renderMessage } from "./mail-thread.js";

async function fetchJson(fetchImpl, path, init) {
  const response = await fetchImpl(path, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(response.status >= 500
    ? "Mail is temporarily unavailable."
    : body.error || `Mail request failed (${response.status})`);
  return body;
}

function rowForThread(thread, onOpen) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = thread.unreadCount ? "ml-connected-row ml-connected-row-unread" : "ml-connected-row";
  const avatar = document.createElement("span");
  avatar.className = "ml-connected-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = (thread.sender || "?").trim().match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase() || "?";
  const copy = document.createElement("span");
  copy.className = "ml-connected-copy";
  const top = document.createElement("span");
  top.className = "ml-connected-top";
  const sender = document.createElement("span");
  sender.className = "ml-connected-sender";
  sender.textContent = thread.sender || "Unknown sender";
  const time = document.createElement("time");
  time.className = "ml-connected-time";
  const date = new Date(thread.lastMessageAt * 1000);
  if (!Number.isNaN(date.getTime())) {
    time.dateTime = date.toISOString();
    time.textContent = date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : date.toLocaleDateString([], { month: "short", day: "numeric" });
  }
  const subject = document.createElement("span");
  subject.className = "ml-connected-subject";
  subject.textContent = thread.subject || "(no subject)";
  const detail = document.createElement("span");
  detail.className = "ml-connected-detail";
  detail.textContent = [thread.snippet, thread.accountEmail].filter(Boolean).join(" · ");
  top.append(sender, time);
  copy.append(top, subject, detail);
  row.append(avatar, copy);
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
  status.setAttribute("role", "status");
  status.textContent = "Loading mail…";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "ml-btn ml-connected-retry";
  retry.textContent = "Try again";
  retry.hidden = true;
  const list = document.createElement("div");
  list.className = "ml-connected-rows";
  el.append(heading, status, retry, list);
  return { status, retry, list };
}

export function mountConnectedInbox(el, { fetchImpl = fetch, account, onOpenThread }) {
  const { status, retry, list } = inboxShell(el, account.email);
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
  let requestId = 0;

  function paintTabs() {
    inboxTab.setAttribute("aria-current", folder === "inbox" ? "page" : "false");
    sentTab.setAttribute("aria-current", folder === "sent" ? "page" : "false");
  }

  async function load(reset = false) {
    const currentRequest = ++requestId;
    if (reset) { cursor = null; list.textContent = ""; }
    more.disabled = true;
    retry.hidden = true;
    status.classList.remove("ml-note-bad");
    status.textContent = "Loading mail…";
    try {
      const query = new URLSearchParams({ folder });
      if (cursor) query.set("cursor", cursor);
      const result = await fetchJson(fetchImpl, `/api/mail/accounts/${account.id}/inbox?${query}`);
      if (destroyed || currentRequest !== requestId) return;
      for (const thread of result.threads) list.append(rowForThread({ ...thread, accountEmail: null }, onOpenThread));
      cursor = result.nextCursor;
      more.hidden = !cursor;
      status.textContent = result.partial
        ? "Some conversations couldn't load. Try again to refresh this folder."
        : list.childElementCount ? "" : `No ${folder === "inbox" ? "inbox" : "sent"} mail from the last 30 days.`;
      retry.hidden = !result.partial;
    } catch (err) {
      if (!destroyed && currentRequest === requestId) {
        status.classList.add("ml-note-bad");
        status.textContent = `Couldn't load ${folder === "inbox" ? "Inbox" : "Sent"}. ${err.message}`;
        retry.hidden = false;
      }
    } finally { if (currentRequest === requestId) more.disabled = false; }
  }
  inboxTab.addEventListener("click", () => { folder = "inbox"; paintTabs(); load(true); });
  sentTab.addEventListener("click", () => { folder = "sent"; paintTabs(); load(true); });
  more.addEventListener("click", () => load());
  retry.addEventListener("click", () => load(true));
  paintTabs();
  load(true);
  return { refresh: () => load(true), destroy: () => { destroyed = true; requestId++; } };
}

export function mountAllInboxes(el, { fetchImpl = fetch, onOpenNative, onOpenConnected }) {
  const { status, retry, list } = inboxShell(el, "All inboxes");
  let destroyed = false;
  let requestId = 0;
  async function refresh() {
    const currentRequest = ++requestId;
    status.textContent = "Loading mail…";
    status.classList.remove("ml-note-bad");
    retry.hidden = true;
    try {
      const accountsResult = await fetchJson(fetchImpl, "/api/mail/accounts");
      const sources = await Promise.allSettled([
        fetchJson(fetchImpl, "/api/mail/threads?folder_id=inbox"),
        ...accountsResult.accounts.map((account) => fetchJson(fetchImpl, `/api/mail/accounts/${account.id}/inbox`)),
      ]);
      if (destroyed || currentRequest !== requestId) return;
      const threads = [];
      if (sources[0].status === "fulfilled") {
        for (const thread of sources[0].value.threads) threads.push({ ...thread, native: true, accountEmail: "SamuelOS" });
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
        : partial ? "Some conversations couldn't load. Try again to refresh."
        : threads.length ? "" : "No mail from the last 30 days.";
      retry.hidden = !failed && !partial;
    } catch (err) {
      if (!destroyed && currentRequest === requestId) {
        status.classList.add("ml-note-bad");
        status.textContent = `Couldn't load all inboxes. ${err.message}`;
        retry.hidden = false;
      }
    }
  }
  retry.addEventListener("click", refresh);
  refresh();
  return { refresh, destroy: () => { destroyed = true; requestId++; } };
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
  error.setAttribute("role", "alert");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "ml-btn ml-thread-retry";
  retry.textContent = "Try again";
  retry.hidden = true;
  el.append(head, subject, error, retry, list);
  let thread = null;
  let messages = [];
  let destroyed = false;

  const query = encodeURIComponent(threadId);
  async function load() {
    retry.hidden = true;
    error.textContent = "";
    list.textContent = "Loading conversation…";
    reply.disabled = true;
    try {
      const result = await fetchJson(fetchImpl, `/api/mail/accounts/${accountId}/thread?id=${query}`);
      if (destroyed) return;
      thread = result.thread;
      messages = result.messages;
      subject.textContent = thread.subject || "(no subject)";
      list.textContent = "";
      messages.forEach((message, i) => {
        const bodyUrl = `/api/mail/accounts/${accountId}/body?thread=${query}&message=${encodeURIComponent(message.id)}`;
        list.append(renderMessage({ ...message, readAt: message.read ? 1 : null },
          i === messages.length - 1 || !message.read, bodyUrl,
          (attachment) => `/api/mail/accounts/${accountId}/attachment?thread=${query}&message=${encodeURIComponent(message.id)}&attachment=${encodeURIComponent(attachment.id)}`));
      });
      reply.disabled = !messages.some((message) => message.direction === "in" && message.fromAddr);
    } catch (err) {
      if (destroyed) return;
      list.textContent = "";
      error.textContent = `Couldn't load this conversation. ${err.message}`;
      retry.hidden = false;
    }
  }
  retry.addEventListener("click", load);
  load();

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
    archive.disabled = true;
    trash.disabled = true;
    try {
      await fetchJson(fetchImpl, `/api/mail/accounts/${accountId}/action`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId, action }),
      });
      onBack();
    } catch (err) {
      error.textContent = err.message;
      archive.disabled = false;
      trash.disabled = false;
    }
  }
  archive.addEventListener("click", () => act("archive"));
  let armed = false;
  trash.addEventListener("click", () => {
    if (!armed) { armed = true; trash.textContent = "Confirm trash"; return; }
    act("trash");
  });
  return () => { destroyed = true; };
}
