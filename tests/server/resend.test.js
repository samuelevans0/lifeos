// tests/server/resend.test.js
import { it, expect, vi } from "vitest";
import { sendEmail, verifyResendWebhook, ResendError } from "../../src/lib/resend.js";

function fakeEnv(apiKey = "key123") {
  return { RESEND_API_KEY: apiKey };
}

it("sendEmail posts to Resend and returns the message id", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "rs_abc" }), { status: 200 }));
  const result = await sendEmail(fakeEnv(), { from: "a@x.com", to: ["b@y.com"], subject: "s", text: "t" }, fetchImpl);
  expect(result).toEqual({ id: "rs_abc" });
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe("https://api.resend.com/emails");
  expect(init.headers.authorization).toBe("Bearer key123");
  const body = JSON.parse(init.body);
  expect(body).toEqual({ from: "a@x.com", to: ["b@y.com"], subject: "s", text: "t" });
});

it("sendEmail includes cc, headers, and attachments only when present", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "rs_1" }), { status: 200 }));
  await sendEmail(fakeEnv(), {
    from: "a@x.com", to: ["b@y.com"], cc: ["c@y.com"], subject: "s", text: "t",
    headers: { "In-Reply-To": "<m1@x>" },
    attachments: [{ filename: "a.txt", content: "aGVsbG8=" }],
  }, fetchImpl);
  const body = JSON.parse(fetchImpl.mock.calls[0][1].body);
  expect(body.cc).toEqual(["c@y.com"]);
  expect(body.headers).toEqual({ "In-Reply-To": "<m1@x>" });
  expect(body.attachments).toEqual([{ filename: "a.txt", content: "aGVsbG8=" }]);
});

it("sendEmail throws ResendError with the network reachability message on a fetch failure", async () => {
  const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));
  await expect(sendEmail(fakeEnv(), { from: "a@x.com", to: ["b@y.com"], subject: "s", text: "t" }, fetchImpl))
    .rejects.toMatchObject({ status: 502, message: "could not reach the mail provider" });
});

it("sendEmail throws ResendError with Resend's own message on a non-OK response", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: "invalid from address" }), { status: 422 }));
  await expect(sendEmail(fakeEnv(), { from: "bad", to: ["b@y.com"], subject: "s", text: "t" }, fetchImpl))
    .rejects.toMatchObject({ status: 422, message: "invalid from address" });
});

async function signWebhook(secret, id, ts, body) {
  const enc = new TextEncoder();
  const keyBytes = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${id}.${ts}.${body}`)));
  let bin = "";
  for (const b of sigBytes) bin += String.fromCharCode(b);
  return `v1,${btoa(bin)}`;
}

it("verifyResendWebhook accepts a validly signed body and rejects a tampered one", async () => {
  const secret = "whsec_dGVzdC13ZWJob29rLXNlY3JldA==";
  const body = JSON.stringify({ type: "email.sent" });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signWebhook(secret, "msg_1", ts, body);
  const goodRequest = new Request("https://x.test/webhook", {
    headers: { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": sig },
  });
  expect(await verifyResendWebhook(goodRequest, secret, body)).toBe(true);

  const badRequest = new Request("https://x.test/webhook", {
    headers: { "svix-id": "msg_1", "svix-timestamp": ts, "svix-signature": sig },
  });
  expect(await verifyResendWebhook(badRequest, secret, body + "tampered")).toBe(false);
});

it("verifyResendWebhook rejects a stale timestamp and missing headers", async () => {
  const secret = "whsec_dGVzdC13ZWJob29rLXNlY3JldA==";
  const body = "{}";
  const staleTs = String(Math.floor(Date.now() / 1000) - 10000);
  const sig = await signWebhook(secret, "msg_1", staleTs, body);
  const staleRequest = new Request("https://x.test/webhook", {
    headers: { "svix-id": "msg_1", "svix-timestamp": staleTs, "svix-signature": sig },
  });
  expect(await verifyResendWebhook(staleRequest, secret, body)).toBe(false);

  const bareRequest = new Request("https://x.test/webhook");
  expect(await verifyResendWebhook(bareRequest, secret, body)).toBe(false);
});

it("sendEmail passes bcc to Resend separately from to and cc", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: "rs_1" }), { status: 200 }));
  await sendEmail(fakeEnv(), { from: "a@x.com", to: ["b@y.com"], bcc: ["d@y.com"], subject: "s", text: "t" }, fetchImpl);
  expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({ from: "a@x.com", to: ["b@y.com"], bcc: ["d@y.com"], subject: "s", text: "t" });
});

it("normalizes provider message IDs and ignores malformed headers", async () => {
  const { messageIdHeader, sentMessageId } = await import("../../src/lib/resend.js");
  for (const id of ["a@b.test", "a.b-1@us.example.test", "x+y@c.test"]) {
    expect(messageIdHeader(id)).toBe(`<${id}>`);
    expect(messageIdHeader(`<${id}>`)).toBe(`<${id}>`);
  }
  for (const bad of ["<a@b.test", "a@b.test\r\nCc: x", "a@b.test>", "api-id", null]) expect(messageIdHeader(bad)).toBeNull();
  expect(await sentMessageId(fakeEnv(), "id", async () => new Response("", { status: 403 }))).toBeNull();
});
