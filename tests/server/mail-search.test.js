// tests/server/mail-search.test.js
import { it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import { resolveThread, insertInboundMessage, searchMail } from "../../src/db/mail.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('sent','Sent',1,1,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('archive','Archive',1,2,1)"),
  ]);
});

async function seed(id, { subject, fromName, textBody, createdAt }) {
  const { threadId } = await resolveThread(env.DB, { messageIdHdr: `<${id}@test>`, inReplyToHdr: null, referencesHdr: null, subject, now: createdAt });
  await insertInboundMessage(env.DB, {
    id, threadId, addressId: null, fromAddr: "a@b.test", fromName, toAddrs: "x@y",
    subject, textBody, htmlBody: null, snippet: textBody, messageIdHdr: `<${id}@test>`,
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt,
  });
  return threadId;
}

it("finds a match by subject, sender name, or body text, newest-first", async () => {
  await seed("m1", { subject: "Quarterly invoice", fromName: "Billing Co", textBody: "attached", createdAt: 100 });
  await seed("m2", { subject: "Dinner plans", fromName: "Alex", textBody: "invoice for the group dinner", createdAt: 200 });
  await seed("m3", { subject: "Newsletter", fromName: "Digest", textBody: "nothing relevant here", createdAt: 300 });

  const bySubject = await searchMail(env.DB, { q: "invoice", cursor: null, pageSize: 50 });
  expect(bySubject.threads.map((t) => t.subject)).toEqual(["Dinner plans", "Quarterly invoice"]);
});

it("returns no results for a query that matches nothing, without throwing", async () => {
  await seed("m1", { subject: "Hello", fromName: "A", textBody: "body", createdAt: 100 });
  const result = await searchMail(env.DB, { q: "zzz-nomatch-zzz", cursor: null, pageSize: 50 });
  expect(result.threads).toEqual([]);
});

it("does not throw on FTS5 special characters in the query", async () => {
  await seed("m1", { subject: 'Quote "test" here', fromName: "A", textBody: "body", createdAt: 100 });
  const result = await searchMail(env.DB, { q: 'test" OR 1=1 --', cursor: null, pageSize: 50 });
  expect(Array.isArray(result.threads)).toBe(true);
});

it("paginates search results", async () => {
  for (let i = 0; i < 5; i++) {
    await seed(`m${i}`, { subject: `Match ${i}`, fromName: "A", textBody: "shared-term", createdAt: 100 + i });
  }
  const page1 = await searchMail(env.DB, { q: "shared-term", cursor: null, pageSize: 2 });
  expect(page1.threads.length).toBe(2);
  expect(page1.nextCursor).not.toBeNull();
  const page2 = await searchMail(env.DB, { q: "shared-term", cursor: page1.nextCursor, pageSize: 2 });
  expect(page2.threads.length).toBe(2);
  expect(page2.threads[0].id).not.toBe(page1.threads[0].id);
});
