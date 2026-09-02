// The message view: sandboxed iframe for HTML bodies (deferred remote
// images via data-mail-src, never auto-loaded -- src/lib/sanitize.js
// already stripped src into that attribute server-side; this is the client
// half, matching My Email's message view), monospace plain-text toggle,
// attachment metadata list (no download link -- nothing is stored).

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

// Rewrites every data-mail-src into a real src, and wires the injected
// "load images" affordance -- run inside the iframe's own document via a
// srcdoc script tag would violate the app's CSP (script-src 'self' only,
// and the iframe has no way to inherit that origin's script). Instead the
// PARENT frame walks the iframe's contentDocument directly, which is same-
// origin (srcdoc inherits the parent's origin) and therefore CSP-exempt for
// DOM manipulation (this is not executing injected script, only setting
// attributes).
function revealImages(iframeDoc) {
  for (const img of iframeDoc.querySelectorAll("img[data-mail-src]")) {
    img.setAttribute("src", img.getAttribute("data-mail-src"));
  }
}

export function mountMessageView(el, { fetchImpl = fetch, messageId, onBack, onDeleted }) {
  el.textContent = "";
  el.className = "tm-message-view";

  const header = document.createElement("div");
  header.className = "tm-message-header";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "tm-message-back";
  back.textContent = "Back";
  back.addEventListener("click", onBack);
  const del = document.createElement("button");
  del.type = "button";
  del.className = "tm-message-delete";
  del.textContent = "Delete";
  const delError = document.createElement("span");
  delError.className = "tm-message-delete-error";
  header.append(back, del, delError);

  const meta = document.createElement("div");
  meta.className = "tm-message-meta";

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "tm-message-toggle";
  toggle.textContent = "Plain text";
  toggle.hidden = true;

  const bodyWrap = document.createElement("div");
  bodyWrap.className = "tm-message-body";

  const attachmentsList = document.createElement("div");
  attachmentsList.className = "tm-message-attachments";

  el.append(header, meta, toggle, bodyWrap, attachmentsList);

  let htmlMode = true;
  let message = null;

  function renderBody() {
    bodyWrap.textContent = "";
    if (htmlMode && message.htmlBody) {
      const iframe = document.createElement("iframe");
      iframe.className = "tm-message-iframe";
      iframe.sandbox = ""; // no allow-scripts, no allow-same-origin -- fully locked down
      iframe.srcdoc = message.htmlBody;
      bodyWrap.append(iframe);

      const loadImages = document.createElement("button");
      loadImages.type = "button";
      loadImages.className = "tm-message-load-images";
      loadImages.textContent = "Load remote images";
      loadImages.addEventListener("click", () => {
        revealImages(iframe.contentDocument);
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

  // Two-step confirm, same pattern as the address pane's delete: arm on
  // first click, then require a second click to actually fire the request.
  // A failed DELETE surfaces its message next to the button and disarms
  // rather than leaving the button stuck on "Sure?" with no feedback.
  let armedDelete = false;
  del.addEventListener("click", async () => {
    if (!armedDelete) {
      armedDelete = true;
      del.textContent = "Sure?";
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
    } finally {
      del.disabled = false;
    }
  });

  fetchJson(fetchImpl, `/api/tempmail/messages/${messageId}`)
    .then(({ message: m, attachments }) => {
      message = m;
      const from = document.createElement("p");
      from.className = "tm-message-from";
      from.textContent = `${m.fromName || m.fromAddr || "Unknown sender"} <${m.fromAddr || "?"}>`;
      const subject = document.createElement("p");
      subject.className = "tm-message-subject";
      subject.textContent = m.subject || "(no subject)";
      meta.append(from, subject);

      toggle.hidden = !m.htmlBody;
      renderBody();

      attachmentsList.textContent = "";
      for (const att of attachments) {
        const row = document.createElement("p");
        row.className = "tm-message-attachment";
        row.textContent = `${att.filename} (${att.mime}, ${att.size} bytes)`;
        attachmentsList.append(row);
      }
    })
    .catch((err) => {
      meta.textContent = "";
      const error = document.createElement("p");
      error.className = "tm-message-error";
      error.textContent = "Couldn't load this message.";
      meta.append(error);
      console.error("message view failed to load:", err);
    });

  return () => {};
}
