import { it, expect, beforeAll, beforeEach } from "vitest";
import { SELF, env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";

const BASE = "https://os.test";
const TOKEN = "a".repeat(64);

async function call(path, init = {}) {
  const ctx = createExecutionContext();
  const res = await SELF.fetch(`${BASE}${path}`, init);
  await waitOnExecutionContext(ctx);
  return res;
}

let cookie;
beforeAll(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  const res = await call("/api/setup", {
    method: "POST", headers: { origin: BASE, "content-type": "application/json" },
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });
  cookie = res.headers.get("set-cookie").split(";")[0];
});

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
  await env.DB.prepare("DELETE FROM tm_burned_addresses").run();
  await env.DB.prepare("DELETE FROM tm_settings").run();
});

function req(path, init = {}) {
  return call(path, {
    ...init,
    headers: { origin: BASE, "content-type": "application/json", cookie, ...(init.headers || {}) },
  });
}

it("refuses every /api/tempmail/* route without a session", async () => {
  expect((await call("/api/tempmail/addresses")).status).toBe(401);
  expect((await call("/api/tempmail/inbox")).status).toBe(401);
  expect((await call("/api/tempmail/settings")).status).toBe(401);
});

it("mints an address with the apex domain", async () => {
  const res = await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "Netflix", label: "streaming" }) });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ localPart: "netflix", email: "netflix@374585.xyz" });
});

it("makes a random address when its name is blank and keeps its details", async () => {
  const made = await (await req("/api/tempmail/addresses", {
    method: "POST", body: JSON.stringify({ localPart: "", title: "Receipts", description: "For one checkout", expiryHours: 24.5 }),
  })).json();
  expect(made.localPart).toMatch(/^mail-[a-f0-9]{12}$/);
  expect(made).toMatchObject({ title: "Receipts", description: "For one checkout" });
  expect(made.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000) + 24 * 3600);
});

it("can keep an address until it is burned manually and edit its settings", async () => {
  const made = await (await req("/api/tempmail/addresses", {
    method: "POST", body: JSON.stringify({ localPart: "manual", burnMode: "manual" }),
  })).json();
  expect(made.expiresAt).toBeNull();
  const res = await req(`/api/tempmail/addresses/${made.id}`, {
    method: "PATCH", body: JSON.stringify({ title: "Long-lived", description: "Keep this", expiryHours: 24.5 }),
  });
  expect(res.status).toBe(200);
  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  expect(addresses.find((address) => address.id === made.id)).toMatchObject({ title: "Long-lived", description: "Keep this" });
});

it("rejects an invalid local part and a duplicate", async () => {
  expect((await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "a..b" }) })).status).toBe(400);
  await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "dup" }) });
  expect((await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "dup" }) })).status).toBe(409);
});

it("lists addresses with message/unread counts", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "shop" }) })).json();
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1', ?, 'hi', 100)").bind(made.id).run();
  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  expect(addresses[0]).toMatchObject({ localPart: "shop", messageCount: 1, unreadCount: 1 });
});

it("relabels an address", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "relab" }) })).json();
  expect((await req(`/api/tempmail/addresses/${made.id}`, { method: "PATCH", body: JSON.stringify({ label: "New label" }) })).status).toBe(200);
  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  expect(addresses[0].label).toBe("New label");
});

it("deletes an address and cascades its messages", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "gone" }) })).json();
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1', ?, 'x', 1)").bind(made.id).run();
  expect((await req(`/api/tempmail/addresses/${made.id}`, { method: "DELETE" })).status).toBe(200);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(0);
});

it("lists the inbox newest first and marks read on open", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "inbox" }) })).json();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m1',?,'older','o',100)").bind(made.id),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m2',?,'newer','n',200)").bind(made.id),
  ]);
  const { messages } = await (await req("/api/tempmail/inbox")).json();
  expect(messages.map((m) => m.subject)).toEqual(["newer", "older"]);
  expect(messages[0].read).toBe(false);

  const { message } = await (await req("/api/tempmail/messages/m1")).json();
  expect(message.read).toBe(true);
});

it("marks a message unread again and deletes it", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "u" }) })).json();
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1',?,'s',1)").bind(made.id).run();
  await req("/api/tempmail/messages/m1"); // marks read
  expect((await req("/api/tempmail/messages/m1/unread", { method: "POST" })).status).toBe(200);
  const row = await env.DB.prepare("SELECT read_at FROM tm_messages WHERE id = 'm1'").first();
  expect(row.read_at).toBeNull();
  expect((await req("/api/tempmail/messages/m1", { method: "DELETE" })).status).toBe(200);
});

it("deletes only the targeted message, leaving its sibling intact", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "twomsgs" }) })).json();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1',?,'first',1)").bind(made.id),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m2',?,'second',2)").bind(made.id),
  ]);
  expect((await req("/api/tempmail/messages/m1", { method: "DELETE" })).status).toBe(200);
  const { results } = await env.DB.prepare("SELECT id FROM tm_messages").all();
  expect(results.map((r) => r.id)).toEqual(["m2"]);
});

it("gets and sets the default expiry hours, rejecting an out-of-range value", async () => {
  expect(await (await req("/api/tempmail/settings")).json()).toEqual({ defaultExpiryHours: 24 });
  expect((await req("/api/tempmail/settings", { method: "POST", body: JSON.stringify({ defaultExpiryHours: 0 }) })).status).toBe(400);
  expect((await req("/api/tempmail/settings", { method: "POST", body: JSON.stringify({ defaultExpiryHours: 6 }) })).status).toBe(200);
  expect(await (await req("/api/tempmail/settings")).json()).toEqual({ defaultExpiryHours: 6 });
});

it("mints an address with a custom expiry, and can re-arm it later", async () => {
  const now = Math.floor(Date.now() / 1000);
  const made = await (await req("/api/tempmail/addresses", {
    method: "POST", body: JSON.stringify({ localPart: "custom", expiryHours: 2 }),
  })).json();
  expect(made.expiresAt).toBeGreaterThanOrEqual(now + 2 * 3600 - 5);
  expect(made.expiresAt).toBeLessThanOrEqual(now + 2 * 3600 + 5);

  const newExpiry = now + 5000;
  expect((await req(`/api/tempmail/addresses/${made.id}`, {
    method: "PATCH", body: JSON.stringify({ expiresAt: newExpiry }),
  })).status).toBe(200);
  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  expect(addresses.find((a) => a.id === made.id).expiresAt).toBe(newExpiry);
});

it("rejects a per-request expiryHours above the same cap the settings route enforces", async () => {
  const res = await req("/api/tempmail/addresses", {
    method: "POST", body: JSON.stringify({ localPart: "toolong", expiryHours: 1_000_000_000 }),
  });
  expect(res.status).toBe(400);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses WHERE local_part = 'toolong'").first();
  expect(n.n).toBe(0);
});

it("rejects a negative or fractional expiresAt on PATCH without persisting a concurrent label change", async () => {
  const made = await (await req("/api/tempmail/addresses", { method: "POST", body: JSON.stringify({ localPart: "halfwrite" }) })).json();

  const badNegative = await req(`/api/tempmail/addresses/${made.id}`, {
    method: "PATCH", body: JSON.stringify({ label: "Should not stick", expiresAt: -1 }),
  });
  expect(badNegative.status).toBe(400);

  const badFractional = await req(`/api/tempmail/addresses/${made.id}`, {
    method: "PATCH", body: JSON.stringify({ label: "Should not stick either", expiresAt: 1.5 }),
  });
  expect(badFractional.status).toBe(400);

  const { addresses } = await (await req("/api/tempmail/addresses")).json();
  // Neither PATCH's label write should have landed -- validation runs
  // (and fails) before any write happens.
  expect(addresses.find((a) => a.id === made.id).label).toBeNull();
});

it("404s a PATCH to a nonexistent address id instead of silently succeeding", async () => {
  const res = await req("/api/tempmail/addresses/does-not-exist", {
    method: "PATCH", body: JSON.stringify({ label: "ghost" }),
  });
  expect(res.status).toBe(404);
});
