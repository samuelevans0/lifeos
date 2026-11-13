import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";

const BASE = "https://os.test";
const SECRET = "test-resend-webhook-secret-value";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('sent','Sent',1,1,1)"),
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,0,1)"),
    env.DB.prepare(
      "INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, message_id_hdr, status, resend_id, created_at) VALUES ('m1','t1','out','s','t','<m1@x>','sent','rs_1',1)"
    ),
  ]);
});

// Matches vitest.config.js's RESEND_WEBHOOK_SECRET binding exactly.
const WEBHOOK_SECRET = "whsec_dGVzdC13ZWJob29rLXNlY3JldA==";

async function postWebhook(body, { id = "msg_1", ts } = {}) {
  const t = ts || String(Math.floor(Date.now() / 1000));
  const enc = new TextEncoder();
  const keyBytes = Uint8Array.from(atob(WEBHOOK_SECRET.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${t}.${body}`)));
  let bin = "";
  for (const b of sigBytes) bin += String.fromCharCode(b);
  const sig = `v1,${btoa(bin)}`;
  return SELF.fetch(BASE + "/api/mail/webhooks/resend", {
    method: "POST",
    headers: { "svix-id": id, "svix-timestamp": t, "svix-signature": sig },
    body,
  });
}

it("advances an outbound message's status on a valid delivered event", async () => {
  const body = JSON.stringify({ type: "email.delivered", data: { email_id: "rs_1" } });
  const res = await postWebhook(body);
  expect(res.status).toBe(200);
  const row = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = 'm1'").first();
  expect(row.status).toBe("delivered");
});

it("does not downgrade status on an out-of-order webhook", async () => {
  await env.DB.prepare("UPDATE mail_messages SET status = 'delivered' WHERE id = 'm1'").run();
  const body = JSON.stringify({ type: "email.sent", data: { email_id: "rs_1" } });
  await postWebhook(body);
  const row = await env.DB.prepare("SELECT status FROM mail_messages WHERE id = 'm1'").first();
  expect(row.status).toBe("delivered");
});

it("rejects an unsigned request", async () => {
  const res = await SELF.fetch(BASE + "/api/mail/webhooks/resend", {
    method: "POST",
    body: JSON.stringify({ type: "email.sent", data: { email_id: "rs_1" } }),
  });
  expect(res.status).toBe(401);
});

it("is reachable with no session cookie", async () => {
  const body = JSON.stringify({ type: "email.sent", data: { email_id: "rs_1" } });
  const res = await postWebhook(body);
  expect(res.status).not.toBe(403); // would be 403 if the origin gate ran first
});
