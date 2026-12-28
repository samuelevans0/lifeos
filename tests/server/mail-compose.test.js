// tests/server/mail-compose.test.js
import { it, expect, beforeEach, vi, describe } from "vitest";
import { SEND_DAILY_MAX } from "../../src/api/mail-compose.js";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";

const BASE = "https://os.test";

vi.mock("../../src/lib/resend.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, sendEmail: vi.fn(), sentMessageId: vi.fn().mockResolvedValue(null) };
});
import { sendEmail } from "../../src/lib/resend.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_deleted_send_times").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.prepare("DELETE FROM mail_addresses").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('sent','Sent',1,1,1)"),
    env.DB.prepare("INSERT INTO mail_addresses (id, local_part, label, active, created_at) VALUES ('a1','samuel','Samuel',1,1)"),
  ]);
  sendEmail.mockReset();
});

async function authed(path, init = {}) {
  const cookie = await getAuthCookie(SELF, BASE);
  return SELF.fetch(BASE + path, { ...init, headers: { ...init.headers, cookie, origin: BASE } });
}

it("composing a fresh message sends it and stores it as an outbound thread", async () => {
  sendEmail.mockResolvedValue({ id: "rs_1" });
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "Hi", text: "Hello there" }),
  });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.status).toBe("sent");
  const row = await env.DB.prepare("SELECT * FROM mail_messages WHERE id = ?").bind(body.id).first();
  expect(row.direction).toBe("out");
  expect(row.status).toBe("sent");
  expect(row.resend_id).toBe("rs_1");
  expect(JSON.parse(row.to_addrs)).toEqual(["x@y.test"]);
});

it("a fresh compose (not a reply) starts its thread in Sent, not Inbox", async () => {
  sendEmail.mockResolvedValue({ id: "rs_sent" });
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "Hi", text: "Hello there" }),
  });
  const { id } = await res.json();
  const row = await env.DB.prepare("SELECT thread_id FROM mail_messages WHERE id = ?").bind(id).first();
  const thread = await env.DB.prepare("SELECT folder_id FROM mail_threads WHERE id = ?").bind(row.thread_id).first();
  expect(thread.folder_id).toBe("sent");

  // The Sent list shows who it went TO, not "me" -- same as Gmail.
  const { listThreads } = await import("../../src/db/mail.js");
  const page = await listThreads(env.DB, { folderId: "sent", cursor: null, pageSize: 50 });
  expect(page.threads[0].sender).toBe("x@y.test");
});

it("a scheduled send is stored but not dispatched until the tick picks it up", async () => {
  const scheduledAt = Math.floor(Date.now() / 1000) + 3600;
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t", scheduledAt }),
  });
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.status).toBe("scheduled");
  expect(sendEmail).not.toHaveBeenCalled();

  const row = await env.DB.prepare("SELECT status, scheduled_at FROM mail_messages WHERE id = ?").bind(body.id).first();
  expect(row.status).toBeNull();
  expect(row.scheduled_at).toBe(scheduledAt);

  const { dispatch } = await import("../../src/api/mail-compose.js");
  sendEmail.mockResolvedValue({ id: "rs_scheduled" });
  const result = await dispatch(env, body.id);
  expect(result.ok).toBe(true);
  const sent = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = ?").bind(body.id).first();
  expect(sent.status).toBe("sent");
});

it("rejects a scheduled time that isn't in the future", async () => {
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t", scheduledAt: Math.floor(Date.now() / 1000) - 60 }),
  });
  expect(res.status).toBe(400);
  expect(sendEmail).not.toHaveBeenCalled();
});

it("rejects an invalid recipient, a missing from address, or empty text", async () => {
  const badRecipient = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["not-an-email"], subject: "s", text: "t" }),
  });
  expect(badRecipient.status).toBe(400);

  const badFrom = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "nope", to: ["x@y.test"], subject: "s", text: "t" }),
  });
  expect(badFrom.status).toBe(400);

  const emptyText = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "  " }),
  });
  expect(emptyText.status).toBe(400);
  expect(sendEmail).not.toHaveBeenCalled();
});

it("replying threads onto the original and carries In-Reply-To/References", async () => {
  const { threadId } = await import("../../src/db/mail.js").then((m) =>
    m.resolveThread(env.DB, { messageIdHdr: "<orig@test>", inReplyToHdr: null, referencesHdr: null, subject: "Order", now: 1 })
  );
  await import("../../src/db/mail.js").then((m) => m.insertInboundMessage(env.DB, {
    id: "min", threadId, addressId: "a1", fromAddr: "them@test.example", fromName: null, toAddrs: "samuel@x",
    subject: "Order", textBody: "t", htmlBody: null, snippet: "t", messageIdHdr: "<orig@test>",
    inReplyToHdr: null, referencesHdr: null, hasAttachments: false, r2RawKey: null, sizeBytes: 1, createdAt: 1,
  }));

  sendEmail.mockResolvedValue({ id: "rs_2" });
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["them@test.example"], subject: "Re: Order", text: "Reply", inReplyToThreadId: threadId }),
  });
  expect(res.status).toBe(200);
  const call = sendEmail.mock.calls[0][1];
  expect(call.headers["In-Reply-To"]).toBe("<orig@test>");
  expect(call.headers.References).toBe("<orig@test>");
  const n = await env.DB.prepare("SELECT COUNT(DISTINCT thread_id) AS n FROM mail_messages").first();
  expect(n.n).toBe(1);
});

it("a send failure marks the row failed with the provider's message, and retry only accepts failed rows", async () => {
  sendEmail.mockRejectedValue(Object.assign(new Error("invalid from address"), { status: 422 }));
  const { ResendError } = await import("../../src/lib/resend.js");
  sendEmail.mockRejectedValue(new ResendError("invalid from address", 422));

  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t" }),
  });
  expect(res.status).toBe(502);
  const { id } = await res.json();
  let row = await env.DB.prepare("SELECT status, error FROM mail_messages WHERE id = ?").bind(id).first();
  expect(row.status).toBe("failed");
  expect(row.error).toBe("invalid from address");

  const notFailedRetry = await authed(`/api/mail/messages/does-not-exist/retry`, { method: "POST" });
  expect(notFailedRetry.status).toBe(404);

  sendEmail.mockResolvedValue({ id: "rs_3" });
  const retried = await authed(`/api/mail/messages/${id}/retry`, { method: "POST" });
  expect(retried.status).toBe(200);
  row = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = ?").bind(id).first();
  expect(row.status).toBe("sent");

  const secondRetry = await authed(`/api/mail/messages/${id}/retry`, { method: "POST" });
  expect(secondRetry.status).toBe(409); // only 'failed' rows can be retried
});

it("uploads an attachment to R2 and includes it in the Resend call as base64", async () => {
  sendEmail.mockResolvedValue({ id: "rs_4" });
  const form = new FormData();
  form.append("file", new File([new Uint8Array([104, 105])], "hi.txt", { type: "text/plain" })); // "hi"
  const uploadRes = await authed("/api/mail/attachments", { method: "POST", body: form });
  expect(uploadRes.status).toBe(200);
  const uploaded = await uploadRes.json();
  expect(uploaded.filename).toBe("hi.txt");
  expect(uploaded.size).toBe(2);
  expect(await env.MAIL_STORE.get(uploaded.r2Key)).not.toBeNull();

  const composeRes = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t",
      attachments: [{ r2Key: uploaded.r2Key, filename: uploaded.filename, mime: uploaded.mime, size: uploaded.size }],
    }),
  });
  expect(composeRes.status).toBe(200);
  const call = sendEmail.mock.calls[0][1];
  expect(call.attachments).toEqual([{ filename: "hi.txt", content: btoa("hi") }]);
});

describe("send limits", () => {
  const send = () => authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t" }),
  });

  it("a second send within the cooldown is refused with a clear message and nothing is sent", async () => {
    sendEmail.mockResolvedValue({ id: "rs_c" });
    expect((await send()).status).toBe(200);
    const res = await send();
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/wait a few seconds/i);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("admits only one simultaneous send during the cooldown", async () => {
    sendEmail.mockResolvedValue({ id: "rs_parallel" });
    const cookie = await getAuthCookie(SELF, BASE);
    const results = await Promise.all(Array.from({ length: 12 }, () => SELF.fetch(BASE + "/api/mail/compose", {
      method: "POST", headers: { "content-type": "application/json", cookie, origin: BASE },
      body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], subject: "s", text: "t" }),
    })));
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect(results.filter((res) => res.status === 429)).toHaveLength(11);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it.each(["sent", "delivered", "bounced", "complained"])("deleting %s mail does not reset the cooldown", async (status) => {
    const { deleteThread } = await import("../../src/db/mail.js");
    sendEmail.mockResolvedValue({ id: "rs_deleted" });
    const res = await send();
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const thread = await env.DB.prepare("SELECT thread_id FROM mail_messages WHERE id = ?").bind(id).first("thread_id");
    await env.DB.prepare("UPDATE mail_messages SET status = ? WHERE id = ?").bind(status, id).run();
    await deleteThread(env.DB, thread);
    expect((await send()).status).toBe(429);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("the daily cap refuses the next send once 200 went out in 24 hours", async () => {
    sendEmail.mockResolvedValue({ id: "rs_d" });
    const old = Math.floor(Date.now() / 1000) - 3600;
    await env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, updated_at) VALUES ('t-cap','s','sent','k-cap',?,?)").bind(old, old).run();
    const stmts = [];
    for (let i = 0; i < SEND_DAILY_MAX; i++) {
      stmts.push(env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, created_at) VALUES (?, 't-cap', 'out', ?)").bind(`cap-${i}`, old));
    }
    await env.DB.batch(stmts);
    const res = await send();
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe("200 emails in the last 24 hours. Try again later.");
    expect(sendEmail).not.toHaveBeenCalled();

    // Older than 24 hours no longer counts.
    await env.DB.prepare("UPDATE mail_messages SET created_at = ? WHERE thread_id = 't-cap'").bind(old - 86400).run();
    expect((await send()).status).toBe(200);
  });

  it("a failed send does not start the cooldown", async () => {
    sendEmail.mockRejectedValueOnce(new Error("provider down"));
    expect((await send()).status).not.toBe(200);
    sendEmail.mockResolvedValue({ id: "rs_f" });
    expect((await send()).status).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });
});

it("a scheduled send keeps its Bcc until it is dispatched, separate from To and Cc", async () => {
  const scheduledAt = Math.floor(Date.now() / 1000) + 3600;
  const res = await authed("/api/mail/compose", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], cc: ["c@y.test"], bcc: ["Hidden@y.test"], subject: "s", text: "t", scheduledAt }),
  });
  expect(res.status).toBe(200);
  const { id } = await res.json();
  sendEmail.mockResolvedValue({ id: "rs_bcc" });
  const { dispatch } = await import("../../src/api/mail-compose.js");
  expect(await dispatch(env, id)).toEqual({ ok: true });
  expect(sendEmail.mock.calls[0][1]).toMatchObject({ to: ["x@y.test"], cc: ["c@y.test"], bcc: ["hidden@y.test"] });
});

it("Bcc addresses are validated and count toward the 20-recipient limit", async () => {
  for (const bcc of [["not-an-email"], Array.from({ length: 20 }, (_, i) => `b${i}@y.test`)]) {
    const res = await authed("/api/mail/compose", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ fromAddressId: "a1", to: ["x@y.test"], bcc, subject: "s", text: "t" }),
    });
    expect(res.status).toBe(400);
  }
  expect(sendEmail).not.toHaveBeenCalled();
});
