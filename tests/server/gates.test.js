import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker, { OPEN_PATHS } from "../../src/index.js";

// Tests the ROUTER, not individual handlers -- the whole point of Task 15B
// is that origin/session gating is structural (every route inherits it by
// construction), not a per-handler habit that a future handler can forget.
// Deliberately does NOT default an `origin` header the way auth.test.js's
// and sync.test.js's `call()` helpers do, so every test here controls
// exactly which headers are present.

const ORIGIN = "https://os.test";
const EVIL = "https://evil.test";
const TOKEN = "a".repeat(64);

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const setup = () =>
  call("/api/setup", {
    method: "POST",
    headers: { origin: ORIGIN },
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM records").run();
});

describe("origin gate", () => {
  // Every non-GET route, enumerated explicitly rather than sampled -- a
  // route silently missing `checkOrigin` (exactly the bug this task fixes)
  // is the regression this list catches.
  const NON_GET_ROUTES = [
    ["/api/setup", { authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }],
    ["/api/login", { authToken: TOKEN }],
    ["/api/logout", {}],
    ["/api/password", { currentAuthToken: TOKEN, newAuthToken: TOKEN }],
    ["/api/sessions/revoke-all", {}],
    ["/api/sync", { rows: [] }],
  ];

  it.each(NON_GET_ROUTES)("403s a cross-origin POST to %s", async (path, body) => {
    const res = await call(path, {
      method: "POST",
      headers: { origin: EVIL },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(403);
  });

  // A browser navigation and a same-origin fetch differ here: GETs must not
  // be origin-gated, or the app itself would break.
  it("does not origin-gate GET /api/kdf -- works with no Origin header at all", async () => {
    const res = await call("/api/kdf");
    expect(res.status).toBe(200);
  });

  it("does not origin-gate GET /api/sync -- works with no Origin header at all", async () => {
    const cookie = cookieFrom(await setup());
    const res = await call("/api/sync?since=0", { headers: { cookie } });
    expect(res.status).toBe(200);
  });
});

describe("session gate", () => {
  const CASES = [
    ["/api/sync", "GET"],
    ["/api/sync", "POST"],
    ["/api/sessions", "GET"],
    ["/api/password", "POST"],
  ];

  it.each(CASES)("401s %s %s without a cookie", async (path, method) => {
    const init = { method, headers: { origin: ORIGIN } };
    if (method === "POST") init.body = JSON.stringify({});
    const res = await call(path, init);
    expect(res.status).toBe(401);
  });

  // Review finding: OPEN_PATHS was originally matched with `startsWith`,
  // so a future route merely sharing a prefix with an open one -- e.g.
  // /api/logindevices -- would have silently joined the session-open set.
  // That's the exact bug class this task exists to eliminate, one level
  // down. Pins exact matching: a path that is NOT literally "/api/login"
  // still requires a session, even though it starts with it.
  it("does NOT treat /api/loginXYZ as open -- exact match, not prefix", async () => {
    const res = await call("/api/loginXYZ", { headers: { origin: ORIGIN } });
    expect(res.status).toBe(401);
  });
});

describe("open set", () => {
  it("is exactly /api/health, /api/kdf, /api/setup, /api/login, /api/logout", () => {
    // Asserts against the router's OWN exported list, not a copy -- a copy
    // here would pass even if the router's real list drifted.
    expect(OPEN_PATHS).toEqual(["/api/health", "/api/kdf", "/api/setup", "/api/login", "/api/logout"]);
  });

  it("every open route is reachable without a cookie", async () => {
    expect((await call("/api/health")).status).toBe(200);
    expect((await call("/api/kdf")).status).toBe(200);

    expect((await setup()).status).toBe(200);

    const loginRes = await call("/api/login", {
      method: "POST",
      headers: { origin: ORIGIN },
      body: JSON.stringify({ authToken: TOKEN }),
    });
    expect(loginRes.status).toBe(200);

    const logoutRes = await call("/api/logout", { method: "POST", headers: { origin: ORIGIN } });
    expect(logoutRes.status).toBe(200);
  });
});

describe("machine endpoints", () => {
  // Task 18 replaced the stub with the real /api/tick handler (HMAC-signed,
  // called by a Worker-to-Worker fetch that carries no Origin header and no
  // cookie). This still proves the machine-endpoint branch is wired ahead
  // of both gates: with neither an Origin header nor a cookie present, and
  // no signature at all, the handler's OWN auth check rejects the request
  // with 403 -- but that 403 must come from THE HANDLER (error: "invalid
  // signature"), not from the origin gate (error: "origin check failed"),
  // which would mean the branch got swept behind checkOrigin after all.
  // tests/server/tick.test.js separately proves full reachability (a
  // request with a VALID signature reaches real business logic, not a
  // gate rejection). Undercut's build hit exactly this failure class when
  // a machine endpoint was added after the gates instead of before them.
  it("/api/tick's own auth rejects an unsigned request -- not the origin/session gates", async () => {
    const res = await call("/api/tick", { method: "POST" });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe("invalid signature");
    expect(body.error).not.toBe("origin check failed");
  });

  // Review finding, same class as OPEN_PATHS above: /api/tick is matched
  // EXACTLY, not as a prefix, so a future route like /api/tickets can't be
  // silently swallowed by the machine-endpoint branch (which would run it
  // through HMAC verification forever) and, more importantly, can't
  // accidentally skip both gates the way a prefix match on "/api/tick"
  // would let it.
  it("does NOT treat /api/tickets as the machine endpoint -- exact match, not prefix", async () => {
    const res = await call("/api/tickets", { method: "POST" });
    // Not the tick handler's 403: this path is gated normally, and with no
    // origin header on a non-GET request the origin gate is what stops it.
    expect(res.status).toBe(403);
  });

  it("/ingest's own auth rejects an unsigned request -- not the origin/session gates", async () => {
    const res = await call("/ingest", { method: "POST" });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("unauthorized");
  });

  it("does NOT treat /ingested as the machine endpoint -- exact match, not prefix", async () => {
    const res = await call("/ingested", { method: "POST" });
    // Not the ingest handler's answer: this path is gated normally, and with
    // no origin header on a non-GET request the origin gate stops it first.
    expect(res.status).toBe(403);
  });
});
