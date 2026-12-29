import { it, expect, beforeEach, vi } from "vitest";
import { SELF, env } from "cloudflare:test";
import { signIngestForTest } from "../../src/lib/mail-hmac.js";
import { handleMailIngest, LIMITS } from "../../src/mail/ingest.js";

vi.mock("../../src/api/mail-push.js", () => ({ notifyNewMail: vi.fn().mockResolvedValue(undefined) }));

const BASE = "https://os.test";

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
    env.DB.prepare("INSERT INTO mail_addresses (id, local_part, label, active, created_at) VALUES ('a1','samuel',NULL,1,1)"),
  ]);
});

async function ingest(rawText, { to = "samuel@samuelevans.me", from = "sender@example.test", ts, secret, delivery, over } = {}) {
  const raw = new TextEncoder().encode(rawText);
  const t = ts || Math.floor(Date.now() / 1000).toString();
  const sig = await signIngestForTest(secret || "test-mail-ingest-secret", t, raw);
  return handleMailIngest(new Request(BASE + "/ingest/mail", {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": t,
      "x-mail-signature": sig,
      "x-mail-from": from,
      "x-mail-to": to,
      ...(delivery ? { "x-mail-delivery": delivery } : {}),
    },
    body: raw,
  }), { ...env, ...over });
}

const SAMPLE =
  "From: Alex <sender@example.test>\r\n" +
  "To: samuel@samuelevans.me\r\n" +
  "Subject: Project update\r\n" +
  "Message-ID: <root-1@example.test>\r\n" +
  "Content-Type: text/html\r\n\r\n" +
  "<p>Status <script>evil()</script></p>";

it("stores a sanitized inbound message against the matching fixed address", async () => {
  const res = await ingest(SAMPLE);
  expect(await res.json()).toEqual({ action: "accept" });
  const msg = await env.DB.prepare("SELECT * FROM mail_messages").first();
  expect(msg.subject).toBe("Project update");
  expect(msg.html_body).not.toContain("<script");
  expect(msg.direction).toBe("in");
  expect(msg.address_id).toBe("a1");
  const thread = await env.DB.prepare("SELECT folder_id FROM mail_threads WHERE id = ?").bind(msg.thread_id).first();
  expect(thread.folder_id).toBe("inbox");
});

it("rejects an unknown local part without creating anything (fixed address set, no auto-create)", async () => {
  const res = await ingest(SAMPLE, { to: "nobody@samuelevans.me" });
  expect(await res.json()).toEqual({ action: "reject", reason: "550 5.1.1 no such mailbox" });
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_messages").first();
  expect(n.n).toBe(0);
});

it("rejects the wrong domain (this is samuelevans.me, not Tempmail's 374585.xyz)", async () => {
  const res = await ingest(SAMPLE, { to: "samuel@374585.xyz" });
  expect((await res.json()).action).toBe("reject");
});

it("rejects a bad signature and a stale timestamp", async () => {
  expect((await ingest(SAMPLE, { secret: "wrong" })).status).toBe(401);
  expect((await ingest(SAMPLE, { ts: "1000000" })).status).toBe(401);
});

it("accepts the next secret only while one is set", async () => {
  const over = { MAIL_INGEST_SECRET_NEXT: "next" };
  expect((await ingest(SAMPLE, { secret: "next" })).status).toBe(401);
  expect((await ingest(SAMPLE, { secret: "wrong", over })).status).toBe(401);
  expect(await (await ingest(SAMPLE, { secret: "next", over })).json()).toEqual({ action: "accept" });
  const second = SAMPLE.replace("root-1@", "root-2@");
  expect(await (await ingest(second, { over })).json()).toEqual({ action: "accept" });
});

it("threads a reply onto its parent via References", async () => {
  await ingest(SAMPLE);
  const REPLY =
    "From: Samuel <samuel@samuelevans.me>\r\n" +
    "To: sender@example.test\r\n" +
    "Subject: Re: Project update\r\n" +
    "Message-ID: <reply-1@example.test>\r\n" +
    "In-Reply-To: <root-1@example.test>\r\n" +
    "References: <root-1@example.test>\r\n\r\n" +
    "Thanks!";
  await ingest(REPLY, { from: "samuel@samuelevans.me" });
  const n = await env.DB.prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM mail_messages").first();
  expect(n.n).toBe(1);
});

it("truncates an oversized body on a byte boundary, never splitting a character", async () => {
  const big = "From: a@b.test\r\nTo: samuel@samuelevans.me\r\nSubject: big\r\n\r\n" + "é".repeat(200000);
  await ingest(big);
  const msg = await env.DB.prepare("SELECT text_body FROM mail_messages").first();
  const bytes = new TextEncoder().encode(msg.text_body).byteLength;
  expect(bytes).toBeLessThanOrEqual(LIMITS.storedBodyBytes + 32);
  expect(msg.text_body).not.toContain("�");
});

it("stores attachments in R2 and rows in mail_attachments", async () => {
  const boundary = "----test";
  const withAttachment =
    `From: a@b.test\r\nTo: samuel@samuelevans.me\r\nSubject: has file\r\n` +
    `Content-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n` +
    `--${boundary}\r\nContent-Type: text/plain\r\n\r\nbody text\r\n` +
    `--${boundary}\r\nContent-Type: text/plain\r\nContent-Disposition: attachment; filename="note.txt"\r\n\r\n` +
    `attachment content\r\n--${boundary}--`;
  await ingest(withAttachment);
  const msg = await env.DB.prepare("SELECT id, has_attachments FROM mail_messages").first();
  expect(msg.has_attachments).toBe(1);
  const att = await env.DB.prepare("SELECT * FROM mail_attachments WHERE message_id = ?").bind(msg.id).first();
  expect(att.filename).toBe("note.txt");
  const stored = await env.MAIL_STORE.get(att.r2_key);
  expect(stored).not.toBeNull();
});

it("refuses everything when MAIL_INGEST_SECRET is unset, even a body signed with the key \"undefined\"", async () => {
  const raw = new TextEncoder().encode(SAMPLE);
  const t = Math.floor(Date.now() / 1000).toString();
  const sig = await signIngestForTest("undefined", t, raw);
  const res = await handleMailIngest(new Request(BASE + "/ingest/mail", {
    method: "POST",
    headers: { "x-mail-timestamp": t, "x-mail-signature": sig, "x-mail-from": "a@example.test", "x-mail-to": "samuel@samuelevans.me" },
    body: raw,
  }), { ...env, MAIL_INGEST_SECRET: undefined });
  expect(res.status).toBe(401);
});

it("acknowledges a retry after a lost response without storing another copy", async () => {
  const delivery = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    expect(await (await ingest(SAMPLE, { delivery })).json()).toEqual({ action: "accept" });
  }
  expect((await env.DB.prepare("SELECT count(*) AS n FROM mail_messages").first()).n).toBe(1);
});
