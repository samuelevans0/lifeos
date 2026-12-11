import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('a1','x',0,1,999999999999)"),
    env.DB.prepare(
      "INSERT INTO tm_messages (id, address_id, subject, html_body, created_at) VALUES ('m1','a1','s','<p>hi <img data-mail-src=\"https://x.test/a.png\"></p>',1)"
    ),
  ]);
});

async function authed(path) {
  const cookie = await getAuthCookie(SELF, BASE);
  return SELF.fetch(BASE + path, { headers: { cookie, origin: BASE } });
}

it("serves the sanitized body with its own permissive CSP, deferring images by default", async () => {
  const res = await authed("/api/tempmail/messages/m1/body");
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toContain("script-src 'none'");
  // Framed by the app itself, so same-origin framing must stay allowed.
  expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  const html = await res.text();
  expect(html).toContain("data-mail-src");
  expect(html).not.toContain(' src="https://x.test/a.png"');
});

it("reveals images with ?images=1", async () => {
  const res = await authed("/api/tempmail/messages/m1/body?images=1");
  const html = await res.text();
  expect(html).toContain('src="https://x.test/a.png"');
});

it("requires a session, same as every other tempmail route", async () => {
  const res = await SELF.fetch(BASE + "/api/tempmail/messages/m1/body");
  expect(res.status).toBe(401);
});
