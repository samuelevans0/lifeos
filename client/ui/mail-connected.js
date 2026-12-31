import { moveButton } from "./mail-move.js";
import { renderMessage, rememberThread, sameMessages } from "./mail-thread.js";
import { getCachedInbox, saveCachedInbox } from "./mail-cache.js";
import { lineIcon } from "./line-icon.js";
import { waitingRows } from "./mail-waiting.js";
import { threadKey, trashThreads, withoutTrashed } from "./mail-trash.js";

async function fetchJson(fetchImpl, path, init) {
  const response = await fetchImpl(path, init);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(response.status >= 500
      ? "Mail is temporarily unavailable."
      : body.error || `Mail request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  if (path === "/api/mail/accounts" && !Array.isArray(body?.accounts)) throw new Error("Missing accounts");
  if ((path.includes("/inbox") || path.startsWith("/api/mail/threads?")) && !Array.isArray(body?.threads))
    throw new Error("Missing conversations");
  return body;
}

function failureReason(reason) {
  if (reason?.status === 409) return "needs sign-in again";
  const text = reason?.message || String(reason || "could not be loaded");
  return text.toLowerCase().replace(/\.$/, "");
}

export function rowForThread(thread) {
  const row = document.createElement("div");
  row.className = thread.unreadCount ? "ml-connected-row ml-connected-row-unread" : "ml-connected-row";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "ml-thread-check ml-connected-check check";
  checkbox.setAttribute("aria-label", `Select ${thread.subject || "conversation"}`);
  const avatar = document.createElement("button");
  avatar.type = "button";
  let hash = 0;
  for (const char of String(thread.sender || "Unknown")) hash = ((hash * 31) + char.charCodeAt(0)) >>> 0;
  avatar.className = `ml-connected-avatar ml-connected-avatar-tone-${hash % 5}`;
  avatar.setAttribute("aria-label", `Select ${thread.sender || "unknown sender"}`);
  const avatarLabel = (thread.sender || "?").trim().match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase() || "?";
  avatar.textContent = avatarLabel;
  const copy = document.createElement("button");
  copy.type = "button";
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
  top.append(sender);
  if (thread.messageCount > 1 && thread.provider !== "outlook") {
    const count = document.createElement("span");
    count.className = "ml-connected-time";
    count.textContent = String(thread.messageCount);
    count.setAttribute("aria-label", `${thread.messageCount} messages`);
    top.append(count);
  }
  top.append(time);
  copy.append(top, subject, detail);
  row.append(checkbox, avatar, copy);
  return { row, checkbox, avatar, avatarLabel, copy };
}

// One quiet line in the middle of an empty list. Loading says nothing: the old
// rows stay up, or placeholder rows do, until the mail is there.
function setStatus(status, text, empty = false) {
  status.textContent = text;
  status.classList.toggle("ml-empty-inbox", empty);
  status.classList.remove("ml-note-bad");
}

function inboxShell(el, titleText, fetchImpl, preload, onTrash) {
  el.textContent = "";
  el.className = "ml-list-pane ml-connected-list";
  const heading = document.createElement("h2");
  heading.className = "ml-connected-heading";
  heading.textContent = titleText;
  const status = document.createElement("p");
  status.className = "ml-note";
  status.setAttribute("role", "status");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "ml-btn ml-connected-retry";
  retry.textContent = "Try again";
  retry.hidden = true;
  const list = document.createElement("div");
  list.className = "ml-connected-rows";
  const toolbar = document.createElement("div");
  toolbar.className = "ml-list-toolbar ml-connected-toolbar";
  const selectAll = document.createElement("input");
  selectAll.type = "checkbox";
  selectAll.className = "ml-thread-check check";
  selectAll.setAttribute("aria-label", "Select all conversations shown");
  const actions = document.createElement("div");
  actions.className = "ml-list-bulk-actions";
  actions.hidden = true;
  const count = document.createElement("span");
  count.className = "ml-list-bulk-count";
  const unread = document.createElement("button");
  const archive = document.createElement("button");
  const trash = document.createElement("button");
  actions.append(count);
  for (const [button, label] of [[unread, "Mark unread"], [archive, "Archive"], [trash, "Trash"]]) {
    button.type = "button";
    button.className = "ml-btn";
    button.textContent = label;
    actions.append(button);
  }
  const move = moveButton(fetchImpl, () => {
    const accounts = new Set([...selected].map(key => {
      const t = visible.get(key).thread;
      return t.native ? null : t.accountId;
    }));
    return accounts.size === 1 ? [...accounts][0] : undefined;
  }, folderId => run("move", folderId));
  actions.append(move);
  for (const [button, icon, label] of [[unread, "mail", "Mark unread"], [archive, "archive", "Archive"],
    [trash, "trash", "Trash"], [move, "folder", "Move to folder"]]) {
    button.replaceChildren(lineIcon(icon));
    button.classList.add("ml-icon-btn");
    button.setAttribute("aria-label", label);
    button.title = label;
  }
  toolbar.append(selectAll, actions);
  const waiting = waitingRows();
  waiting.hidden = true;
  el.append(heading, toolbar, status, retry, list, waiting);

  const selected = new Set();
  const visible = new Map();
  let refresh = () => {};
  let busy = false;
  let loading = false;
  function paintWaiting() { waiting.hidden = !loading || visible.size > 0 || !!status.textContent; }
  function updateSelection() {
    count.textContent = `${selected.size} selected`;
    actions.hidden = !selected.size;
    toolbar.classList.toggle("ml-list-toolbar-active", selected.size > 0);
    selectAll.checked = visible.size > 0 && selected.size === visible.size;
    selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
    for (const [key, { row, checkbox, avatar, avatarLabel }] of visible) {
      const checked = selected.has(key);
      checkbox.checked = checked;
      row.classList.toggle("ml-connected-row-selected", checked);
      avatar.setAttribute("aria-pressed", String(checked));
      // Selected shows a CSS check mark (app.css) in place of the initial.
      avatar.textContent = checked ? "" : avatarLabel;
    }
  }
  function add(thread, onOpen) {
    const key = threadKey(thread);
    const elements = rowForThread(thread);
    let hold;
    let held = false;
    const cancelHold = () => { clearTimeout(hold?.timer); hold = null; };
    elements.copy.addEventListener("pointerdown", (event) => {
      held = false;
      cancelHold();
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      hold = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
        hold = null;
        if (!list.contains(elements.row)) return;
        held = true;
        selected.add(key);
        updateSelection();
      }, 480) };
    });
    elements.copy.addEventListener("pointermove", (event) => {
      if (hold && Math.max(Math.abs(event.clientX - hold.x), Math.abs(event.clientY - hold.y)) >= 10) cancelHold();
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      elements.copy.addEventListener(type, cancelHold);
    }
    // Claim horizontal motion before the browser handles history navigation.
    // A quick scroll, a cancelled touch or a long press must never trash mail.
    let start, distance = 0;
    const resetSwipe = () => {
      start = null;
      distance = 0;
      elements.row.style.removeProperty("--trash-distance");
    };
    elements.row.addEventListener("touchstart", event => {
      resetSwipe();
      if (event.touches.length === 1 && !busy && !selected.size) start = event.touches[0];
    }, { passive: true });
    elements.row.addEventListener("touchmove", event => {
      if (!start) return;
      if (event.touches.length !== 1 || held || !event.cancelable) return resetSwipe();
      const finger = event.touches[0];
      const dx = start.clientX - finger.clientX;
      const dy = Math.abs(finger.clientY - start.clientY);
      if (!distance && Math.max(Math.abs(dx), dy) < 7) return;
      if (!distance && dx <= dy) return resetSwipe();
      event.preventDefault();
      cancelHold();
      distance = Math.max(0, dx);
      elements.row.style.setProperty("--trash-distance", distance + "px");
    }, { passive: false });
    elements.row.addEventListener("touchcancel", resetSwipe);
    elements.row.addEventListener("touchend", event => {
      if (!start || !distance) return;
      event.preventDefault();
      const commit = distance >= Math.max(80, elements.row.clientWidth * 0.32);
      resetSwipe();
      if (!commit || busy || selected.size || !el.isConnected || visible.get(key)?.row !== elements.row) return;
      drop([thread]);
      onTrash([thread]);
    }, { passive: false });
    elements.copy.addEventListener("contextmenu", (event) => event.preventDefault());
    elements.copy.addEventListener("click", () => {
      if (held) { held = false; return; }
      if (selected.size) elements.avatar.click();
      else onOpen(thread);
    });
    visible.set(key, { ...elements, thread });
    elements.checkbox.addEventListener("change", () => {
      if (elements.checkbox.checked) selected.add(key); else selected.delete(key);
      updateSelection();
    });
    elements.avatar.addEventListener("click", () => {
      if (selected.has(key)) selected.delete(key); else selected.add(key);
      updateSelection();
    });
    list.append(elements.row);
    preload?.watch(elements.row, thread);
    updateSelection();
  }
  function clear() {
    preload?.reset();
    list.textContent = "";
    visible.clear();
    selected.clear();
    updateSelection();
  }
  selectAll.addEventListener("change", () => {
    selected.clear();
    if (selectAll.checked) for (const key of visible.keys()) selected.add(key);
    updateSelection();
  });
  async function act(thread, action, folderId) {
    if (thread.native) {
      const path = `/api/mail/threads/${encodeURIComponent(thread.id)}`;
      return fetchJson(fetchImpl, path, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "move" ? { folderId } : action === "archive" ? { folderId: "archive" } : { unread: true }),
      });
    }
    return fetchJson(fetchImpl, `/api/mail/accounts/${encodeURIComponent(thread.accountId)}/action`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: thread.id, action, folderId }),
    });
  }
  async function run(action, folderId) {
    if (!selected.size || busy) return;
    busy = true;
    move.disabled = unread.disabled = archive.disabled = trash.disabled = true;
    const chosen = [...selected].map((key) => visible.get(key)?.thread).filter(Boolean);
    const results = await Promise.allSettled(chosen.map((thread) => act(thread, action, folderId)));
    const failures = results.filter((result) => result.status === "rejected").length;
    busy = false;
    move.disabled = unread.disabled = archive.disabled = trash.disabled = false;
    await refresh();
    if (failures) {
      status.classList.add("ml-note-bad");
      status.textContent = `${failures} conversation${failures === 1 ? "" : "s"} couldn't be updated. Try again.`;
      retry.hidden = false;
    }
  }
  unread.addEventListener("click", () => run("unread"));
  archive.addEventListener("click", () => run("archive"));
  function drop(threads) {
    for (const thread of threads) {
      const key = threadKey(thread);
      visible.get(key)?.row.remove();
      visible.delete(key);
      selected.delete(key);
    }
    updateSelection();
    if (!visible.size && !status.textContent) setStatus(status, "No email yet", true);
    paintWaiting();
  }
  trash.addEventListener("click", () => {
    if (!selected.size || busy) return;
    const chosen = [...selected].map((key) => visible.get(key)?.thread).filter(Boolean);
    drop(chosen);
    onTrash(chosen);
  });
  return { heading, status, retry, list, add, clear, drop, setLoading(value) { loading = value; paintWaiting(); }, hasSelection: () => selected.size > 0, setRefresh(fn) { refresh = fn; } };
}

function folderTabs(el, status, initial, select) {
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
  function activate(folder) {
    inboxTab.setAttribute("aria-current", folder === "inbox" ? "page" : "false");
    sentTab.setAttribute("aria-current", folder === "sent" ? "page" : "false");
  }
  for (const [button, folder] of [[inboxTab, "inbox"], [sentTab, "sent"]]) {
    button.addEventListener("click", () => { activate(folder); select(folder); });
  }
  activate(initial);
}

export function mountConnectedInbox(el, { fetchImpl = fetch, preload, account, folder: selected = { id: "inbox", name: "Inbox" }, onFolder, onOpenThread,
  onTrash = (threads) => trashThreads(fetchImpl, threads) }) {
  const native = account.provider === "samuelos";
  const shell = inboxShell(el, selected.id.startsWith("provider:") ? selected.name : account.email, fetchImpl, preload, onTrash);
  const { status, retry, list } = shell;
  const more = document.createElement("button");
  more.type = "button";
  more.className = "ml-btn ml-connected-more";
  more.textContent = "Load more";
  more.hidden = true;
  el.append(more);
  let cursor = null;
  let folder = selected.id;
  let destroyed = false;
  let requestId = 0;

  function showCached() {
    const saved = getCachedInbox(`${account.id}:${folder}`);
    const cached = saved ?? (folder === "inbox"
      ? getCachedInbox("all")?.filter(row => native ? row.native : row.accountId === account.id)
      : null);
    // The combined list is capped. Only this mailbox can confirm it is empty.
    if (!saved && !cached?.length) return false;
    shell.clear();
    for (const thread of cached) shell.add(thread, onOpenThread);
    setStatus(status, cached.length ? "" : "No email yet", !cached.length);
    return true;
  }

  async function load(reset = false, background = false) {
    const currentRequest = ++requestId;
    const requestedAt = Date.now();
    if (reset) {
      cursor = null;
      if (!background) shell.clear();
    }
    more.disabled = true;
    retry.hidden = true;
    if (!background) setStatus(status, "");
    shell.setLoading(true);
    try {
      const query = new URLSearchParams({ folder });
      if (cursor) query.set("cursor", cursor);
      const result = await fetchJson(fetchImpl, native
        ? `/api/mail/threads?folder_id=${folder}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`
        : `/api/mail/accounts/${account.id}/inbox?${query}`);
      if (destroyed || currentRequest !== requestId) return;
      if (reset && background) shell.clear();
      const rows = withoutTrashed(result.threads.map((thread) => ({
        ...thread, native, accountId: native ? null : account.id, accountEmail: null,
      })), requestedAt);
      if (reset && result.partial) {
        const seen = new Set(rows.map(threadKey));
        for (const thread of getCachedInbox(`${account.id}:${folder}`) || []) {
          if (!seen.has(threadKey(thread))) rows.push(thread);
        }
      }
      for (const thread of rows) shell.add(thread, onOpenThread);
      if (reset && !result.partial) saveCachedInbox(`${account.id}:${folder}`, rows);
      cursor = result.nextCursor || result.next_cursor || null;
      more.hidden = !cursor;
      if (result.partial) setStatus(status, "Some conversations couldn't load. Try again to refresh this folder.");
      else if (list.childElementCount) setStatus(status, "");
      else setStatus(status, "No email yet", true);
      retry.hidden = !result.partial;
    } catch (err) {
      if (!destroyed && currentRequest === requestId) {
        setStatus(status, err.status === 409
          ? `Couldn't load ${folder === "inbox" ? "Inbox" : folder === "sent" ? "Sent" : selected.name}. Sign in again from Settings.`
          : `Couldn't load ${folder === "inbox" ? "Inbox" : folder === "sent" ? "Sent" : selected.name}. ${err.message}`);
        status.classList.add("ml-note-bad");
        retry.hidden = false;
      }
    } finally { if (currentRequest === requestId) { more.disabled = false; shell.setLoading(false); } }
  }
  folderTabs(el, status, folder, next => {
    if (onFolder) return onFolder({ id: next, name: next === "sent" ? "Sent" : "Inbox" });
    folder = next;
    more.hidden = true;
    load(true, showCached());
  });
  more.addEventListener("click", () => load());
  retry.addEventListener("click", () => load(true, true));
  shell.setRefresh(() => load(true, true));
  load(true, showCached());
  // A background refresh leaves a selection alone; one he asked for (`force`) runs.
  return { drop: shell.drop, refresh: ({ background = false, force = false } = {}) => background && !force && shell.hasSelection()
    ? Promise.resolve() : load(true, true), destroy: () => { destroyed = true; requestId++; } };
}

export function mountNativeInbox(el, options) {
  return mountConnectedInbox(el, { ...options, account: { ...options.account, provider: "samuelos" } });
}

export function mountAllInboxes(el, { fetchImpl = fetch, preload, onOpenNative, onOpenConnected,
  onTrash = (threads) => trashThreads(fetchImpl, threads) }) {
  const shell = inboxShell(el, "All inboxes", fetchImpl, preload, onTrash);
  const { status, retry } = shell;
  let destroyed = false;
  let requestId = 0;
  const key = "all";
  async function refresh({ background = false } = {}) {
    const cached = getCachedInbox(key) || [];
    const currentRequest = ++requestId;
    const requestedAt = Date.now();
    if (!background && !status.classList.contains("ml-empty-inbox")) setStatus(status, "");
    shell.setLoading(true);
    retry.hidden = true;
    try {
      const [accountsResult, addressesResult] = await Promise.all([
        fetchJson(fetchImpl, "/api/mail/accounts")
          .then((value) => ({ ...value, failed: false }))
          .catch((error) => ({ accounts: [], failed: true, error })),
        fetchJson(fetchImpl, "/api/mail/addresses").catch(() => ({ addresses: [] })),
      ]);
      if (destroyed || currentRequest !== requestId) return;
      const nativeEmail = addressesResult.addresses?.length === 1
        ? addressesResult.addresses[0].email || "LifeOS mail" : "LifeOS mail";
      const accounts = accountsResult.accounts || [];
      const sources = await Promise.allSettled([
        fetchJson(fetchImpl, "/api/mail/threads?folder_id=inbox"),
        ...accounts.map((account) => fetchJson(fetchImpl, `/api/mail/accounts/${account.id}/inbox`)),
      ]);
      if (destroyed || currentRequest !== requestId) return;
      let threads = [];
      const incompleteKeys = new Set();
      const failedDetails = [];
      let failed = 0;
      if (sources[0].status === "fulfilled") {
        if (!sources[0].value.partial) saveCachedInbox("samuelos:inbox",
          withoutTrashed((sources[0].value.threads || []).map(thread => ({ ...thread, native: true })), requestedAt));
        for (const thread of sources[0].value.threads || []) {
          threads.push({ ...thread, native: true, accountEmail: nativeEmail });
        }
        if (sources[0].value.partial) incompleteKeys.add("native");
      } else {
        failed++;
        incompleteKeys.add("native");
        failedDetails.push(`LifeOS mail ${failureReason(sources[0].reason)}`);
      }
      for (let i = 0; i < accounts.length; i++) {
        const account = accounts[i];
        const source = sources[i + 1];
        if (source.status === "fulfilled") {
          // Opening this account next shows its mail at once.
          if (!source.value.partial) saveCachedInbox(`${account.id}:inbox`, withoutTrashed((source.value.threads || [])
            .map((thread) => ({ ...thread, native: false, accountId: account.id, accountEmail: null })), requestedAt));
          for (const thread of source.value.threads || []) {
            threads.push({ ...thread, accountId: account.id, accountEmail: thread.accountEmail || account.email });
          }
          if (source.value.partial) incompleteKeys.add(account.id);
        } else {
          failed++;
          incompleteKeys.add(account.id);
          failedDetails.push(`${account.email} ${failureReason(source.reason)}`);
        }
      }
      if (accountsResult.failed) {
        failed++;
        failedDetails.push("connected accounts");
      }
      const partial = sources.some((source) => source.status === "fulfilled" && source.value.partial);
      if (failed || partial) {
        const seen = new Set(threads.map((thread) =>
          `${thread.native ? "native" : thread.accountId}:${thread.id}`));
        for (const thread of cached) {
          const keep = thread.native
            ? incompleteKeys.has("native")
            : (incompleteKeys.has(thread.accountId) || accountsResult.failed);
          const threadKey = `${thread.native ? "native" : thread.accountId}:${thread.id}`;
          if (keep && !seen.has(threadKey)) {
            seen.add(threadKey);
            threads.push(thread);
          }
        }
      }
      threads = withoutTrashed(threads, requestedAt);
      threads.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
      shell.clear();
      for (const thread of threads) shell.add(thread, thread.native ? onOpenNative : onOpenConnected);
      if ((!failed && !partial) || (!cached.length && threads.length)) saveCachedInbox(key, threads);
      setStatus(status, failed
        ? `${failed} inbox${failed === 1 ? "" : "es"} could not be loaded${failedDetails.length ? `: ${failedDetails.join("; ")}` : ""}.`
        : partial ? "Some conversations couldn't load. Try again to refresh."
        : threads.length ? "" : "No email yet", !failed && !partial && !threads.length);
      retry.hidden = !failed && !partial;
    } catch (err) {
      if (!destroyed && currentRequest === requestId) {
        setStatus(status, `Couldn't load all inboxes. ${err.message}`);
        status.classList.add("ml-note-bad");
        retry.hidden = false;
      }
    } finally { if (currentRequest === requestId) shell.setLoading(false); }
  }
  retry.addEventListener("click", refresh);
  shell.setRefresh(refresh);
  const saved = getCachedInbox(key);
  for (const thread of saved || []) shell.add(thread, thread.native ? onOpenNative : onOpenConnected);
  if (saved?.length === 0) setStatus(status, "No email yet", true);
  refresh({ background: !!saved });
  return { drop: shell.drop, refresh: (options = {}) => options.background && !options.force && shell.hasSelection()
    ? Promise.resolve() : refresh(options), destroy: () => { destroyed = true; requestId++; } };
}

export function mountConnectedThread(el, { fetchImpl = fetch, accountId, threadId, recent, preview, onBack, onReply, onTrash }) {
  el.textContent = "";
  el.className = "ml-thread-view";
  const head = document.createElement("div");
  head.className = "ml-thread-view-head";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "ml-btn ml-btn-back";
  back.replaceChildren(lineIcon("back", 14), "Mail");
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
  const move = moveButton(fetchImpl, () => accountId, folderId => act("move", folderId));
  actions.append(reply, move, archive, trash);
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
  let frameEvents = new AbortController();

  const key = JSON.stringify([accountId, threadId]);
  const query = encodeURIComponent(threadId);
  function paintMessages(messages, prepared) {
    list.textContent = "";
    messages.forEach((message, i) => {
      const bodyUrl = `/api/mail/accounts/${accountId}/body?thread=${query}&message=${encodeURIComponent(message.id)}`;
      list.append(renderMessage({ ...message, readAt: message.read ? 1 : null },
        i === messages.length - 1 || !message.read, bodyUrl,
        (attachment) => `/api/mail/accounts/${accountId}/attachment?thread=${query}&message=${encodeURIComponent(message.id)}&attachment=${encodeURIComponent(attachment.id)}`,
        frameEvents.signal, prepared));
    });
  }
  async function load() {
    frameEvents.abort();
    frameEvents = new AbortController();
    retry.hidden = true;
    error.textContent = "";
    const saved = recent?.get(key);
    subject.textContent = preview?.subject || saved?.thread.subject || "";
    list.textContent = "Loading conversation…";
    if (saved) paintMessages(saved.messages, saved.body);
    reply.disabled = true;
    try {
      const result = await fetchJson(fetchImpl, `/api/mail/accounts/${accountId}/thread?id=${query}`);
      if (destroyed) return;
      result.body = saved?.body;
      rememberThread(recent, key, result);
      thread = result.thread;
      messages = result.messages;
      subject.textContent = thread.subject || "(no subject)";
      if (!saved || !sameMessages(saved.messages, messages)) paintMessages(messages, result.body);
      reply.disabled = !messages.some((message) => message.direction === "in" && message.fromAddr);
    } catch (err) {
      if (destroyed) return;
      if (!saved) list.textContent = "";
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

  async function act(action, folderId) {
    error.textContent = "";
    archive.disabled = true;
    trash.disabled = true;
    try {
      await fetchJson(fetchImpl, `/api/mail/accounts/${accountId}/action`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId, action, folderId }),
      });
      onBack();
    } catch (err) {
      error.textContent = err.message;
      archive.disabled = false;
      trash.disabled = false;
    }
  }
  archive.addEventListener("click", () => act("archive"));
  trash.addEventListener("click", onTrash);
  return () => { destroyed = true; frameEvents.abort(); };
}
