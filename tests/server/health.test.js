import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

async function call(path, init) {
  const request = new Request(`https://os.test${path}`, init);
  const ctx = createExecutionContext();
  const response = await worker.fetch(request, env, ctx);
  await waitOnExecutionContext(ctx);
  return response;
}

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];

describe("health", () => {
  // The "once authenticated" case below claims the vault via /api/setup --
  // clear it back out so it can't leak into "has the schema applied" or any
  // later run of this file.
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM vault").run();
    await env.DB.prepare("DELETE FROM sessions").run();
  });

  it("returns ok with no tick recorded yet", async () => {
    await env.DB.prepare("DELETE FROM debrief_state").run();
    const res = await call("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, lastTickAt: null });
  });

  // The uptime monitor reads this field to alert when the minute tick stops.
  it("reports the cron pinger's last tick", async () => {
    await env.DB.prepare(
      "INSERT INTO debrief_state (id, last_tick_at) VALUES (1, 1796000000000) ON CONFLICT(id) DO UPDATE SET last_tick_at = excluded.last_tick_at",
    ).run();
    const res = await call("/api/health");
    expect(await res.json()).toEqual({ ok: true, lastTickAt: 1796000000000 });
  });

  // frame-ancestors in public/index.html's meta CSP is ignored by browsers,
  // so these headers are the only thing stopping another site framing the app.
  it("refuses framing and pins HTTPS on every response", async () => {
    const res = await call("/api/health");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it("noindexes every response", async () => {
    const res = await call("/api/health");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  });

  // Task 15B behavior change: the session gate in src/index.js checks the
  // requested path against OPEN_PREFIXES before dispatch ever runs, so an
  // unmatched /api/* path is covered by it too, same as a real route -- it
  // is NOT special-cased to fall through to the dispatcher's 404 first.
  // That is a deliberate fail-closed default (an unauthenticated probe of
  // an unlisted path gets 401, not a 404 confirming what does/doesn't
  // exist), not a regression: this test previously asserted 404 here.
  it("401s an unknown api path without a session, as json, not html", async () => {
    const res = await call("/api/nope");
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("404s an unknown api path as json, not html, once authenticated", async () => {
    const origin = "https://os.test";
    const setupRes = await call("/api/setup", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ authToken: "a".repeat(64), kdfSalt: "cafebabe", kdfIterations: 600000 }),
    });
    const cookie = cookieFrom(setupRes);

    const res = await call("/api/nope", { headers: { cookie } });
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("has the schema applied", async () => {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM records").first();
    expect(row.n).toBe(0);
  });
});
