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

export function renderMessage(m, expanded, bodyUrl = `/api/mail/messages/${m.id}/body`, attachmentUrl = (att) => `/api/mail/attachments/${att.id}/download`, frameSignal) {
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
  address.textContent = m.direction === "out" ? (m.to || m.toAddrs || "") : (m.fromAddr || "");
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

    const bodyWrap = document.createElement("div");
    bodyWrap.className = "ml-message-body";

    if (m.hasHtml) {
      const iframe = document.createElement("iframe");
      iframe.className = "ml-message-iframe";
      iframe.title = "Message contents";
      iframe.sandbox = EMAIL_FRAME_SANDBOX;
      iframe.src = bodyUrl;
      bodyWrap.append(iframe);
      if (typeof window !== "undefined") {
        window.addEventListener("message", (event) => {
          if (event.source !== iframe.contentWindow || event.data?.type !== "samuelos:mail-body-height") return;
          const height = event.data.height;
          if (!Number.isFinite(height) || height < 1 || height > 1000000) return;
          iframe.style.height = `${Math.ceil(height)}px`;
        }, frameSignal ? { signal: frameSignal } : undefined);
      }

      const loadImages = document.createElement("button");
      loadImages.type = "button";
      loadImages.className = "ml-btn ml-message-load-images";
      loadImages.textContent = "Load remote images";
      loadImages.addEventListener("click", () => {
        iframe.src = `${bodyUrl}${bodyUrl.includes("?") ? "&" : "?"}images=1`;
        loadImages.remove();
      });
      if (m.hasBlockedImages) bodyWrap.append(loadImages);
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

export function mountThreadView(el, { fetchImpl = fetch, threadId, onBack, onDeleted, onReply }) {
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
  actions.append(reply, archive, del);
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
    list.textContent = "Loading conversation…";
    try {
      const data = await fetchJson(fetchImpl, `/api/mail/threads/${threadId}`);
      if (destroyed) return;
      thread = data.thread;
      subjectEl.textContent = thread.subject || "(no subject)";
      if (thread.folderId === "trash") {
        del.textContent = "Restore";
        del.classList.remove("ml-btn-danger");
      }
      reply.disabled = data.messages.length === 0;
      list.textContent = "";
      data.messages.forEach((m, i) => {
        const expanded = i === data.messages.length - 1 || m.readAt == null;
        list.append(renderMessage(m, expanded, undefined, undefined, frameEvents.signal));
      });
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
      list.textContent = "";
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
