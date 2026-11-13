import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker, { OPEN_PATHS } from "../../src/index.js";

// Guarantees that are cheap to check HERE and expensive to discover live
// (Task 20). Each test below pins a specific incident from a sibling
// project rather than a generic smoke check -- see each test's comment.

const ORIGIN = "https://os.test";
const TOKEN = "a".repeat(64);

// Deliberately mirrors gates.test.js's call() -- NOT a version that
// defaults an Origin header -- so every test here controls exactly which
// headers are present, the same reasoning gates.test.js documents.
async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const cookieFrom = (res) => (res.headers.get("set-cookie") || "").split(";")[0];

async function setupAndLogin() {
  const res = await call("/api/setup", {
    method: "POST",
    headers: { origin: ORIGIN },
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });
  return cookieFrom(res);
}

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM records").run();
});

describe("deploy readiness", () => {
  // Design doc §2.1: SamuelOS is noindexed in three layers, one of which is
  // "X-Robots-Tag set in the Worker -- Pages advanced mode ignores
  // _headers for assets served via env.ASSETS.fetch." A header set only in
  // a public/_headers file would look completely fine against every /api
  // route tested elsewhere in this suite (those never reach
  // env.ASSETS.fetch) and be silently ABSENT on the actual HTML shell and
  // every static asset in production -- exactly the gap this project has
  // no public/_headers file to hide behind. Hitting "/" forces the request
  // through src/index.js's env.ASSETS.fetch fallthrough, not a json()
  // response, so this only passes if withHeaders wraps THAT path too.
  it("serves X-Robots-Tag on a static asset response, from the Worker wrapper -- not a _headers file", async () => {
    const res = await call("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  });

  // Found BY this test, not assumed: the router originally applied
  // requireSession() to every path, not just /api/*, which 401'd GET /
  // itself for anyone without a cookie -- including a first-time visitor,
  // since client/main.js's boot() loads the static shell FIRST and only
  // then calls checkSession() (GET /api/sessions) to decide "login" vs.
  // "shell". A session-gated "/" means the browser never gets far enough
  // to run the JS that would let anyone log in or complete first-run setup
  // at all -- the single most severe way this app could fail live, and the
  // exact reason this suite exists. src/index.js now scopes the session
  // gate to `path.startsWith("/api/")` specifically.
  it("serves the static shell (GET /) with no session cookie -- the SPA cannot show a login screen otherwise", async () => {
    const res = await call("/");
    expect(res.status).toBe(200);
    expect(res.status).not.toBe(401);
  });

  // Design doc §2.1 commits to noindexing in three layers: <meta>,
  // robots.txt, and X-Robots-Tag. public/robots.txt did not exist until
  // Task 20 -- found missing while writing this suite's own "three-layer
  // noindex" claim in README.md/docs/DEPLOY.md, and added (public/robots.txt)
  // since asserting a guarantee this file doesn't actually check would be
  // exactly the kind of silently-false claim this suite exists to prevent.
  //
  // The file is no longer a blanket disallow, and the difference is
  // deliberate rather than a weakening. "Block the crawler" and "get this
  // URL out of the index" are OPPOSITE instructions: a page blocked in
  // robots.txt can still be indexed URL-only, because the crawler never
  // fetches it and therefore never sees the noindex telling it not to. So
  // search engines are allowed to fetch (and then obey noindex), while AI
  // training and answer-engine crawlers -- to which noindex means nothing --
  // are refused outright.
  it("lets search engines fetch, so they can read the noindex", async () => {
    const res = await call("/robots.txt");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("User-agent: Googlebot");
    expect(body).toContain("Allow: /");
  });

  it("refuses the AI training and answer-engine crawlers by name", async () => {
    const body = await (await call("/robots.txt")).text();
    for (const bot of [
      "GPTBot", "ChatGPT-User", "OAI-SearchBot",
      "ClaudeBot", "anthropic-ai",
      "Google-Extended", "Applebot-Extended",
      "PerplexityBot", "CCBot", "Bytespider", "meta-externalagent",
    ]) {
      expect(body).toContain(`User-agent: ${bot}`);
    }
  });

  it("still ends with a catch-all disallow for everything unnamed", async () => {
    const body = await (await call("/robots.txt")).text();
    const tail = body.slice(body.lastIndexOf("User-agent: *"));
    expect(tail).toContain("Disallow: /");
  });

  // health.test.js already proves an unknown /api path 401s/404s as JSON.
  // Pinned again here, explicitly against "200 with the HTML shell" -- the
  // actual failure mode a misrouted client-side fetch would hit in
  // production if the catch-all ever fell through to env.ASSETS.fetch's
  // SPA behavior instead of a deliberate 404. A client expecting JSON that
  // gets index.html at 200 fails confusingly (a JSON.parse error deep in
  // application code) rather than obviously.
  it("404s /api/unknown as JSON rather than serving index.html at 200", async () => {
    const cookie = await setupAndLogin();
    const res = await call("/api/unknown", { headers: { cookie } });
    expect(res.status).not.toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.text();
    expect(body.toLowerCase()).not.toContain("<!doctype");
    expect(body.toLowerCase()).not.toContain("<html");
  });

  // My Email lost hours to exactly this: a hand-configured caller (there, a
  // relay Worker; here, the cron pinger, or any client typo) sent a
  // trailing slash, missed the router's exact-equality match, and fell
  // through to env.ASSETS.fetch, which answers a non-GET with a bare 405 --
  // not the API's real response, and nothing in that 405 says why. Covers
  // both GET and POST since the original incident was specifically a POST.
  describe("/api/sync/ and /api/sync are treated identically", () => {
    it("GET", async () => {
      const cookie = await setupAndLogin();
      const withSlash = await call("/api/sync/?since=0", { headers: { cookie } });
      const withoutSlash = await call("/api/sync?since=0", { headers: { cookie } });
      expect(withSlash.status).toBe(200);
      expect(withSlash.status).toBe(withoutSlash.status);
      expect(await withSlash.json()).toEqual(await withoutSlash.json());
    });

    it("POST", async () => {
      const cookie = await setupAndLogin();
      const res = await call("/api/sync/", {
        method: "POST",
        headers: { cookie, origin: ORIGIN },
        body: JSON.stringify({ rows: [] }),
      });
      expect(res.status).not.toBe(405);
      expect(res.status).toBe(200);
    });
  });

  // The exact reachable-without-a-session set, enumerated rather than
  // sampled, and checked against the ROUTER'S OWN export -- a hand-copied
  // list here could drift from src/index.js silently and this test would
  // keep passing straight through a real regression. /api/tick is
  // deliberately absent from OPEN_PATHS and from the reachability list
  // below: it sits in its own machine-endpoint branch ahead of OPEN_PATHS
  // entirely (HMAC auth via src/lib/hmac.js, not session-open status), so
  // asserting it here would pin the wrong contract.
  describe("the open route set", () => {
    it("is exactly /api/health, /api/kdf, /api/setup, /api/login, /api/logout", () => {
      expect(OPEN_PATHS).toEqual(["/api/health", "/api/kdf", "/api/setup", "/api/login", "/api/logout"]);
    });

    it("does NOT include /api/tick -- that route has its own machine auth, not session-open status", () => {
      expect(OPEN_PATHS).not.toContain("/api/tick");
    });

    it("every OPEN_PATHS route is reachable with no session cookie at all", async () => {
      expect((await call("/api/health")).status).toBe(200);
      expect((await call("/api/kdf")).status).toBe(200);

      const setupRes = await call("/api/setup", {
        method: "POST",
        headers: { origin: ORIGIN },
        body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
      });
      expect(setupRes.status).toBe(200);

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
});
