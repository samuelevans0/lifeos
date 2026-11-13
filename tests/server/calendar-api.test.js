// The feed endpoints. The load-bearing test here is the rejection table:
// /refresh takes no URL, and the one place a URL enters the system is
// validated against an ENUMERATED list of ways to point somewhere private.
// A guard that catches four of five is not a guard.
import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";
import { normaliseFeedUrl, refreshFeed, handleCalendarFeedPost } from "../../src/api/calendar.js";
import { getFeed, saveFeed } from "../../src/db/calendar.js";

const ORIGIN = "https://os.test";
const TOKEN = "a".repeat(64);

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  if (!headers.has("origin")) headers.set("origin", ORIGIN);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function signedIn() {
  await call("/api/setup", {
    method: "POST",
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });
  const res = await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) });
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

const ICS = [
  "BEGIN:VCALENDAR", "VERSION:2.0",
  "BEGIN:VEVENT", "UID:x@y", "SUMMARY:Dentist",
  "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const stubFetch = (body = ICS) =>
  async () => new Response(body, { status: 200, headers: { etag: '"v1"' } });

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM calendar_feeds").run();
  await env.DB.prepare("DELETE FROM debrief_state").run();
});

describe("normaliseFeedUrl", () => {
  it("accepts a plain https URL", () => {
    expect(normaliseFeedUrl("https://calendar.example.com/a.ics"))
      .toBe("https://calendar.example.com/a.ics");
  });

  it("rewrites webcal:// to https://, which is all webcal ever meant", () => {
    expect(normaliseFeedUrl("webcal://p1.icloud.com/pub/x"))
      .toBe("https://p1.icloud.com/pub/x");
  });

  const REJECTED = [
    ["plain http", "http://example.com/a.ics"],
    ["a file URL", "file:///etc/passwd"],
    ["localhost", "https://localhost/a.ics"],
    ["a localhost subdomain", "https://foo.localhost/a.ics"],
    ["an mDNS .local name", "https://printer.local/a.ics"],
    ["a .internal name", "https://metadata.internal/a.ics"],
    ["a literal IPv4 address", "https://169.254.169.254/latest/meta-data"],
    ["a loopback address", "https://127.0.0.1/a.ics"],
    ["a literal IPv6 address", "https://[::1]/a.ics"],
    ["a decimal-encoded IP", "https://2130706433/a.ics"],
    ["credentials in the URL", "https://user:pass@example.com/a.ics"],
    ["nonsense", "not a url at all"],
    ["an empty string", ""],
  ];

  for (const [label, url] of REJECTED) {
    it(`rejects ${label}`, () => {
      expect(() => normaliseFeedUrl(url)).toThrow();
    });
  }
});

describe("route gating", () => {
  const ROUTES = [
    ["GET", "/api/calendar-feed"],
    ["POST", "/api/calendar-feed"],
    ["DELETE", "/api/calendar-feed"],
    ["POST", "/api/calendar-feed/refresh"],
  ];

  for (const [method, path] of ROUTES) {
    it(`${method} ${path} is 401 without a session`, async () => {
      const res = await call(path, {
        method,
        body: method === "POST" ? JSON.stringify({ url: "https://x.test/a.ics" }) : undefined,
      });
      expect(res.status).toBe(401);
    });
  }

  it("rejects a cross-origin write even with a valid cookie", async () => {
    const cookie = await signedIn();
    const res = await call("/api/calendar-feed", {
      method: "DELETE",
      headers: { origin: "https://evil.test", cookie },
    });
    expect(res.status).toBe(403);
  });
});

describe("refreshFeed", () => {
  const install = () =>
    saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });

  it("reports none when no feed is registered", async () => {
    expect((await refreshFeed(env, { fetchImpl: stubFetch() })).status).toBe("none");
  });

  it("fetches, parses and stores", async () => {
    await install();
    const res = await refreshFeed(env, {
      fetchImpl: stubFetch(), now: () => Date.parse("2026-08-01T12:00:00Z"),
    });
    expect(res.status).toBe("updated");
    const feed = await getFeed(env.DB);
    expect(feed.eventCount).toBe(1);
    expect(feed.events[0]).toMatchObject({ title: "Dentist", date: "2026-08-22" });
    expect(feed.lastSuccessAt).toBeTruthy();
    expect(feed.lastError).toBeNull();
  });

  it("sends If-None-Match once it has an etag, and a 304 keeps the cache", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });

    let seen = null;
    const conditional = async (url, init) => {
      seen = init.headers["If-None-Match"];
      return new Response(null, { status: 304 });
    };
    const res = await refreshFeed(env, {
      fetchImpl: conditional, force: true, now: () => t0 + 60000,
    });

    expect(seen).toBe('"v1"');
    expect(res.status).toBe("notmodified");
    const feed = await getFeed(env.DB);
    expect(feed.eventCount).toBe(1);
    expect(feed.lastSuccessAt).toBe(t0 + 60000);
  });

  it("returns the cache untouched inside the rate-limit window", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });

    let called = false;
    const res = await refreshFeed(env, {
      now: () => t0 + 60000,
      fetchImpl: async () => { called = true; return new Response(ICS); },
    });

    expect(res.status).toBe("fresh");
    expect(called).toBe(false);
  });

  it("force overrides the rate limit", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });
    const res = await refreshFeed(env, {
      fetchImpl: stubFetch(), force: true, now: () => t0 + 1000,
    });
    expect(res.status).toBe("updated");
  });

  it("records an upstream error without losing the events it already had", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });

    const res = await refreshFeed(env, {
      force: true,
      now: () => t0 + 60000,
      fetchImpl: async () => new Response("nope", { status: 404 }),
    });

    expect(res.status).toBe("error");
    const feed = await getFeed(env.DB);
    expect(feed.lastError).toContain("404");
    expect(feed.eventCount).toBe(1);
    expect(feed.lastAttemptAt).toBe(t0 + 60000);
    expect(feed.lastSuccessAt).toBe(t0);
  });

  it("records a thrown network error rather than propagating it", async () => {
    await install();
    const res = await refreshFeed(env, {
      force: true,
      fetchImpl: async () => { throw new Error("connection reset"); },
    });
    expect(res.status).toBe("error");
    expect((await getFeed(env.DB)).lastError).toContain("connection reset");
  });

  it("refuses a body larger than the cap", async () => {
    await install();
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    const body = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 100; i += 1) controller.enqueue(chunk);
        controller.close();
      },
    });
    const res = await refreshFeed(env, {
      force: true,
      fetchImpl: async () => new Response(body, { status: 200 }),
      maxBytes: 1024,
    });
    expect(res.status).toBe("error");
    expect((await getFeed(env.DB)).lastError).toMatch(/too large/i);
  });

  it("reports a feed that parses to zero events as a success, not a failure", async () => {
    await install();
    const empty = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
    const res = await refreshFeed(env, { force: true, fetchImpl: stubFetch(empty) });
    expect(res.status).toBe("updated");
    const feed = await getFeed(env.DB);
    expect(feed.eventCount).toBe(0);
    expect(feed.lastError).toBeNull();
    expect(feed.lastSuccessAt).toBeTruthy();
  });
});

describe("the routes", () => {
  it("GET answers with a null feed before one is registered", async () => {
    const cookie = await signedIn();
    const res = await call("/api/calendar-feed", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ feed: null });
  });

  it("POST rejects a bad URL with 400 and stores nothing", async () => {
    const cookie = await signedIn();
    const res = await call("/api/calendar-feed", {
      method: "POST", headers: { cookie },
      body: JSON.stringify({ url: "https://127.0.0.1/a.ics" }),
    });
    expect(res.status).toBe(400);
    expect(await getFeed(env.DB)).toBeNull();
  });

  it("DELETE forgets the feed", async () => {
    const cookie = await signedIn();
    await saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });
    const res = await call("/api/calendar-feed", { method: "DELETE", headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await getFeed(env.DB)).toBeNull();
  });

  // Driven at the handler rather than through the router so the fetch can be
  // injected: the routing itself is already pinned by the gating suite above,
  // and a test that depends on real outbound DNS is a test that fails for
  // reasons that have nothing to do with this code.
  it("POST registers the URL, normalises it, and fetches it straight away", async () => {
    const req = new Request(`${ORIGIN}/api/calendar-feed`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ url: "webcal://x.test/a.ics", label: "Phone" }),
    });
    const res = await handleCalendarFeedPost(req, env, { fetchImpl: stubFetch() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("updated");
    expect(body.feed.url).toBe("https://x.test/a.ics");
    expect(body.feed.label).toBe("Phone");
    expect(body.feed.eventCount).toBe(1);
  });

  it("POST falls back to a default label rather than storing an empty one", async () => {
    const req = new Request(`${ORIGIN}/api/calendar-feed`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ url: "https://x.test/a.ics", label: "   " }),
    });
    const res = await handleCalendarFeedPost(req, env, { fetchImpl: stubFetch() });
    expect((await res.json()).feed.label).toBe("Subscribed");
  });

  it("GET returns a registered feed, without its events being records", async () => {
    const cookie = await signedIn();
    await saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Phone", createdAt: 1 });
    const res = await call("/api/calendar-feed", { headers: { cookie } });
    const body = await res.json();
    expect(body.feed).toMatchObject({ url: "https://x.test/a.ics", label: "Phone", eventCount: 0 });
    // Feed events must never enter the records table -- they are derived,
    // they are not his, and they would ride his sync, backup and export.
    const records = await env.DB.prepare("SELECT COUNT(*) AS n FROM records").first();
    expect(records.n).toBe(0);
  });
});
