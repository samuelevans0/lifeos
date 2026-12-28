import { it, expect, vi } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";
import { farmLabel, handleFarmMail } from "../../src/api/farm-mail.js";

const origin = "https://os.test";
const path = origin + "/api/mail/farm";
const settings = { FARM_MAIL_TOKEN: "test-only", FARM_MAIL_URL: "https://farm.test/api/admin/mail", FARM_MAIL_LABEL: "Test" };

it("requires the owner session and same-origin writes, and fails closed when unconfigured", async () => {
  const cookie = await getAuthCookie(SELF, origin);
  await env.DB.prepare("INSERT INTO life_accounts(id,name,approved,created) VALUES ('guest','Guest',1,0)").run();
  for (const method of ["GET", "POST"]) {
    expect((await SELF.fetch(path, { method, headers: { origin } })).status).toBe(401);
    expect((await SELF.fetch(path, { method, headers: { origin, cookie, "x-life-account": "guest" } })).status).toBe(403);
    expect((await SELF.fetch(path, { method, headers: { origin, cookie } })).status).toBe(503);
  }
  expect((await SELF.fetch(path, { method: "POST", headers: { cookie, origin: "https://other.test" } })).status).toBe(403);
  expect(farmLabel(settings)).toBe("Test");
  expect(farmLabel({ ...settings, FARM_MAIL_TOKEN: "" })).toBeNull();
  expect(farmLabel({ ...settings, FARM_MAIL_URL: "http://farm.test/api/admin/mail" })).toBeNull();
});

function proxy(query, send, payload) {
  const url = new URL(path + query);
  const request = new Request(url, payload ? { method: "POST", body: JSON.stringify(payload) } : {});
  return handleFarmMail(request, settings, url, send);
}

it("forwards only the requested cursor or id and never caches or forwards provider secrets", async () => {
  const item = { id: "abc", from: "reply@example.org", subject: "Hello", date: "2026-12-27" };
  const send = vi.fn(async () => Response.json({ messages: [{ ...item, text: "private" }], next: "next", secret: "secret" }));
  const list = await proxy("?after=a%26b&extra=1", send);
  expect(list.headers.get("cache-control")).toContain("no-store");
  expect(await list.json()).toEqual({ messages: [item], next: "next" });
  expect(send).toHaveBeenCalledWith(settings.FARM_MAIL_URL + "?after=a%26b", expect.objectContaining({
    headers: { Authorization: "Bearer test-only" }, redirect: "error", method: "GET",
  }));
  const message = { ...item, text: "body" };
  expect(await (await proxy("?id=abc", () => Response.json({ ...message, secret: true }))).json()).toEqual(message);
  const error = await proxy("", () => new Response("private failure", { status: 401 }));
  expect(error.status).toBe(502);
  expect(await error.text()).not.toContain("private");
});

it("keeps the retry key, separates replies from new messages and refuses ambiguous recipients", async () => {
  const send = vi.fn(async () => Response.json({ sent: true }));
  const common = { body: "Hello", key: crypto.randomUUID() };
  for (const payload of [{ ...common, id: "abc" }, { ...common, to: "friend@example.org", subject: "Hi" }]) {
    const response = await proxy("", send, { ...payload, from: "other@example.org" });
    expect(await response.json()).toEqual({ sent: true });
    expect(JSON.parse(send.mock.calls.at(-1)[1].body)).toEqual(payload);
  }
  for (const invalid of [{ id: "abc", to: "another@example.org" }, { id: "abc", key: "" }, { id: "abc", body: " " }]) {
    await expect(proxy("", send, { ...common, ...invalid })).rejects.toMatchObject({ status: 400 });
  }
  expect(send).toHaveBeenCalledTimes(2);
});
