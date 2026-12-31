// tests/server/mail-api.test.js
import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_attachments").run();
  await env.DB.prepare("DELETE FROM mail_messages").run();
  await env.DB.prepare("DELETE FROM mail_search").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM mail_addresses").run();
  await env.DB.prepare("DELETE FROM mail_folders").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('inbox','Inbox',1,0,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('sent','Sent',1,1,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('archive','Archive',1,2,1)"),
    env.DB.prepare("INSERT INTO mail_folders (id, name, is_system, sort_order, created_at) VALUES ('trash','Trash',1,3,1)"),
  ]);
});

async function authed(path, init = {}) {
  const cookie = await getAuthCookie(SELF, BASE);
  return SELF.fetch(BASE + path, { ...init, headers: { ...init.headers, cookie, origin: BASE } });
}

it("every /api/mail/* route requires a session", async () => {
  const routes = [
    ["/api/mail/frame", "GET"],
    ["/api/mail/folders", "GET"], ["/api/mail/folders", "POST"],
    ["/api/mail/addresses", "GET"],
    ["/api/mail/threads", "GET"], ["/api/mail/threads/x", "GET"],
    ["/api/mail/threads/x", "PATCH"], ["/api/mail/threads/x", "DELETE"],
    ["/api/mail/messages/x/body", "GET"], ["/api/mail/attachments/x/download", "GET"],
    ["/api/mail/search", "GET"], ["/api/mail/settings", "GET"], ["/api/mail/settings", "POST"],
    ["/api/mail/push/vapid-key", "GET"], ["/api/mail/push/subscribe", "POST"],
  ];
  for (const [path, method] of routes) {
    const res = await SELF.fetch(BASE + path, { method, headers: { origin: BASE } });
    expect(res.status, `${method} ${path}`).toBe(401);
  }
});

it("lists the native sending address as a complete email for account navigation", async () => {
  await env.DB.prepare("INSERT INTO mail_addresses (id, local_part, label, active, created_at) VALUES ('a1','samuel','Samuel',1,1)").run();
  const response = await authed("/api/mail/addresses");
  expect(response.status).toBe(200);
  expect((await response.json()).addresses).toContainEqual(expect.objectContaining({
    localPart: "samuel", email: "samuel@samuelevans.me",
  }));
});

it("creates, renames, and deletes a folder; rejects touching a system one", async () => {
  const created = await authed("/api/mail/folders", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Receipts" }),
  });
  const { id } = await created.json();
  const renamed = await authed(`/api/mail/folders/${id}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Bills" }),
  });
  expect(renamed.status).toBe(200);
  const rejected = await authed("/api/mail/folders/inbox", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Nope" }),
  });
  expect(rejected.status).toBe(400);
  const deleted = await authed(`/api/mail/folders/${id}`, { method: "DELETE" });
  expect(deleted.status).toBe(200);
});

it("gets a thread, marking it read, and serves the message body with a permissive scoped CSP", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,1,1)"),
    env.DB.prepare(
      "INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, html_body, created_at) VALUES ('m1','t1','in','s','t','<p>hi <img data-mail-src=\"https://x.test/a.png\"></p>',1)"
    ),
  ]);
  const preview = await authed("/api/mail/threads/t1?preview=1");
  const prepared = await preview.json();
  expect(prepared.messages[0].hasHtml).toBe(true);
  expect(prepared.body).toMatchObject({ id: "m1", frame: expect.stringMatching(/^\/api\/mail\/frame\?v=./) });
  expect(prepared.body.html).toContain('src="https://x.test/a.png"');
  expect((await env.DB.prepare("SELECT unread_count FROM mail_threads WHERE id = 't1'").first()).unread_count).toBe(1);
  expect((await env.DB.prepare("SELECT read_at FROM mail_messages WHERE id = 'm1'").first()).read_at).toBeNull();
  const got = await authed("/api/mail/threads/t1");
  const body = await got.json();
  expect(body.messages[0].hasHtml).toBe(true);
  expect(body.messages[0].hasBlockedImages).toBe(true);
  expect(body.body).toBeUndefined();
  expect(body.messages[0].textBody).toBe("t"); // JSON never carries raw htmlBody
  expect(body.messages[0].readAt).toBeNull(); // was unread when the thread opened
  expect(body.thread.unreadCount).toBe(0);

  const thread = await env.DB.prepare("SELECT unread_count FROM mail_threads WHERE id = 't1'").first();
  expect(thread.unread_count).toBe(0);
  const message = await env.DB.prepare("SELECT read_at FROM mail_messages WHERE id = 'm1'").first();
  expect(message.read_at).not.toBeNull();

  const bodyRes = await authed("/api/mail/messages/m1/body");
  expect(bodyRes.headers.get("content-security-policy")).toMatch(/script-src 'nonce-[^']+'/);
  const html = await bodyRes.text();
  expect(html).toContain("data-mail-src");
  expect(html).not.toContain(' src="https://x.test/a.png"');

  const withImages = await authed("/api/mail/messages/m1/body?images=1");
  const htmlWithImages = await withImages.text();
  expect(htmlWithImages).toContain('src="https://x.test/a.png"');
});

it("marks a thread unread again, without needing to reopen it", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,2,0,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, read_at, created_at) VALUES ('m1','t1','in','s','t',1,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, read_at, created_at) VALUES ('m2','t1','in','s','t',1,2)"),
  ]);
  const res = await authed("/api/mail/threads/t1", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ unread: true }),
  });
  expect(res.status).toBe(200);
  const thread = await env.DB.prepare("SELECT unread_count FROM mail_threads WHERE id = 't1'").first();
  expect(thread.unread_count).toBe(2);
  const msgs = await env.DB.prepare("SELECT read_at FROM mail_messages WHERE thread_id = 't1'").all();
  expect(msgs.results.every((m) => m.read_at === null)).toBe(true);
});

it("moves a deleted thread to Trash without deleting its files", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,0,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, r2_raw_key, created_at) VALUES ('m1','t1','in','s','t','raw/m1.eml',1)"),
  ]);
  await env.MAIL_STORE.put("raw/m1.eml", new Uint8Array([1]));

  const moved = await authed("/api/mail/threads/t1", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId: "archive" }),
  });
  expect(moved.status).toBe(200);
  let thread = await env.DB.prepare("SELECT folder_id FROM mail_threads WHERE id = 't1'").first();
  expect(thread.folder_id).toBe("archive");

  const deleted = await authed("/api/mail/threads/t1", { method: "DELETE" });
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toEqual({ ok: true, trashed: true });
  thread = await env.DB.prepare("SELECT folder_id FROM mail_threads WHERE id = 't1'").first();
  expect(thread.folder_id).toBe("trash");
  expect(await env.MAIL_STORE.get("raw/m1.eml")).not.toBeNull();
});

it("downloads an attachment with its real filename and mime type", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','s','inbox','k1',1,1,0,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, created_at) VALUES ('m1','t1','in','s','t',1)"),
    env.DB.prepare("INSERT INTO mail_attachments (id, message_id, filename, mime, size, r2_key, created_at) VALUES ('att1','m1','notes.pdf','application/pdf',3,'att/att1/notes.pdf',1)"),
  ]);
  await env.MAIL_STORE.put("att/att1/notes.pdf", new Uint8Array([1, 2, 3]));
  const res = await authed("/api/mail/attachments/att1/download");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/pdf");
  expect(res.headers.get("content-disposition")).toContain("notes.pdf");
});

it("searches and returns thread-grouped results", async () => {
  await env.DB.batch([
    env.DB.prepare("INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES ('t1','Findable subject','inbox','k1',1,1,0,1)"),
    env.DB.prepare("INSERT INTO mail_messages (id, thread_id, direction, subject, text_body, created_at) VALUES ('m1','t1','in','Findable subject','body text',1)"),
    env.DB.prepare("INSERT INTO mail_search (message_id, subject, from_addr, from_name, text_body) VALUES ('m1','Findable subject',NULL,NULL,'body text')"),
  ]);
  const res = await authed("/api/mail/search?q=Findable");
  const body = await res.json();
  expect(body.threads.map((t) => t.id)).toEqual(["t1"]);
});

it("gets and sets mail push settings", async () => {
  const got = await authed("/api/mail/settings");
  expect(await got.json()).toEqual({ badgeEnabled: false, reminderEnabled: true, pushEnabled: true, aiSendEnabled: false });
  const set = await authed("/api/mail/settings", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pushEnabled: false, aiSendEnabled: true }),
  });
  expect(await set.json()).toEqual({ badgeEnabled: false, reminderEnabled: true, pushEnabled: false, aiSendEnabled: true });
  const changed = await authed("/api/mail/settings", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ badgeEnabled: true, reminderEnabled: false }),
  });
  expect(await changed.json()).toEqual({ badgeEnabled: true, reminderEnabled: false, pushEnabled: false, aiSendEnabled: true });
});
