import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import { deliveryProblems } from "../../src/api/health.js";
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
    expect(await res.json()).toEqual({
      ok: true, lastTickAt: null, deliveredOk: false, reminderRunAt: null, debriefSentAt: null,
      problems: expect.arrayContaining(["reminder pass has not finished in 10 minutes"]),
    });
  });

  // The uptime monitor reads this field to alert when the minute tick stops.
  it("reports the cron pinger's last tick", async () => {
    await env.DB.prepare(
      "INSERT INTO debrief_state (id, last_tick_at) VALUES (1, 1796000000000) ON CONFLICT(id) DO UPDATE SET last_tick_at = excluded.last_tick_at",
    ).run();
    const res = await call("/api/health");
    expect((await res.json()).lastTickAt).toBe(1796000000000);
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

// A tick arriving is not the same as a reminder reaching the phone: the
// monitor reads deliveredOk (ship.json monitor.heartbeats ok_field).
describe("health: delivery", () => {
  const now = new Date("2026-12-11T15:00:00Z"); // 10:00 in New York
  const base = {
    debriefEnabled: true, debriefTime: "09:00", timezone: "America/New_York",
    lastSentAt: Date.parse("2026-12-11T14:00:00Z"), lastResult: "sent:1/1",
    reminderRunAt: now.getTime() - 60_000, reminderResult: "sent:1/1",
  };

  it("is clean when the reminder pass is running and today's brief went out", () => {
    expect(deliveryProblems(base, now)).toEqual([]);
  });

  it("flags a reminder pass that stopped finishing", () => {
    expect(deliveryProblems({ ...base, reminderRunAt: now.getTime() - 11 * 60_000 }, now))
      .toEqual(["reminder pass has not finished in 10 minutes"]);
  });

  it("flags a reminder that reached no device, but not a partial delivery", () => {
    expect(deliveryProblems({ ...base, reminderResult: "failed:0/2" }, now)).toEqual(["last reminder reached no device"]);
    expect(deliveryProblems({ ...base, reminderResult: "partial:1/2" }, now)).toEqual([]);
  });

  it("flags a failed or overdue morning brief, only while the brief is on", () => {
    expect(deliveryProblems({ ...base, lastResult: "failed:0/1 delivered" }, now)).toContain("last morning brief failed");
    const yesterday = { ...base, lastSentAt: Date.parse("2026-12-10T14:00:00Z") };
    expect(deliveryProblems(yesterday, now)).toEqual(["morning brief is overdue"]);
    expect(deliveryProblems(yesterday, new Date("2026-12-11T14:20:00Z"))).toEqual([]); // 09:20, inside the grace
    expect(deliveryProblems({ ...yesterday, debriefEnabled: false }, now)).toEqual([]);
  });

  it("reports deliveredOk from the stored state", async () => {
    await env.DB.prepare("DELETE FROM debrief_state").run();
    await env.DB.prepare(
      "INSERT INTO debrief_state (id, last_tick_at, reminder_run_at, reminder_result, debrief_enabled) VALUES (1, ?, ?, 'failed:0/1', 0)",
    ).bind(Date.now(), Date.now()).run();
    const body = await (await call("/api/health")).json();
    expect(body.deliveredOk).toBe(false);
    expect(body.problems).toEqual(["last reminder reached no device"]);
    expect(JSON.stringify(body)).not.toContain("failed:0/1");
  });
});
