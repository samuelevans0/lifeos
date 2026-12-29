import { it, expect, vi, afterEach } from "vitest";
import relay from "../../mail-relay/src/index.js";
import { verifyIngestSignature as verifyTemp } from "../../src/lib/tempmail-hmac.js";
import { verifyIngestSignature as verifyMail } from "../../src/lib/mail-hmac.js";

const ENV = {
  APP_ORIGIN: "https://os.test",
  TEMP_MAIL_DOMAIN: "374585.xyz",
  PERSONAL_MAIL_DOMAIN: "samuelevans.me",
  INGEST_SECRET: "temp-secret",
  MAIL_INGEST_SECRET: "personal-secret",
};
const RAW = new TextEncoder().encode("From: a@example.test\r\nSubject: hi\r\n\r\nbody");

function message(to, over = {}) {
  return { to, from: "a@example.test", raw: RAW, rawSize: RAW.byteLength, setReject: vi.fn(), ...over };
}

function stubFetch(...responses) {
  const f = vi.fn();
  for (const r of responses) f.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", f);
  return f;
}

const accept = () => Response.json({ action: "accept" });
const down = () => new Response("", { status: 503 });
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["x@374585.xyz", "/ingest", verifyTemp, "temp-secret", "personal-secret"],
  ["X@374585.XYZ", "/ingest", verifyTemp, "temp-secret", "personal-secret"],
  ["me+tag@samuelevans.me", "/ingest/mail", verifyMail, "personal-secret", "temp-secret"],
])("sends %s to %s signed with only that endpoint's secret", async (to, path, verify, secret, other) => {
  const f = stubFetch(accept());
  const m = message(to);
  await relay.email(m, ENV);
  const [url, { headers: h, body }] = f.mock.calls[0];
  expect(url).toBe("https://os.test" + path);
  expect(h["x-mail-to"]).toBe(to);
  expect(h["x-mail-from"]).toBe("a@example.test");
  const raw = new Uint8Array(body);
  expect(await verify(secret, h["x-mail-timestamp"], raw, h["x-mail-signature"])).toBe(true);
  expect(await verify(other, h["x-mail-timestamp"], raw, h["x-mail-signature"])).toBe(false);
  expect(m.setReject).not.toHaveBeenCalled();
});

it.each(["x@evil.test", "x@sub.374585.xyz", "nodomain"])("rejects %s without posting it", async (to) => {
  const f = stubFetch();
  const m = message(to);
  await relay.email(m, ENV);
  expect(m.setReject).toHaveBeenCalledOnce();
  expect(f).not.toHaveBeenCalled();
});

it("rejects an oversized message", async () => {
  const f = stubFetch();
  const m = message("x@374585.xyz", { rawSize: 10 * 1024 * 1024 + 1 });
  await relay.email(m, ENV);
  expect(m.setReject).toHaveBeenCalledWith("552 message too large");
  expect(f).not.toHaveBeenCalled();
});

it("passes on a rejection from LifeOS", async () => {
  stubFetch(Response.json({ action: "reject", reason: "550 nope" }));
  const m = message("x@samuelevans.me");
  await relay.email(m, ENV);
  expect(m.setReject).toHaveBeenCalledWith("550 nope");
});

it("retries once, then succeeds", async () => {
  const f = stubFetch(down(), accept());
  await relay.email(message("x@374585.xyz"), ENV);
  expect(f).toHaveBeenCalledTimes(2);
  const ids = f.mock.calls.map(([, options]) => options.headers["x-mail-delivery"]);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
});

it("throws when LifeOS stays down or a secret is missing", async () => {
  stubFetch(down(), down());
  await expect(relay.email(message("x@374585.xyz"), ENV)).rejects.toThrow("ingest unavailable");
  await expect(relay.email(message("x@374585.xyz"), { ...ENV, INGEST_SECRET: "" })).rejects.toThrow("no secret");
});
