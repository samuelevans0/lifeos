import { fromBase64Url, toBase64Url } from "./mail-oauth.js";
import { sanitizeHtml } from "./sanitize.js";
import { HttpError } from "./http.js";
import { decodeMailText } from "./mail-text.js";

const dec = new TextDecoder();
const BACKFILL_DAYS = 30;

function gmailHeader(message, name) {
  return message.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "";
}

function decodeGmailBody(data) {
  if (!data) return "";
  return dec.decode(fromBase64Url(data));
}

function gmailParts(payload, found = { text: "", html: "" }) {
  if (!payload) return found;
  if (payload.mimeType === "text/plain" && !found.text) found.text = decodeGmailBody(payload.body?.data);
  if (payload.mimeType === "text/html" && !found.html) found.html = decodeGmailBody(payload.body?.data);
  for (const part of payload.parts || []) gmailParts(part, found);
  return found;
}

function gmailAttachments(payload, found = []) {
  if (!payload) return found;
  if (payload.filename && payload.body?.attachmentId) {
    found.push({
      id: payload.body.attachmentId,
      filename: payload.filename,
      mime: payload.mimeType || "application/octet-stream",
      size: Number(payload.body.size) || 0,
    });
  }
  for (const part of payload.parts || []) gmailAttachments(part, found);
  return found;
}

function splitAddress(value) {
  const match = String(value || "").match(/^(.*?)\s*<([^<>]+)>$/);
  return match
    ? { name: match[1].replace(/^"|"$/g, "").trim(), address: match[2].trim() }
    : { name: "", address: String(value || "").trim() };
}

export async function normalizeGmailMessage(message) {
  const parts = gmailParts(message.payload);
  const from = splitAddress(gmailHeader(message, "From"));
  const text = parts.text.slice(0, 256 * 1024);
  const html = parts.html ? await sanitizeHtml(parts.html.slice(0, 256 * 1024)) : "";
  const attachments = gmailAttachments(message.payload);
  return {
    id: message.id, threadId: message.threadId, subject: gmailHeader(message, "Subject") || "(no subject)",
    fromName: from.name, fromAddr: from.address, to: gmailHeader(message, "To"),
    cc: gmailHeader(message, "Cc"), bcc: gmailHeader(message, "Bcc"), messageId: gmailHeader(message, "Message-ID"),
    textBody: text, htmlBody: html, snippet: decodeMailText(message.snippet || text.slice(0, 140)),
    read: !(message.labelIds || []).includes("UNREAD"),
    direction: (message.labelIds || []).includes("SENT") ? "out" : "in",
    createdAt: Math.floor(Number(message.internalDate || Date.now()) / 1000),
    hasAttachments: attachments.length > 0, attachments,
  };
}

export async function normalizeOutlookMessage(message, accountEmail = "", { sent = false } = {}) {
  const from = message.from?.emailAddress || {};
  const isHtml = message.body?.contentType?.toLowerCase() === "html";
  const content = String(message.body?.content || "").slice(0, 256 * 1024);
  const fromAccount = !!accountEmail && from.address?.toLowerCase() === accountEmail.toLowerCase();
  return {
    id: message.id, threadId: message.conversationId || message.id,
    subject: message.subject || "(no subject)", fromName: from.name || "", fromAddr: from.address || "",
    to: (message.toRecipients || []).map((r) => r.emailAddress?.address).filter(Boolean).join(", "),
    cc: (message.ccRecipients || []).map((r) => r.emailAddress?.address).filter(Boolean).join(", "),
    bcc: (message.bccRecipients || []).map((r) => r.emailAddress?.address).filter(Boolean).join(", "),
    messageId: message.internetMessageId || "",
    textBody: isHtml ? (message.bodyPreview || "") : content,
    htmlBody: isHtml ? await sanitizeHtml(content) : "",
    snippet: decodeMailText(message.bodyPreview || (isHtml ? "" : content.slice(0, 140))),
    read: !!message.isRead,
    direction: sent || fromAccount ? "out" : "in",
    createdAt: Math.floor(new Date(message.receivedDateTime || message.sentDateTime || Date.now()).getTime() / 1000),
    hasAttachments: !!message.hasAttachments, attachments: [],
  };
}

async function providerJson(url, token, fetchImpl = fetch, init = {}) {
  const request = {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      ...(url.startsWith("https://graph.microsoft.com/") ? { Prefer: 'IdType="ImmutableId"' } : {}),
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...init.headers,
    },
  };
  const isRead = (init.method || "GET").toUpperCase() === "GET";
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetchImpl(url, request);
    } catch {
      if (!isRead || attempt >= 2) throw new HttpError(502, "mail provider is temporarily unavailable");
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
      continue;
    }
    if (response.ok) {
      if (response.status === 204 || response.status === 202) return {};
      try { return await response.json(); }
      catch { throw new HttpError(502, "mail provider returned an invalid response"); }
    }
    if (response.status === 401) throw new HttpError(409, "sign in to this mail account again");
    if (response.status === 404) throw new HttpError(404, "mail message not found at provider");
    if (isRead && attempt < 2 && (response.status === 429 || response.status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
      continue;
    }
    throw new HttpError(502, `mail provider request failed (${response.status})`);
  }
}

function dateFloor(now = Date.now()) {
  return new Date(now - BACKFILL_DAYS * 86400000).toISOString();
}

export async function listProviderInbox(account, token, { cursor, folder = "inbox", fetchImpl = fetch } = {}) {
  const folderId = folder.startsWith("provider:") ? folder.slice(9) : null;
  if (!folderId && folder !== "inbox" && folder !== "sent") throw new Error("unsupported folder");
  if (account.provider === "gmail") {
    const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/threads");
    url.searchParams.set("labelIds", folderId || (folder === "inbox" ? "INBOX" : "SENT"));
    if (["TRASH", "SPAM"].includes(folderId)) url.searchParams.set("includeSpamTrash", "true");
    if (folder === "inbox") url.searchParams.set("q", `after:${Math.floor((Date.now() - BACKFILL_DAYS * 86400000) / 1000)}`);
    url.searchParams.set("maxResults", "25");
    if (cursor) url.searchParams.set("pageToken", cursor);
    const page = await providerJson(url.toString(), token, fetchImpl);
    const threads = [];
    let failedCount = 0;
    let firstError;
    const listed = page.threads || [];
    for (let offset = 0; offset < listed.length; offset += 8) {
      const batch = await Promise.allSettled(listed.slice(offset, offset + 8).map(async ({ id }) => {
        const result = await providerJson(`https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject`, token, fetchImpl);
        const messages = await Promise.all((result.messages || []).map(normalizeGmailMessage));
        return summarizeThread(account, id, messages);
      }));
      for (const item of batch) {
        if (item.status === "fulfilled") {
          if (item.value) threads.push(item.value);
        } else {
          if (item.reason instanceof HttpError && item.reason.status === 409) throw item.reason;
          failedCount++;
          firstError ||= item.reason;
        }
      }
    }
    if (failedCount && !threads.length) throw firstError;
    return {
      threads: threads.sort((a, b) => b.lastMessageAt - a.lastMessageAt),
      nextCursor: page.nextPageToken || null,
      partial: failedCount > 0,
    };
  }

  let url;
  if (cursor) {
    url = new URL(cursor);
    if (url.origin !== "https://graph.microsoft.com" || !url.pathname.startsWith("/v1.0/me/mailFolders/")) {
      throw new Error("invalid mail page cursor");
    }
  } else {
    url = new URL(`https://graph.microsoft.com/v1.0/me/mailFolders/${folderId ? encodeURIComponent(folderId) : folder === "inbox" ? "inbox" : "sentitems"}/messages`);
    url.searchParams.set("$select", "id,conversationId,subject,from,toRecipients,ccRecipients,isRead,receivedDateTime,sentDateTime,bodyPreview,hasAttachments");
    const dateField = folder === "sent" ? "sentDateTime" : "receivedDateTime";
    if (folder === "inbox") url.searchParams.set("$filter", `${dateField} ge ${dateFloor()}`);
    url.searchParams.set("$orderby", `${dateField} desc`);
    url.searchParams.set("$top", "25");
  }
  const page = await providerJson(url.toString(), token, fetchImpl);
  const groups = new Map();
  for (const row of page.value || []) {
    // Everything returned by the sent-items folder is outgoing, even when
    // the Hotmail/Outlook account sent it from a different alias.
    const message = await normalizeOutlookMessage(row, account.email, { sent: folder === "sent" });
    if (!groups.has(message.threadId)) groups.set(message.threadId, []);
    groups.get(message.threadId).push(message);
  }
  return {
    threads: [...groups].map(([id, messages]) => summarizeThread(account, id, messages))
      .filter(Boolean).sort((a, b) => b.lastMessageAt - a.lastMessageAt),
    nextCursor: page["@odata.nextLink"] || null,
  };
}

// Gmail history is a lightweight change feed. The first poll establishes a
// baseline; later polls can find new inbox mail without downloading 25 threads.
export async function gmailHistoryBaseline(token, fetchImpl = fetch) {
  const profile = await providerJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", token, fetchImpl);
  if (!profile.historyId) throw new Error("Gmail did not return a history cursor");
  return String(profile.historyId);
}

export async function gmailInboxChanges(token, historyId, fetchImpl = fetch) {
  const ids = new Set();
  let pageToken;
  let latestId;
  for (let page = 0; page < 10; page++) {
    const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/history");
    url.searchParams.set("startHistoryId", historyId);
    url.searchParams.set("labelId", "INBOX");
    url.searchParams.set("historyTypes", "messageAdded");
    url.searchParams.set("maxResults", "500");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const result = await providerJson(url.toString(), token, fetchImpl);
    for (const entry of result.history || []) {
      for (const added of entry.messagesAdded || []) if (added.message?.id) ids.add(added.message.id);
    }
    latestId = result.historyId;
    pageToken = result.nextPageToken;
    if (!pageToken) return { historyId: String(latestId || historyId), messageIds: [...ids] };
  }
  throw new Error("Gmail history exceeded the per-tick page limit");
}

export async function gmailNotificationMessage(token, messageId, fetchImpl = fetch) {
  const url = new URL(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}`);
  url.searchParams.set("format", "metadata");
  url.searchParams.append("metadataHeaders", "From");
  url.searchParams.append("metadataHeaders", "Subject");
  const message = await providerJson(url.toString(), token, fetchImpl);
  if (!message.labelIds?.includes("INBOX") || message.labelIds.includes("SENT") || !message.labelIds.includes("UNREAD")) return null;
  return normalizeGmailMessage(message);
}

export function summarizeThread(account, id, messages) {
  if (!messages?.length) return null;
  const sorted = [...messages].sort((a, b) => a.createdAt - b.createdAt);
  const last = sorted[sorted.length - 1];
  return {
    id, accountId: account.id, provider: account.provider, accountEmail: account.email,
    subject: last.subject, sender: last.direction === "out" ? last.to : (last.fromName || last.fromAddr),
    snippet: last.snippet, lastMessageAt: last.createdAt,
    messageCount: sorted.length, unreadCount: sorted.filter((m) => !m.read && m.direction === "in").length,
  };
}

export async function getProviderThread(account, token, threadId, fetchImpl = fetch) {
  if (account.provider === "gmail") {
    const result = await providerJson(`https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}?format=full`, token, fetchImpl);
    return (await Promise.all((result.messages || []).map(normalizeGmailMessage)))
      .sort((a, b) => a.createdAt - b.createdAt);
  }
  const url = new URL("https://graph.microsoft.com/v1.0/me/messages");
  url.searchParams.set("$filter", `conversationId eq '${threadId.replace(/'/g, "''")}'`);
  url.searchParams.set("$select", "id,conversationId,subject,from,toRecipients,ccRecipients,bccRecipients,isRead,receivedDateTime,sentDateTime,body,bodyPreview,internetMessageId,hasAttachments");
  url.searchParams.set("$top", "100");
  const result = await providerJson(url.toString(), token, fetchImpl);
  const messages = await Promise.all((result.value || []).map((message) => normalizeOutlookMessage(message, account.email)));
  await Promise.all(messages.filter((message) => message.hasAttachments).map(async (message) => {
    const url = `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(message.id)}/attachments?$select=id,name,contentType,size`;
    const page = await providerJson(url, token, fetchImpl);
    message.attachments = (page.value || []).map((attachment) => ({
      id: attachment.id, filename: attachment.name || "attachment",
      mime: attachment.contentType || "application/octet-stream", size: Number(attachment.size) || 0,
    }));
  }));
  return messages.sort((a, b) => a.createdAt - b.createdAt);
}

export async function getProviderAttachment(account, token, messageId, attachmentId, fetchImpl = fetch) {
  let data;
  if (account.provider === "gmail") {
    const url = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;
    const response = await providerJson(url, token, fetchImpl);
    if (!response.data) throw new Error("attachment is not a downloadable file");
    data = fromBase64Url(response.data);
  } else {
    const url = `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`;
    const response = await providerJson(url, token, fetchImpl);
    if (!response.contentBytes) throw new Error("attachment is not a downloadable file");
    data = fromBase64Url(response.contentBytes.replace(/\+/g, "-").replace(/\//g, "_"));
  }
  if (data.byteLength > 10 * 1024 * 1024) throw new Error("attachment exceeds the 10 MB download limit");
  return data;
}

export async function providerFolders(account, token, fetchImpl = fetch, browse = false) {
  if (account.provider === "gmail") {
    const { labels } = await providerJson("https://gmail.googleapis.com/gmail/v1/users/me/labels", token, fetchImpl);
    const system = new Map([["STARRED", "Starred"], ["IMPORTANT", "Important"], ["DRAFT", "Drafts"], ["SPAM", "Spam"], ["TRASH", "Trash"]]);
    return labels.filter(l => l.type === "user" || (browse && system.has(l.id)))
      .map(({ id, name }) => ({ id, name: system.get(id) || name }));
  }
  if (browse) {
    const folders = [];
    const pending = [{ path: "mailFolders", prefix: "" }];
    for (const { path, prefix } of pending) {
      let next = "https://graph.microsoft.com/v1.0/me/" + path + "?$select=id,displayName,childFolderCount&$top=100";
      while (next) {
        const url = new URL(next);
        if (url.origin !== "https://graph.microsoft.com" || !url.pathname.startsWith("/v1.0/me/mailFolders")) {
          throw new Error("invalid folder page");
        }
        const page = await providerJson(url.href, token, fetchImpl);
        for (const { id, displayName, childFolderCount } of page.value) {
          const name = prefix + displayName;
          folders.push({ id, name });
          if (childFolderCount) pending.push({ path: "mailFolders/" + encodeURIComponent(id) + "/childFolders", prefix: name + " / " });
        }
        next = page["@odata.nextLink"];
      }
    }
    return folders;
  }
  const { value } = await providerJson("https://graph.microsoft.com/v1.0/me/mailFolders?$select=id,displayName&$top=100", token, fetchImpl);
  return value.map(({ id, displayName }) => ({ id, name: displayName }));
}

export async function changeProviderThread(account, token, threadId, action, fetchImpl = fetch, folderId) {
  if (action === "move" && !folderId) throw new Error("missing destination");
  if (!new Set(["read", "unread", "archive", "trash", "move"]).has(action)) throw new Error("unsupported mail action");
  if (account.provider === "gmail") {
    const base = `https://gmail.googleapis.com/gmail/v1/users/me/threads/${encodeURIComponent(threadId)}`;
    if (action === "trash") return providerJson(`${base}/trash`, token, fetchImpl, { method: "POST" });
    const body = action === "read" ? { removeLabelIds: ["UNREAD"] }
      : action === "unread" ? { addLabelIds: ["UNREAD"] }
        : action === "move" ? { addLabelIds: [folderId], removeLabelIds: ["INBOX"] }
        : { removeLabelIds: ["INBOX"] };
    return providerJson(`${base}/modify`, token, fetchImpl, { method: "POST", body: JSON.stringify(body) });
  }
  // Only operate on Inbox copies. A conversation may also contain sent mail;
  // moving the entire conversation would pull those sent copies into Trash.
  const inboxUrl = new URL("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages");
  inboxUrl.searchParams.set("$filter", `conversationId eq '${threadId.replace(/'/g, "''")}'`);
  inboxUrl.searchParams.set("$select", "id");
  inboxUrl.searchParams.set("$top", "100");
  const inbox = await providerJson(inboxUrl.toString(), token, fetchImpl);
  for (const message of inbox.value || []) {
    const base = `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(message.id)}`;
    if (action === "read" || action === "unread") {
      await providerJson(base, token, fetchImpl, { method: "PATCH", body: JSON.stringify({ isRead: action === "read" }) });
    } else {
      await providerJson(`${base}/move`, token, fetchImpl, {
        method: "POST", body: JSON.stringify({ destinationId: action === "move" ? folderId : action === "trash" ? "deleteditems" : "archive" }),
      });
    }
  }
  return { ok: true };
}

function safeHeader(value) {
  return String(value || "").replace(/[\r\n\0]/g, " ").trim();
}

function encodedSubject(subject) {
  const clean = safeHeader(subject);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const base64url = toBase64Url(new TextEncoder().encode(clean));
  return `=?UTF-8?B?${base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=")}?=`;
}

function paddedBase64(bytes) {
  const value = toBase64Url(bytes).replace(/-/g, "+").replace(/_/g, "/");
  return value.padEnd(Math.ceil(value.length / 4) * 4, "=");
}

export async function sendProviderMail(account, token, input, fetchImpl = fetch) {
  const to = input.to;
  const cc = input.cc || [];
  const bcc = input.bcc || [];
  if (!Array.isArray(to) || !to.length || to.length + cc.length + bcc.length > 20) throw new Error("choose 1 to 20 recipients");
  if (account.provider === "gmail") {
    const headers = [
      `From: ${safeHeader(account.email)}`,
      `To: ${to.map(safeHeader).join(", ")}`,
      ...(cc.length ? [`Cc: ${cc.map(safeHeader).join(", ")}`] : []),
      // Gmail reads Bcc from the raw message and strips it before delivery.
      ...(bcc.length ? [`Bcc: ${bcc.map(safeHeader).join(", ")}`] : []),
      `Subject: ${encodedSubject(input.subject)}`,
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
    ];
    if (input.replyMessageId) {
      const previous = await providerJson(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(input.replyMessageId)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`,
        token, fetchImpl,
      );
      const messageId = gmailHeader(previous, "Message-ID");
      const references = gmailHeader(previous, "References");
      if (messageId) {
        headers.push(`In-Reply-To: ${safeHeader(messageId)}`);
        headers.push(`References: ${safeHeader([references, messageId].filter(Boolean).join(" "))}`);
      }
    }
    const body = new TextEncoder().encode(input.text);
    const bodyB64 = paddedBase64(body).match(/.{1,76}/g)?.join("\r\n") || "";
    const raw = toBase64Url(new TextEncoder().encode(`${headers.join("\r\n")}\r\n\r\n${bodyB64}\r\n`));
    return providerJson("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", token, fetchImpl, {
      method: "POST", body: JSON.stringify({ raw, ...(input.replyThreadId ? { threadId: input.replyThreadId } : {}) }),
    });
  }

  if (input.replyMessageId) {
    const draft = await providerJson(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(input.replyMessageId)}/createReply`,
      token, fetchImpl, { method: "POST", body: JSON.stringify({}) },
    );
    if (!draft.id) throw new Error("Outlook did not create a reply draft");
    const draftUrl = `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(draft.id)}`;
    await providerJson(draftUrl, token, fetchImpl, {
      method: "PATCH",
      body: JSON.stringify({
        body: { contentType: "Text", content: input.text },
        toRecipients: to.map((address) => ({ emailAddress: { address } })),
        ccRecipients: cc.map((address) => ({ emailAddress: { address } })),
        bccRecipients: bcc.map((address) => ({ emailAddress: { address } })),
      }),
    });
    return providerJson(`${draftUrl}/send`, token, fetchImpl, { method: "POST" });
  }
  return providerJson("https://graph.microsoft.com/v1.0/me/sendMail", token, fetchImpl, {
    method: "POST",
    body: JSON.stringify({ message: {
      subject: input.subject,
      body: { contentType: "Text", content: input.text },
      toRecipients: to.map((address) => ({ emailAddress: { address } })),
      ccRecipients: cc.map((address) => ({ emailAddress: { address } })),
      bccRecipients: bcc.map((address) => ({ emailAddress: { address } })),
    } }),
  });
}
