import { getThread, listThreads, searchMail } from "../../src/db/mail.js";

const MAX_TEXT_CHARS = 20_000;

function clip(value, maxChars) {
  const text = typeof value === "string" ? value : "";
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n\n[Message truncated by SamuelOS MCP.]` : text;
}

function parseAddresses(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((address) => typeof address === "string") : [];
  } catch {
    return [String(value)];
  }
}

function threadSummary(thread) {
  return {
    id: thread.id,
    subject: thread.subject || "(no subject)",
    folderId: thread.folderId,
    sender: thread.sender || "Unknown sender",
    lastMessageAt: thread.lastMessageAt,
    messageCount: thread.messageCount,
    unreadCount: thread.unreadCount,
  };
}

export async function listMailThreads(db, { folderId = "inbox", cursor = null, pageSize = 20 } = {}) {
  const page = await listThreads(db, { folderId, cursor, pageSize });
  return { threads: page.threads.map(threadSummary), nextCursor: page.nextCursor };
}

export async function searchMailThreads(db, { query, cursor = null, pageSize = 20 }) {
  const page = await searchMail(db, { q: query, cursor, pageSize });
  return { threads: page.threads.map(threadSummary), nextCursor: page.nextCursor };
}

export async function readMailThread(db, { threadId, maxChars = 12_000 }) {
  const row = await getThread(db, threadId);
  if (!row) return null;
  const capped = Math.max(500, Math.min(MAX_TEXT_CHARS, maxChars));
  return {
    thread: {
      id: row.thread.id,
      subject: row.thread.subject || "(no subject)",
      folderId: row.thread.folderId,
      lastMessageAt: row.thread.lastMessageAt,
      messageCount: row.thread.messageCount,
      unreadCount: row.thread.unreadCount,
    },
    messages: row.messages.map((message) => ({
      id: message.id,
      direction: message.direction,
      from: {
        name: message.fromName || null,
        address: message.fromAddr || null,
      },
      to: parseAddresses(message.toAddrs),
      cc: parseAddresses(message.ccAddrs),
      bcc: parseAddresses(message.bccAddrs),
      subject: message.subject || "(no subject)",
      text: clip(message.textBody, capped),
      hasAttachments: message.hasAttachments,
      attachmentMetadata: (message.attachments || []).map((attachment) => ({
        id: attachment.id,
        filename: attachment.filename,
        mime: attachment.mime,
        size: attachment.size,
      })),
      status: message.status || null,
      createdAt: message.createdAt,
      sentAt: message.sentAt || null,
    })),
  };
}
