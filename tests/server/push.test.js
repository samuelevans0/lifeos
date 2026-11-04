import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

// Same call()/setup()/cookieFrom() shape as settings.test.js -- exercises the
// real router so this route inherits the origin/session gates the same way
// every non-machine route does post-Task-15B.
const ORIGIN = "https://os.test";
const TOKEN = "a".repeat(64);

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body) headers.set("content-type", "application/json");
  if (!headers.has("origin")) headers.set("origin", ORIGIN);
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];
const setup = () =>
  call("/api/setup", {
    method: "POST",
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });

const VALID = { endpoint: "https://push.example.test/sub1", keys: { p256dh: "AAAA-bbbb", auth: "CCCC-dddd" } };

const subscribe = (cookie, body) =>
  call("/api/push/subscribe", { method: "POST", headers: { cookie }, body: JSON.stringify(body) });

describe("push subscribe", () => {
  let cookie;

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM vault").run();
    await env.DB.prepare("DELETE FROM sessions").run();
    await env.DB.prepare("DELETE FROM push_subscriptions").run();
    cookie = cookieFrom(await setup());
  });

  it("is session-gated", async () => {
    const res = await call("/api/push/subscribe", { method: "POST", body: JSON.stringify(VALID) });
    expect(res.status).toBe(401);
  });

  it("stores endpoint, p256dh and auth", async () => {
    const res = await subscribe(cookie, VALID);
    expect(res.status).toBe(200);

    const row = await env.DB
      .prepare("SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ?")
      .bind(VALID.endpoint)
      .first();
    expect(row).toEqual({ endpoint: VALID.endpoint, p256dh: VALID.keys.p256dh, auth: VALID.keys.auth });
  });

  it("is idempotent on a repeated endpoint -- exactly one row, not a growing history", async () => {
    await subscribe(cookie, VALID);
    const res2 = await subscribe(cookie, VALID);
    expect(res2.status).toBe(200);

    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").first();
    expect(count.n).toBe(1);
  });

  it.each([
    ["missing endpoint", { keys: { p256dh: "AAAA", auth: "BBBB" } }],
    ["non-https endpoint", { endpoint: "http://push.example.test/sub1", keys: { p256dh: "AAAA", auth: "BBBB" } }],
    ["missing keys entirely", { endpoint: "https://push.example.test/sub1" }],
    ["missing p256dh", { endpoint: "https://push.example.test/sub1", keys: { auth: "BBBB" } }],
    ["missing auth", { endpoint: "https://push.example.test/sub1", keys: { p256dh: "AAAA" } }],
    ["empty p256dh", { endpoint: "https://push.example.test/sub1", keys: { p256dh: "", auth: "BBBB" } }],
  ])("400s a malformed subscription (%s)", async (_label, body) => {
    const res = await subscribe(cookie, body);
    expect(res.status).toBe(400);
  });
});

// Not in Task 18's own brief -- added in Task 19, which is the first task
// that needs the client to actually call pushManager.subscribe(). That call
// requires an applicationServerKey (the VAPID PUBLIC key, RFC 8292 -- never
// the private one), and nothing before this task exposed
// env.VAPID_PUBLIC_KEY to the browser at all. The key is not secret by
// design (it's handed to every push service and every subscriber), so
// there's no reason it couldn't be open -- but it's still routed through
// the same session gate as every other route here rather than special-
// cased, since there's equally no reason for it to be reachable pre-auth.
describe("vapid public key", () => {
  let cookie;

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM vault").run();
    await env.DB.prepare("DELETE FROM sessions").run();
    cookie = cookieFrom(await setup());
  });

  it("is session-gated", async () => {
    const res = await call("/api/push/vapid-key");
    expect(res.status).toBe(401);
  });

  it("returns the server's configured VAPID public key", async () => {
    const res = await call("/api/push/vapid-key", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ vapidPublicKey: env.VAPID_PUBLIC_KEY });
  });

  // Review finding: an unconditional { vapidPublicKey: env.VAPID_PUBLIC_KEY }
  // means an unset binding at deploy time (exactly Task 20's checklist item
  // to avoid forgetting) silently returns {} -- JSON.stringify drops an
  // undefined value -- and the failure only surfaces two layers downstream,
  // client-side, as a generic "Could not enable notifications." with nothing
  // naming the real cause. Pinned here so the missing-binding case has a
  // clear, server-side error instead.
  it("errors clearly, not silently, when VAPID_PUBLIC_KEY is not configured", async () => {
    const original = env.VAPID_PUBLIC_KEY;
    env.VAPID_PUBLIC_KEY = undefined;
    try {
      const res = await call("/api/push/vapid-key", { headers: { cookie } });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.error).toMatch(/VAPID_PUBLIC_KEY/);
    } finally {
      env.VAPID_PUBLIC_KEY = original;
    }
  });
});
