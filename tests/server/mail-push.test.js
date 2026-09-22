// tests/server/mail-push.test.js
import { it, expect, beforeEach, vi } from "vitest";
import { env } from "cloudflare:test";
import {
  addMailPushSubscription, listMailPushSubscriptions, removeMailPushSubscription,
  isMailPushEnabled, setMailPushEnabled,
} from "../../src/db/mail-push.js";
import { notifyNewMail } from "../../src/api/mail-push.js";

vi.mock("../../src/lib/webpush.js", () => ({ sendPush: vi.fn() }));
import { sendPush } from "../../src/lib/webpush.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_push_subscriptions").run();
  await env.DB.prepare("DELETE FROM mail_settings").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM records").run();
  sendPush.mockReset();
});

it("subscribes, lists, and unsubscribes independently of the debrief's own push_subscriptions table", async () => {
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p1", auth: "a1" });
  let subs = await listMailPushSubscriptions(env.DB);
  expect(subs).toEqual([expect.objectContaining({ endpoint: "https://push.test/a" })]);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first();
  expect(n.n).toBe(0); // untouched

  await removeMailPushSubscription(env.DB, "https://push.test/a");
  subs = await listMailPushSubscriptions(env.DB);
  expect(subs).toEqual([]);
});

it("re-subscribing the same endpoint upserts rather than duplicating", async () => {
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p1", auth: "a1" });
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p2", auth: "a2" });
  const subs = await listMailPushSubscriptions(env.DB);
  expect(subs.length).toBe(1);
  expect(subs[0].p256dh).toBe("p2");
});

it("push is enabled by default and can be toggled off", async () => {
  expect(await isMailPushEnabled(env.DB)).toBe(true);
  await setMailPushEnabled(env.DB, false);
  expect(await isMailPushEnabled(env.DB)).toBe(false);
});

it("notifyNewMail sends to every subscription and prunes a gone one, and does nothing when push is disabled", async () => {
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p1", auth: "a1" });
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/b", p256dh: "p2", auth: "a2" });
  sendPush.mockImplementation(async (env2, sub) =>
    sub.endpoint === "https://push.test/b" ? { ok: false, gone: true } : { ok: true, gone: false }
  );
  await notifyNewMail({ DB: env.DB }, { id: "m1", threadId: "t1", fromAddr: "a@b.test", fromName: "A", subject: "s" });
  expect(sendPush).toHaveBeenCalledTimes(2);
  const remaining = await listMailPushSubscriptions(env.DB);
  expect(remaining.map((s) => s.endpoint)).toEqual(["https://push.test/a"]);

  sendPush.mockClear();
  await setMailPushEnabled(env.DB, false);
  await notifyNewMail({ DB: env.DB }, { id: "m2", threadId: "t1", fromAddr: "a@b.test", fromName: "A", subject: "s" });
  expect(sendPush).not.toHaveBeenCalled();
});

it("puts unread Inbox messages on a new-mail push badge", async () => {
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/a", p256dh: "p1", auth: "a1" });
  await env.DB.prepare(
    "INSERT INTO mail_threads (id, subject, folder_id, thread_key, last_message_at, message_count, unread_count, updated_at) VALUES (?,?,?,?,?,?,?,?)"
  ).bind("t1", "Unread", "inbox", "k1", 1, 2, 2, 1).run();
  sendPush.mockResolvedValue({ ok: true, gone: false });

  await notifyNewMail({ DB: env.DB }, { id: "m1", threadId: "t1", fromAddr: "a@b.test", fromName: "A", subject: "s" });

  expect(sendPush).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ badge: 2, kind: "mail" }));
});
