import { moveButton } from "./mail-move.js";
// The open thread: every message top to bottom, collapsed to a header line
// except the most recent and any unread ones (so a long thread doesn't
// require scrolling past messages already read). HTML bodies render in a
// sandboxed iframe pointed at the CSP-scoped body endpoint (src, never
// srcdoc -- see src/api/mail.js's handleMessageBody and the design doc §7.4).

import { EMAIL_FRAME_SANDBOX } from "./email-frame.js";
import { lineIcon } from "./line-icon.js";

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// LifeOS mail stores recipients as a JSON array; Gmail and Outlook send one
// comma-joined string. Show either as "a@x, b@y".
function recipientText(value) {
  if (!value) return "";
  try {
    const list = JSON.parse(value);
    if (Array.isArray(list)) return list.join(", ");
  } catch { /* already plain text */ }
  return String(value);
}

export function renderMessage(m, expanded, bodyUrl = `/api/mail/messages/${m.id}/body`, attachmentUrl = (att) => `/api/mail/attachments/${att.id}/download`, frameSignal, prepared) {
  const wrap = document.createElement("div");
  wrap.className = expanded ? "ml-message ml-message-open" : "ml-message";

  const head = document.createElement("button");
  head.type = "button";
  head.className = "ml-message-head";
  head.setAttribute("aria-expanded", String(expanded));
  const avatar = document.createElement("span");
  avatar.className = "ml-message-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = (m.direction === "out" ? "Y" : m.fromName || m.fromAddr || "?")
    .trim().match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase() || "?";
  const identity = document.createElement("span");
  identity.className = "ml-message-identity";
  const from = document.createElement("span");
  from.className = "ml-message-from";
  from.textContent = m.direction === "out" ? "You" : (m.fromName || m.fromAddr || "Unknown sender");
  const address = document.createElement("span");
  address.className = "ml-message-address";
  address.textContent = m.direction === "out" ? recipientText(m.to || m.toAddrs) : (m.fromAddr || "");
  identity.append(from, address);
  const time = document.createElement("span");
  time.className = "ml-message-time";
  time.textContent = new Date(m.createdAt * 1000).toLocaleString();
  head.append(avatar, identity, time);
  wrap.append(head);

  const content = document.createElement("div");
  content.id = `ml-message-content-${m.id}`;
  content.hidden = !expanded;
  head.setAttribute("aria-controls", content.id);
  wrap.append(content);

  let contentMounted = false;
  function mountContent() {
    if (contentMounted) return;
    contentMounted = true;

    for (const [label, value] of [["Cc", m.cc || m.ccAddrs], ["Bcc", m.bcc || m.bccAddrs]]) {
      const people = recipientText(value);
      if (!people) continue;
      const row = document.createElement("p");
      row.className = "ml-message-recipients";
      row.textContent = `${label}: ${people}`;
      content.append(row);
    }

    const bodyWrap = document.createElement("div");
    bodyWrap.className = "ml-message-body";

    if (m.hasHtml) {
      const iframe = document.createElement("iframe");
      iframe.className = "ml-message-iframe";
      iframe.title = "Message contents";
      iframe.sandbox = EMAIL_FRAME_SANDBOX;
      // Keep the frame measurable while it lays out. Reveal on first layout;
      // a remote image server must never block reading.
      iframe.className += " ml-message-pending";
      const ready = prepared?.id === m.id ? prepared : null;
      const direct = `${bodyUrl}${bodyUrl.includes("?") ? "&" : "?"}images=1`;
      iframe.src = ready ? ready.frame : direct;
      bodyWrap.append(iframe);
      if (typeof window !== "undefined") {
        let timer;
        let measured = false;
        const failed = () => {
          clearTimeout(timer);
          const fallback = document.createElement("pre");
          fallback.className = "ml-message-plain";
          fallback.textContent = m.textBody || "Couldn’t load this message.";
          bodyWrap.replaceChildren(fallback);
        };
        const once = { once: true, signal: frameSignal };
        const watchDirect = () => {
          iframe.addEventListener("error", failed, once);
          iframe.addEventListener("load", () => {
            // A failed HTTP response also fires load, but has no sizing script.
            if (!measured) timer = setTimeout(failed, 1000);
          }, once);
        };
        if (ready) {
          // If the prepared copy can't be shown, load the message normally.
          timer = setTimeout(() => { iframe.src = direct; watchDirect(); }, 1500);
        } else watchDirect();
        frameSignal?.addEventListener("abort", () => clearTimeout(timer), { once: true });
        window.addEventListener("message", (event) => {
          if (!iframe.contentWindow || event.source !== iframe.contentWindow) return;
          if (event.data?.type === "samuelos:mail-frame-ready" && ready) {
            // The frame's origin is opaque, so "*" is the only target it accepts.
            iframe.contentWindow.postMessage({ mailHtml: ready.html }, "*");
            return;
          }
          if (event.data?.type !== "samuelos:mail-body-height") return;
          const height = event.data.height;
          if (!Number.isFinite(height) || height < 1 || height > 1000000) return;
          iframe.style.height = `${Math.ceil(height)}px`;
          if (measured) return;
          measured = true;
          clearTimeout(timer);
          iframe.classList.remove("ml-message-pending");
        }, frameSignal ? { signal: frameSignal } : undefined);
      }
    } else {
      const pre = document.createElement("pre");
      pre.className = "ml-message-plain";
      pre.textContent = m.textBody || "(no text body)";
      bodyWrap.append(pre);
    }
    content.append(bodyWrap);

    if (m.attachments && m.attachments.length) {
      const list = document.createElement("div");
      list.className = "ml-message-attachments";
      for (const att of m.attachments) {
        const link = document.createElement("a");
        link.className = "ml-message-attachment";
        link.href = attachmentUrl(att);
        const name = document.createElement("span");
        name.textContent = att.filename;
        const detail = document.createElement("span");
        detail.className = "ml-message-attachment-detail";
        detail.textContent = `${att.mime} · ${formatSize(att.size)}`;
        link.append(name, detail);
        list.append(link);
      }
      content.append(list);
    }

    if (m.status === "failed") {
      const failed = document.createElement("p");
      failed.className = "ml-note ml-note-bad";
      failed.textContent = `Send failed: ${m.error || "unknown error"}`;
      content.append(failed);
    } else if (m.scheduledAt && !m.status) {
      const scheduled = document.createElement("p");
      scheduled.className = "ml-note";
      scheduled.textContent = `Scheduled for ${new Date(m.scheduledAt * 1000).toLocaleString()}`;
      content.append(scheduled);
    }
  }

  if (expanded) mountContent();
  head.addEventListener("click", () => {
    const opening = !wrap.classList.contains("ml-message-open");
    if (opening) mountContent();
    wrap.classList.toggle("ml-message-open", opening);
    content.hidden = !opening;
    head.setAttribute("aria-expanded", String(opening));
  });

  return wrap;
}

export function rememberThread(recent, key, result) {
  if (!recent) return;
  recent.delete(key);
  recent.set(key, result);
  if (recent.size > 40) recent.delete(recent.keys().next().value);
}

// Opening a message marks it read. That alone is no reason to redraw it.
export function sameMessages(a, b) {
  const content = (messages) => JSON.stringify(messages, (name, value) => name === "read" || name === "readAt" ? undefined : value);
  return content(a) === content(b);
}

export function mountThreadView(el, { fetchImpl = fetch, threadId, recent, preview, onBack, onDeleted, onReply }) {
  el.textContent = "";
  el.className = "ml-thread-view";

  const header = document.createElement("div");
  header.className = "ml-thread-view-head";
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
  const del = document.createElement("button");
  del.type = "button";
  del.className = "ml-btn ml-btn-danger";
  del.textContent = "Trash";
  const move = moveButton(fetchImpl, () => null, async folderId => {
    await fetchJson(fetchImpl, "/api/mail/threads/" + encodeURIComponent(threadId), {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ folderId }),
    });
    onBack();
  });
  actions.append(reply, move, archive, del);
  header.append(back, actions);

  const subjectEl = document.createElement("h2");
  subjectEl.className = "ml-thread-subject-head";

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

  el.append(header, subjectEl, error, retry, list);

  let thread = null;
  let replyTo = [];
  let destroyed = false;
  let frameEvents = new AbortController();

  async function load() {
    frameEvents.abort();
    frameEvents = new AbortController();
    error.textContent = "";
    retry.hidden = true;
    reply.disabled = true;
    const saved = recent?.get(threadId);
    subjectEl.textContent = preview?.subject || saved?.thread.subject || "";
    list.textContent = "Loading conversation…";
    if (saved) {
      list.textContent = "";
      saved.messages.forEach((m, i) => list.append(renderMessage(m, i === saved.messages.length - 1 || m.readAt == null, undefined, undefined, frameEvents.signal, saved.body)));
    }
    try {
      const data = await fetchJson(fetchImpl, `/api/mail/threads/${threadId}`);
      if (destroyed) return;
      data.body = saved?.body;
      rememberThread(recent, threadId, data);
      thread = data.thread;
      subjectEl.textContent = thread.subject || "(no subject)";
      if (thread.folderId === "trash") {
        del.textContent = "Restore";
        del.classList.remove("ml-btn-danger");
      }
      reply.disabled = data.messages.length === 0;
      if (!saved || !sameMessages(saved.messages, data.messages)) {
        list.textContent = "";
        data.messages.forEach((m, i) => {
          const expanded = i === data.messages.length - 1 || m.readAt == null;
          list.append(renderMessage(m, expanded, undefined, undefined, frameEvents.signal, data.body));
        });
      }
      // Reply targets whoever the other party is: the sender of their last
      // message to us, or -- if we sent last and they haven't replied yet --
      // the same recipients we already sent to.
      const last = data.messages[data.messages.length - 1];
      if (last) {
        replyTo = last.direction === "in"
          ? [last.fromAddr].filter(Boolean)
          : JSON.parse(last.toAddrs || "[]");
      }
      // GET /threads/:id marks inbound messages read server-side. Tell the
      // dashboard card so its installed-app badge loses those messages now,
      // rather than waiting for another push or a full-page reload.
      if (typeof window !== "undefined") window.dispatchEvent(new Event("samuelos:mail-change"));
    } catch (err) {
      if (destroyed) return;
      console.error("thread view failed to load:", err);
      if (!saved) list.textContent = "";
      error.textContent = "Couldn't load this conversation.";
      retry.hidden = false;
    }
  }
  retry.addEventListener("click", load);
  load();

  reply.addEventListener("click", () => { if (thread) onReply(thread, replyTo); });

  archive.addEventListener("click", async () => {
    try {
      const { folders } = await fetchJson(fetchImpl, "/api/mail/folders");
      const archiveFolder = folders.find((f) => f.isSystem && f.name === "Archive");
      if (!archiveFolder) return;
      await fetchJson(fetchImpl, `/api/mail/threads/${threadId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folderId: archiveFolder.id }),
      });
      onBack();
    } catch (err) {
      console.error("archive failed:", err);
      error.textContent = "Couldn't archive this conversation. Try again.";
    }
  });

  let armedDelete = false;
  del.addEventListener("click", async () => {
    if (thread?.folderId === "trash") {
      try {
        await fetchJson(fetchImpl, `/api/mail/threads/${threadId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ folderId: "inbox" }),
        });
        onBack();
      } catch (err) {
        console.error("restore failed:", err);
        error.textContent = "Couldn't restore this conversation. Try again.";
      }
      return;
    }
    if (!armedDelete) {
      armedDelete = true;
      del.textContent = "Confirm trash";
      del.classList.add("ml-btn-armed");
      return;
    }
    del.disabled = true;
    try {
      await fetchJson(fetchImpl, `/api/mail/threads/${threadId}`, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      console.error("delete failed:", err);
      error.textContent = "Couldn't move this conversation to Trash. Try again.";
    } finally {
      del.disabled = false;
    }
  });

  return () => { destroyed = true; frameEvents.abort(); };
}
