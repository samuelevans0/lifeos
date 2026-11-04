// The message view: sandboxed iframe for HTML bodies (deferred remote
// images via data-mail-src, never auto-loaded -- src/lib/sanitize.js
// already stripped src into that attribute server-side; this is the client
// half, matching My Email's message view), monospace plain-text toggle,
// attachment metadata list (no download link -- nothing is stored).

import { EMAIL_FRAME_SANDBOX } from "./email-frame.js";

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

export function mountMessageView(el, { fetchImpl = fetch, messageId, onBack, onDeleted }) {
  el.textContent = "";
  el.className = "tm-message";

  const header = document.createElement("div");
  header.className = "tm-message-head";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "tm-btn tm-btn-back";
  back.textContent = "← Inbox";
  back.addEventListener("click", onBack);

  const headActions = document.createElement("div");
  headActions.className = "tm-message-head-actions";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "tm-btn";
  toggle.textContent = "Plain text";
  toggle.hidden = true;
  const del = document.createElement("button");
  del.type = "button";
  del.className = "tm-btn tm-btn-danger";
  del.textContent = "Delete";
  headActions.append(toggle, del);
  header.append(back, headActions);

  const sheet = document.createElement("div");
  sheet.className = "tm-message-sheet";

  const meta = document.createElement("div");
  meta.className = "tm-message-meta";
  const loadingNote = document.createElement("p");
  loadingNote.className = "tm-note";
  loadingNote.textContent = "Loading message…";
  meta.append(loadingNote);

  const delError = document.createElement("p");
  delError.className = "tm-note tm-note-bad";

  const bodyWrap = document.createElement("div");
  bodyWrap.className = "tm-message-body";

  const attachmentsList = document.createElement("div");
  attachmentsList.className = "tm-message-attachments";

  sheet.append(meta, delError, bodyWrap, attachmentsList);
  el.append(header, sheet);

  let htmlMode = true;
  let message = null;

  function renderBody() {
    bodyWrap.textContent = "";
    if (htmlMode && message.htmlBody) {
      const iframe = document.createElement("iframe");
      iframe.className = "tm-message-iframe";
      iframe.title = "Message contents";
      iframe.sandbox = EMAIL_FRAME_SANDBOX;
      iframe.src = `/api/tempmail/messages/${messageId}/body`;
      bodyWrap.append(iframe);

      const loadImages = document.createElement("button");
      loadImages.type = "button";
      loadImages.className = "tm-btn tm-message-load-images";
      loadImages.textContent = "Load remote images";
      loadImages.addEventListener("click", () => {
        iframe.src = `/api/tempmail/messages/${messageId}/body?images=1`;
        loadImages.remove();
      });
      bodyWrap.append(loadImages);
    } else {
      const pre = document.createElement("pre");
      pre.className = "tm-message-plain";
      pre.textContent = message.textBody || "(no text body)";
      bodyWrap.append(pre);
    }
  }

  toggle.addEventListener("click", () => {
    htmlMode = !htmlMode;
    toggle.textContent = htmlMode ? "Plain text" : "Rendered";
    renderBody();
  });

  // Two-step confirm, same pattern as the inbox's address delete: arm on
  // first click, then require a second click to actually fire the request.
  // A failed DELETE surfaces its message under the header and disarms
  // rather than leaving the button stuck on "Sure?" with no feedback.
  let armedDelete = false;
  del.addEventListener("click", async () => {
    if (!armedDelete) {
      armedDelete = true;
      del.textContent = "Confirm delete";
      del.classList.add("tm-btn-armed");
      delError.textContent = "";
      return;
    }
    del.disabled = true;
    delError.textContent = "";
    try {
      await fetchJson(fetchImpl, `/api/tempmail/messages/${messageId}`, { method: "DELETE" });
      onDeleted();
    } catch (err) {
      delError.textContent = err.message;
      armedDelete = false;
      del.textContent = "Delete";
      del.classList.remove("tm-btn-armed");
    } finally {
      del.disabled = false;
    }
  });

  fetchJson(fetchImpl, `/api/tempmail/messages/${messageId}`)
    .then(({ message: m, attachments }) => {
      message = m;
      meta.textContent = "";
      const subject = document.createElement("h2");
      subject.className = "tm-message-subject";
      subject.textContent = m.subject || "(no subject)";
      const from = document.createElement("p");
      from.className = "tm-message-from";
      const fromName = document.createElement("strong");
      fromName.textContent = m.fromName || m.fromAddr || "Unknown sender";
      const fromAddr = document.createElement("span");
      fromAddr.className = "tm-message-from-addr";
      fromAddr.textContent = m.fromAddr || "?";
      from.append(fromName, fromAddr);
      meta.append(subject, from);

      toggle.hidden = !m.htmlBody;
      renderBody();

      attachmentsList.textContent = "";
      for (const att of attachments) {
        const row = document.createElement("p");
        row.className = "tm-message-attachment";
        const name = document.createElement("span");
        name.textContent = att.filename;
        const detail = document.createElement("span");
        detail.className = "tm-message-attachment-detail";
        detail.textContent = `${att.mime} · ${formatSize(att.size)}`;
        row.append(name, detail);
        attachmentsList.append(row);
      }
    })
    .catch((err) => {
      meta.textContent = "";
      const error = document.createElement("p");
      error.className = "tm-note tm-note-bad";
      error.textContent = "Couldn't load this message.";
      meta.append(error);
      console.error("message view failed to load:", err);
    });

  return () => {};
}
