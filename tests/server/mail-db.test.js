// tests/server/mail-db.test.js
import { it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import {
  listFolders, unreadInboxCount, createFolder, renameFolder, deleteFolder,
  listAddresses, findAddressByLocalPart, getAddressById,
  resolveThread, insertInboundMessage, insertOutboundMessage, updateOutboundStatus,
  attachAttachment, listAttachments,
  listThreads, getThread, markThreadRead, moveThread, deleteThread,
  getMessageBody, getMessageRow,
} from "../../src/db/mail.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.prepare("DELETE FROM mail_addresses").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('sent','Sent',1,1,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('archive','Archive',1,2,1)"),
    env.DB.prepare("INSERT INTO mail_addresses (id, local_part, label, active, created_at) VALUES ('a1','samuel','Samuel',1,1)"),
  ]);
});

it("lists folders with summed unread counts and creates/renames/deletes custom ones", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: "<x1@test>", inReplyToHdr: null, referencesHdr: null, subject: "hi", now: 100 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: "A", toAddrs: "samuel@x",
    subject: "hi", textBody: "hi there", htmlBody: null, snippet: "hi there",
    messageIdHdr: "<x1@test>", inReplyToHdr: null, referencesHdr: null,
    hasAttachments: false, r2RawKey: "raw/m1.eml", sizeBytes: 10, createdAt: 100,
  });
  let folders = await listFolders(env.DB);
  expect(folders.find((f) => f.id === "inbox").unreadCount).toBe(1);
  expect(await unreadInboxCount(env.DB)).toBe(1);
  expect(folders.find((f) => f.id === "inbox").isSystem).toBe(true);

  await createFolder(env.DB, { id: "f1", name: "Receipts", sortOrder: 100, createdAt: 1 });
  folders = await listFolders(env.DB);
  expect(folders.some((f) => f.id === "f1" && f.name === "Receipts")).toBe(true);

  await renameFolder(env.DB, "f1", "Bills");
  folders = await listFolders(env.DB);
  expect(folders.find((f) => f.id === "f1").name).toBe("Bills");
  await expect(renameFolder(env.DB, "inbox", "Nope")).rejects.toThrow();

  await deleteFolder(env.DB, "f1");
  folders = await listFolders(env.DB);
  expect(folders.some((f) => f.id === "f1")).toBe(false);
  await expect(deleteFolder(env.DB, "inbox")).rejects.toThrow();
});

it("deleting a folder moves its threads to Inbox rather than orphaning them", async () => {
  await createFolder(env.DB, { id: "f1", name: "Receipts", sortOrder: 100, createdAt: 1 });
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: "<x2@test>", inReplyToHdr: null, referencesHdr: null, subject: "hi", now: 100 });
  await moveThread(env.DB, threadId, "f1");
  await deleteFolder(env.DB, "f1");
  const { thread } = await getThread(env.DB, threadId);
  expect(thread.folderId).toBe("inbox");
});

it("looks up addresses by local part and by id", async () => {
  expect(await findAddressByLocalPart(env.DB, "samuel")).toEqual(
    expect.objectContaining({ id: "a1", localPart: "samuel", label: "Samuel" })
  );
  expect(await findAddressByLocalPart(env.DB, "nobody")).toBeNull();
  expect(await getAddressById(env.DB, "a1")).toEqual(
    expect.objectContaining({ id: "a1", localPart: "samuel" })
  );
  const rows = await listAddresses(env.DB);
  expect(rows).toEqual([expect.objectContaining({ id: "a1", localPart: "samuel" })]);
});

it("resolveThread joins a reply to its parent via References, and starts a fresh thread when headers are missing", async () => {
  const first = await resolveThread(env.DB, {
    messageIdHdr: "<root@test>", inReplyToHdr: null, referencesHdr: null, subject: "Order #4", now: 100,
  });
  expect(first.isNew).toBe(true);
  await insertInboundMessage(env.DB, {
    id: "m1", threadId: first.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null,
    toAddrs: "samuel@x", subject: "Order #4", textBody: "t", htmlBody: null, snippet: "t",
    messageIdHdr: "<root@test>", inReplyToHdr: null, referencesHdr: null,
    hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 100,
  });

  const reply = await resolveThread(env.DB, {
    messageIdHdr: "<reply@test>", inReplyToHdr: "<root@test>", referencesHdr: "<root@test>",
    subject: "Re: Order #4", now: 200,
  });
  expect(reply.isNew).toBe(false);
  expect(reply.threadId).toBe(first.threadId);

  const unrelated = await resolveThread(env.DB, {
    messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "Newsletter", now: 300,
  });
  expect(unrelated.isNew).toBe(true);
  expect(unrelated.threadId).not.toBe(first.threadId);
});

it("resolveThread degrades to a new thread on a malformed References header instead of crashing or false-merging", async () => {
  const result = await resolveThread(env.DB, {
    messageIdHdr: "<a@test>", inReplyToHdr: "not-a-real-id", referencesHdr: "garbage no angle brackets",
    subject: "x", now: 1,
  });
  expect(result.isNew).toBe(true);
});

it("insertInboundMessage bumps thread counters and stays searchable; insertOutboundMessage does not bump unread", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: "<r@test>", inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: "Sender",
    toAddrs: "samuel@x", subject: "Unique Subject Xyzzy", textBody: "the quick brown fox", htmlBody: null,
    snippet: "the quick brown fox", messageIdHdr: "<r@test>", inReplyToHdr: null, referencesHdr: null,
    hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 100,
  });
  let { thread } = await getThread(env.DB, threadId);
  expect(thread.messageCount).toBe(1);
  expect(thread.unreadCount).toBe(1);
  expect(thread.lastMessageAt).toBe(100);

  await insertOutboundMessage(env.DB, {
    id: "m2", threadId, addressId: "a1", fromAddr: "samuel@x", toAddrs: JSON.stringify(["a@b.test"]),
    ccAddrs: null, subject: "Re: Unique Subject Xyzzy", textBody: "reply text", messageIdHdr: "<reply2@test>",
    inReplyToHdr: "<r@test>", referencesHdr: "<r@test>", createdAt: 200,
  });
  ({ thread } = await getThread(env.DB, threadId));
  expect(thread.messageCount).toBe(2);
  expect(thread.unreadCount).toBe(1); // outbound never increments unread
  expect(thread.lastMessageAt).toBe(200);
  await updateOutboundStatus(env.DB, "m2", { status: "sent", sentAt: 200 });
  for (const folderId of ["inbox", "sent"]) {
    expect((await listThreads(env.DB, { folderId })).threads.map(t => t.id)).toEqual([threadId]);
  }

  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_search").first();
  expect(n.n).toBe(2);
});

it("updateOutboundStatus writes status/resendId/error/sentAt", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertOutboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "samuel@x", toAddrs: JSON.stringify(["x@y.test"]),
    ccAddrs: null, subject: "s", textBody: "t", messageIdHdr: "<m1@test>", inReplyToHdr: null, referencesHdr: null, createdAt: 1,
  });
  await updateOutboundStatus(env.DB, "m1", { status: "sent", resendId: "rs_123", sentAt: 50 });
  const row = await getMessageRow(env.DB, "m1");
  expect(row.status).toBe("sent");
  expect(row.resend_id).toBe("rs_123");
  expect(row.sent_at).toBe(50);
});

it("attaches and lists attachments, and flips has_attachments", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "s", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: null, inReplyToHdr: null,
    referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 1,
  });
  await attachAttachment(env.DB, { id: "att1", messageId: "m1", filename: "a.pdf", mime: "application/pdf", size: 100, r2Key: "att/att1/a.pdf", createdAt: 1 });
  const atts = await listAttachments(env.DB, "m1");
  expect(atts).toEqual([expect.objectContaining({ id: "att1", filename: "a.pdf" })]);
  const row = await getMessageRow(env.DB, "m1");
  expect(row.has_attachments).toBe(1);
});

it("lists threads newest-first with a stable cursor, marks a thread read, and moves it between folders", async () => {
  const t1 = await resolveThread(env.DB, { messageIdHdr: "<t1@test>", inReplyToHdr: null, referencesHdr: null, subject: "older", now: 100 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId: t1.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "older", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: "<t1@test>",
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 100,
  });
  const t2 = await resolveThread(env.DB, { messageIdHdr: "<t2@test>", inReplyToHdr: null, referencesHdr: null, subject: "newer", now: 200 });
  await insertInboundMessage(env.DB, {
    id: "m2", threadId: t2.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "newer", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: "<t2@test>",
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 200,
  });

  const page = await listThreads(env.DB, { folderId: "inbox", cursor: null, pageSize: 50 });
  expect(page.threads.map((t) => t.subject)).toEqual(["newer", "older"]);
  expect(page.nextCursor).toBeNull();
  // The list shows who the OTHER party is -- the sender, for a received thread.
  expect(page.threads[0].sender).toBe("a@b.test");
  expect(page.threads[0].snippet).toBe("t");

  await markThreadRead(env.DB, t2.threadId, 999);
  let { thread } = await getThread(env.DB, t2.threadId);
  expect(thread.unreadCount).toBe(0);
  const msg = await getMessageRow(env.DB, "m2");
  expect(msg.read_at).toBe(999);

  await moveThread(env.DB, t2.threadId, "archive");
  ({ thread } = await getThread(env.DB, t2.threadId));
  expect(thread.folderId).toBe("archive");
});

it("deleteThread removes messages, attachments and search rows, and returns the R2 keys to clean up", async () => {
  const t1 = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId: t1.threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "s", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: null, inReplyToHdr: null,
    referencesHdr: null, hasAttachments: true, r2RawKey: "raw/m1.eml", sizeBytes: 1, createdAt: 1,
  });
  await attachAttachment(env.DB, { id: "att1", messageId: "m1", filename: "a.pdf", mime: "application/pdf", size: 1, r2Key: "att/att1/a.pdf", createdAt: 1 });

  const keys = await deleteThread(env.DB, t1.threadId);
  expect(keys.sort()).toEqual(["att/att1/a.pdf", "raw/m1.eml"]);
  expect(await getThread(env.DB, t1.threadId)).toBeNull();
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_search").first();
  expect(n.n).toBe(0);
});

it("getMessageBody returns just the html body, and null for a missing id", async () => {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: null, inReplyToHdr: null, referencesHdr: null, subject: "s", now: 1 });
  await insertInboundMessage(env.DB, {
    id: "m1", threadId, addressId: "a1", fromAddr: "a@b.test", fromName: null, toAddrs: "x",
    subject: "s", textBody: "t", htmlBody: "<p>hi</p>", snippet: "t", messageIdHdr: null, inReplyToHdr: null,
    referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 1,
  });
  expect(await getMessageBody(env.DB, "m1")).toEqual({ htmlBody: "<p>hi</p>" });
  expect(await getMessageBody(env.DB, "missing")).toBeNull();
});
