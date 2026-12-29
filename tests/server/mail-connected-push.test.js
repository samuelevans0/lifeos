import { beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { sealToken } from "../../src/lib/mail-oauth.js";
import { addMailPushSubscription } from "../../src/db/mail-push.js";
import { pollConnectedGmail } from "../../src/api/mail-connected-push.js";

vi.mock("../../src/lib/webpush.js", () => ({ sendPush: vi.fn() }));
import { sendPush } from "../../src/lib/webpush.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_connected_accounts").run();
  await env.DB.prepare("DELETE FROM mail_push_subscriptions").run();
  await env.DB.prepare("DELETE FROM mail_settings").run();
  await env.DB.prepare("DELETE FROM mail_threads").run();
  await env.DB.prepare("DELETE FROM records").run();
  sendPush.mockReset().mockResolvedValue({ ok: true, gone: false });
});

it("baselines existing Gmail without a backlog push, then notifies once for new inbox mail", async () => {
  const accessToken = await sealToken(env.MAIL_OAUTH_ENC_KEY, "gmail-access");
  const refreshToken = await sealToken(env.MAIL_OAUTH_ENC_KEY, "gmail-refresh");
  await env.DB.prepare(`INSERT INTO mail_connected_accounts
    (id, provider, provider_user_id, email, refresh_token, access_token, access_expires_at, status, created_at, updated_at)
    VALUES ('g1', 'gmail', 'g@example.test', 'g@example.test', ?, ?, 2000000000, 'connected', 1, 1)`)
    .bind(refreshToken, accessToken).run();
  await addMailPushSubscription(env.DB, { endpoint: "https://push.test/gmail", p256dh: "p", auth: "a" });

  const fetchImpl = vi.fn(async (rawUrl) => {
    const url = new URL(rawUrl);
    if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "100" });
    if (url.pathname.endsWith("/history")) {
      return Response.json(url.searchParams.get("startHistoryId") === "100"
        ? { historyId: "103", history: [{ messagesAdded: [{ message: { id: "m1" } }] }] }
        : { historyId: "103", history: [] });
    }
    if (url.pathname.endsWith("/messages/m1")) return Response.json({
      id: "m1", threadId: "t1", internalDate: "1780000000000", labelIds: ["INBOX", "UNREAD"],
      payload: { headers: [{ name: "From", value: "Alex <alex@example.test>" }, { name: "Subject", value: "Plans" }] },
    });
    throw new Error(`Unexpected Gmail endpoint: ${url.pathname}`);
  });

  await pollConnectedGmail(env, 1000, fetchImpl);
  expect(sendPush).not.toHaveBeenCalled();
  expect((await env.DB.prepare("SELECT last_history_id FROM mail_connected_accounts WHERE id = 'g1'").first()).last_history_id).toBe("100");

  await pollConnectedGmail(env, 1060, fetchImpl);
  expect(sendPush).toHaveBeenCalledTimes(1);
  expect(sendPush).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
    title: "Alex", body: "Plans · g@example.test", url: "/#/mail", kind: "mail",
  }));
  await pollConnectedGmail(env, 1120, fetchImpl);
  expect(sendPush).toHaveBeenCalledTimes(1);
  expect((await env.DB.prepare("SELECT last_history_id FROM mail_connected_accounts WHERE id = 'g1'").first()).last_history_id).toBe("103");
});

it("marks a Gmail account for sign-in again when Gmail rejects its access token", async () => {
  const accessToken = await sealToken(env.MAIL_OAUTH_ENC_KEY, "gmail-access");
  const refreshToken = await sealToken(env.MAIL_OAUTH_ENC_KEY, "gmail-refresh");
  await env.DB.prepare(`INSERT INTO mail_connected_accounts
    (id, provider, provider_user_id, email, refresh_token, access_token, access_expires_at,
     status, last_history_id, created_at, updated_at)
    VALUES ('g-revoked', 'gmail', 'revoked@example.test', 'revoked@example.test', ?, ?, 2000000000,
     'connected', '100', 1, 1)`)
    .bind(refreshToken, accessToken).run();
  const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await pollConnectedGmail(env, 1000, async () => new Response(null, { status: 401 }));
  } finally {
    errorLog.mockRestore();
  }
  expect((await env.DB.prepare("SELECT status FROM mail_connected_accounts WHERE id = 'g-revoked'").first()).status)
    .toBe("reauthorize");
});
