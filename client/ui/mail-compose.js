// Compose/reply. Attachments upload immediately per file (POST
// /api/mail/attachments) so a large file doesn't block typing the rest of
// the message; the send itself references the already-uploaded R2 keys
// (POST /api/mail/compose's `attachments` field).

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountCompose(el, { fetchImpl = fetch, prefill = {}, onSent, onCancel }) {
  el.textContent = "";
  el.className = "ml-compose";

  let disposed = false;
  const form = document.createElement("form");
  form.className = "ml-compose-form";
  const heading = document.createElement("h2");
  heading.className = "ml-compose-heading";
  heading.textContent = prefill.replyThreadId || prefill.inReplyToThreadId ? "Reply" : "New message";

  function labelFor(control, id, text) {
    control.id = id;
    const label = document.createElement("label");
    label.className = "ml-compose-label";
    label.htmlFor = id;
    label.textContent = text;
    return label;
  }

  const fromSelect = document.createElement("select");
  fromSelect.className = "ml-input";
  fromSelect.name = "from";

  const toInput = document.createElement("input");
  toInput.type = "text";
  toInput.className = "ml-input";
  toInput.placeholder = "name@example.com";
  toInput.name = "to";
  toInput.inputMode = "email";
  toInput.autocomplete = "off";
  toInput.required = true;
  toInput.value = Array.isArray(prefill.to) ? prefill.to.join(", ") : "";

  const ccInput = document.createElement("input");
  ccInput.type = "text";
  ccInput.className = "ml-input";
  ccInput.name = "cc";
  ccInput.inputMode = "email";

  const bccInput = document.createElement("input");
  bccInput.type = "text";
  bccInput.className = "ml-input";
  bccInput.name = "bcc";
  bccInput.inputMode = "email";

  const subjectInput = document.createElement("input");
  subjectInput.type = "text";
  subjectInput.className = "ml-input";
  subjectInput.name = "subject";
  subjectInput.value = prefill.subject ? `Re: ${prefill.subject.replace(/^Re:\s*/i, "")}` : "";

  const textArea = document.createElement("textarea");
  textArea.className = "ml-input ml-compose-body";
  textArea.name = "message";
  textArea.rows = 10;
  textArea.required = true;

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.className = "ml-compose-files";
  fileInput.name = "attachments";
  const fileLabel = labelFor(fileInput, "ml-compose-attachments", "Attachments");

  const fileList = document.createElement("div");
  fileList.className = "ml-compose-file-list";
  const uploaded = [];

  fileInput.addEventListener("change", async () => {
    for (const file of fileInput.files) {
      const row = document.createElement("p");
      row.className = "ml-note";
      row.textContent = `Uploading ${file.name}…`;
      fileList.append(row);
      try {
        const form2 = new FormData();
        form2.append("file", file);
        const res = await fetchImpl("/api/mail/attachments", { method: "POST", body: form2 });
        const att = await res.json();
        if (!res.ok) throw new Error(att.error || "upload failed");
        uploaded.push(att);
        row.textContent = `${file.name} (${att.size < 1048576 ? Math.ceil(att.size / 1024) + " KB" : (att.size / 1048576).toFixed(1) + " MB"})`;
      } catch (err) {
        row.className = "ml-note ml-note-bad";
        row.textContent = `${file.name}: ${err.message}`;
      }
    }
    fileInput.value = "";
  });

  const schedule = document.createElement("div");
  schedule.className = "ml-compose-schedule";
  const scheduleToggle = document.createElement("label");
  scheduleToggle.className = "ml-compose-schedule-toggle";
  const scheduleCheck = document.createElement("input");
  scheduleCheck.type = "checkbox";
  scheduleCheck.className = "check";
  const scheduleLabel = document.createElement("span");
  scheduleLabel.textContent = "Send later";
  scheduleToggle.append(scheduleCheck, scheduleLabel);
  const scheduleInput = document.createElement("input");
  scheduleInput.type = "datetime-local";
  scheduleInput.className = "ml-input ml-compose-schedule-input";
  scheduleInput.hidden = true;
  scheduleCheck.addEventListener("change", () => { scheduleInput.hidden = !scheduleCheck.checked; });
  schedule.append(scheduleToggle, scheduleInput);

  function selectedConnectedId() {
    return fromSelect.value.startsWith("connected:") ? fromSelect.value.slice("connected:".length) : null;
  }

  function updateAccountMode() {
    const connected = !!selectedConnectedId();
    send.disabled = !fromSelect.value;
    fileInput.disabled = connected;
    fileInput.hidden = connected;
    fileLabel.hidden = connected;
    schedule.hidden = connected;
    if (connected) { scheduleCheck.checked = false; scheduleInput.hidden = true; send.textContent = "Send"; }
  }

  const error = document.createElement("p");
  error.className = "ml-note ml-note-bad";
  error.setAttribute("role", "alert");

  const actions = document.createElement("div");
  actions.className = "ml-compose-actions";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "ml-btn";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", onCancel);
  const send = document.createElement("button");
  send.type = "submit";
  send.className = "ml-btn ml-btn-primary";
  send.textContent = "Send";
  send.disabled = true;
  scheduleCheck.addEventListener("change", () => {
    send.textContent = scheduleCheck.checked ? "Schedule send" : "Send";
  });
  actions.append(cancel, send);

  form.append(
    heading,
    labelFor(fromSelect, "ml-compose-from", "From"), fromSelect,
    labelFor(toInput, "ml-compose-to", "To"), toInput,
    labelFor(ccInput, "ml-compose-cc", "Cc"), ccInput,
    labelFor(bccInput, "ml-compose-bcc", "Bcc"), bccInput,
    labelFor(subjectInput, "ml-compose-subject", "Subject"), subjectInput,
    labelFor(textArea, "ml-compose-message", "Message"), textArea,
    fileLabel, fileInput,
    fileList, schedule, error, actions,
  );
  el.append(form);

  fetchJson(fetchImpl, "/api/mail/addresses")
    .then(({ addresses }) => {
      for (const addr of addresses) {
        const option = document.createElement("option");
        option.value = `native:${addr.id}`;
        option.textContent = addr.label ? `${addr.label} <${addr.localPart}>` : addr.localPart;
        fromSelect.append(option);
      }
      return fetchJson(fetchImpl, "/api/mail/accounts");
    })
    .then(({ accounts }) => {
      for (const account of accounts) {
        const option = document.createElement("option");
        option.value = `connected:${account.id}`;
        option.textContent = `${account.provider === "gmail" ? "Gmail" : "Outlook"} · ${account.email}`;
        if (account.status !== "connected") option.disabled = true;
        fromSelect.append(option);
      }
      if (prefill.connectedAccountId) fromSelect.value = `connected:${prefill.connectedAccountId}`;
      updateAccountMode();
    })
    .catch((err) => {
      console.error("failed to load from addresses:", err);
      error.textContent = "Couldn't load sending addresses. Close this message and try again.";
      updateAccountMode();
    });

  fromSelect.addEventListener("change", updateAccountMode);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (send.disabled) return;
    error.textContent = "";
    if (!fromSelect.value) { error.textContent = "Choose a sending address first."; return; }
    if (scheduleCheck.checked && !scheduleInput.value) {
      error.textContent = "pick a date and time, or turn off Send later";
      return;
    }
    if (selectedConnectedId() && uploaded.length) {
      error.textContent = "Remove the uploaded files or choose a LifeOS address. Connected-account attachments are not available yet.";
      return;
    }
    send.disabled = true;
    const editing = [...form.elements].filter(field => field !== cancel && !field.disabled);
    for (const field of editing) field.disabled = true;
    const sendLabel = send.textContent;
    send.textContent = scheduleCheck.checked ? "Scheduling…" : "Sending…";
    try {
      const payload = {
        fromAddressId: fromSelect.value.startsWith("native:") ? fromSelect.value.slice(7) : null,
        to: toInput.value.split(",").map((s) => s.trim()).filter(Boolean),
        cc: ccInput.value.split(",").map((s) => s.trim()).filter(Boolean),
        bcc: bccInput.value.split(",").map((s) => s.trim()).filter(Boolean),
        subject: subjectInput.value,
        text: textArea.value,
        attachments: uploaded.map((a) => ({ r2Key: a.r2Key, filename: a.filename, mime: a.mime, size: a.size })),
      };
      if (prefill.inReplyToThreadId) payload.inReplyToThreadId = prefill.inReplyToThreadId;
      if (scheduleCheck.checked) payload.scheduledAt = Math.floor(new Date(scheduleInput.value).getTime() / 1000);
      if (prefill.replyThreadId) payload.replyThreadId = prefill.replyThreadId;
      if (prefill.replyMessageId) payload.replyMessageId = prefill.replyMessageId;
      const endpoint = selectedConnectedId()
        ? `/api/mail/accounts/${selectedConnectedId()}/send` : "/api/mail/compose";
      await fetchJson(fetchImpl, endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!disposed) onSent();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      for (const field of editing) field.disabled = false;
      send.disabled = false;
      send.textContent = sendLabel;
    }
  });

  return () => { disposed = true; };
}
