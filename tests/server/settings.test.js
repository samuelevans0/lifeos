import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

// Same call()/setup()/cookieFrom() shape as sync.test.js and auth.test.js --
// exercises the real router (src/index.js), not the handler in isolation,
// so the route inherits the origin/session gates the same way every other
// route does post-Task-15B (see src/index.js's comment on OPEN_PATHS: this
// route must NOT add its own checkOrigin/requireSession call).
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

const get = (cookie) => call("/api/debrief-settings", { headers: { cookie } });
const post = (cookie, body, extraHeaders = {}) =>
  call("/api/debrief-settings", {
    method: "POST",
    headers: { cookie, ...extraHeaders },
    body: JSON.stringify(body),
  });

// Deliberately NOT the defaults, so a round-trip test can't accidentally
// pass by comparing two untouched defaults against each other.
const VALID = { debriefTime: "07:30", debriefEnabled: false, timezone: "America/Los_Angeles" };

describe("debrief settings", () => {
  let cookie;

  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM vault").run();
    await env.DB.prepare("DELETE FROM sessions").run();
    await env.DB.prepare("DELETE FROM debrief_state").run();
    cookie = cookieFrom(await setup());
  });

  it("401s both GET and POST without a session", async () => {
    expect((await call("/api/debrief-settings")).status).toBe(401);
    const res = await call("/api/debrief-settings", { method: "POST", body: JSON.stringify(VALID) });
    expect(res.status).toBe(401);
  });

  it("POST persists debriefTime, debriefEnabled and timezone", async () => {
    const res = await post(cookie, VALID);
    expect(res.status).toBe(200);

    // Read the raw row rather than round-tripping through GET -- this test
    // is specifically about what POST writes to debrief_state, the table
    // the cron tick actually reads (spec 3.6 / the design point this task
    // brief calls out).
    const row = await env.DB.prepare(
      "SELECT debrief_time, debrief_enabled, timezone FROM debrief_state WHERE id = 1",
    ).first();
    expect(row).toEqual({ debrief_time: "07:30", debrief_enabled: 0, timezone: "America/Los_Angeles" });
  });

  it("GET reads back what POST wrote", async () => {
    await post(cookie, VALID);
    const body = await (await get(cookie)).json();
    // POST only ever writes debriefTime/debriefEnabled/timezone -- no tick
    // has run in this test, so lastResult/lastTickAt are still unset.
    expect(body).toEqual({ ...VALID, lastResult: null, lastTickAt: null });
  });

  it("defaults are 09:00, enabled, America/New_York when nothing has been set", async () => {
    const body = await (await get(cookie)).json();
    expect(body).toEqual({
      debriefTime: "09:00",
      debriefEnabled: true,
      timezone: "America/New_York",
      lastResult: null,
      lastTickAt: null,
    });
  });

  it("surfaces last_result and last_tick_at written by /api/tick, not just the schedule POST writes", async () => {
    await post(cookie, VALID); // creates the row (no tick has run yet)
    // Written directly at the DB layer -- this is specifically about GET
    // reflecting whatever /api/tick (a completely different route) leaves
    // behind, not about re-testing tick's own logic.
    await env.DB
      .prepare("UPDATE debrief_state SET last_result = ?, last_tick_at = ? WHERE id = 1")
      .bind("sent:1/1", 1755000000000)
      .run();

    const body = await (await get(cookie)).json();

    expect(body.lastResult).toBe("sent:1/1");
    expect(body.lastTickAt).toBe(1755000000000);
  });

  it("rejects an invalid time with 400 and leaves the stored value untouched", async () => {
    for (const bad of ["25:00", "9:00", "abc"]) {
      const res = await post(cookie, { ...VALID, debriefTime: bad });
      expect(res.status).toBe(400);
    }
    // None of the three bad attempts above must have partially written --
    // the default is still what GET reports.
    const body = await (await get(cookie)).json();
    expect(body.debriefTime).toBe("09:00");
  });

  it("rejects an unknown IANA timezone with 400", async () => {
    const res = await post(cookie, { ...VALID, timezone: "Not/AZone" });
    expect(res.status).toBe(400);
  });

  it("403s a cross-origin POST", async () => {
    const res = await post(cookie, VALID, { origin: "https://evil.test" });
    expect(res.status).toBe(403);
  });

  it("POST is idempotent: repeating the same write leaves exactly one row with the same values", async () => {
    await post(cookie, VALID);
    const res2 = await post(cookie, VALID);
    expect(res2.status).toBe(200);

    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM debrief_state").first();
    expect(count.n).toBe(1);

    const body = await (await get(cookie)).json();
    expect(body).toEqual({ ...VALID, lastResult: null, lastTickAt: null });
  });
});
