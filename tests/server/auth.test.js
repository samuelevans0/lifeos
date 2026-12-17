import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";
import { limitKey } from "../../src/lib/attempts.js";

const ORIGIN = "https://os.test";
const TOKEN = "a".repeat(64);
const TOKEN2 = "b".repeat(64);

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
const setup = (authToken = TOKEN) =>
  call("/api/setup", {
    method: "POST",
    body: JSON.stringify({ authToken, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM records").run();
  await env.DB.prepare("DELETE FROM login_failures").run();
});

describe("kdf discovery", () => {
  it("reports setup:false before the vault is claimed", async () => {
    expect((await (await call("/api/kdf")).json()).setup).toBe(false);
  });

  it("returns the salt and iteration count after setup", async () => {
    await setup();
    const body = await (await call("/api/kdf")).json();
    expect(body).toEqual({ setup: true, kdfSalt: "cafebabe", kdfIterations: 600000 });
  });

  it("NEVER exposes the stored password hash", async () => {
    await setup();
    const text = await (await call("/api/kdf")).text();
    expect(text).not.toMatch(/password_hash|passwordHash/);
  });
});

describe("setup", () => {
  it("claims the vault and returns a session cookie", async () => {
    const res = await setup();
    expect(res.status).toBe(200);
    expect(cookieFrom(res)).toMatch(/^sos_session=/);
  });

  it("409s a second setup attempt", async () => {
    await setup();
    expect((await setup()).status).toBe(409);
  });

  it("400s a setup missing the auth token", async () => {
    const res = await call("/api/setup", {
      method: "POST",
      body: JSON.stringify({ kdfSalt: "cafebabe", kdfIterations: 600000 }),
    });
    expect(res.status).toBe(400);
  });

  it("stores neither the auth token nor anything password-derived in the clear", async () => {
    await setup();
    const row = await env.DB.prepare("SELECT * FROM vault WHERE id = 1").first();
    expect(row.password_hash).not.toBe(TOKEN);
    expect(JSON.stringify(row)).not.toContain(TOKEN);
  });

  it("rejects a cross-origin setup and leaves the vault unclaimed", async () => {
    const res = await call("/api/setup", {
      method: "POST",
      headers: { origin: "https://evil.test" },
      body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
    });
    expect(res.status).toBe(403);

    // The window this protects is narrow (first run only) but permanent if
    // missed: an attacker who claims the vault first locks Samuel out for
    // good. Proving the attempt didn't stick is the point of this test.
    expect((await setup()).status).toBe(200);
  });
});

describe("login", () => {
  // NOT `beforeEach(setup)` -- vitest passes a TestContext as the first
  // argument, which would land in `authToken` and defeat its default value.
  beforeEach(() => setup());

  it("accepts the right token and sets a session", async () => {
    const res = await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) });
    expect(res.status).toBe(200);
    expect(cookieFrom(res)).toMatch(/^sos_session=/);
  });

  it("401s a wrong token", async () => {
    const res = await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN2 }) });
    expect(res.status).toBe(401);
  });

  it("400s a login missing the auth token", async () => {
    const res = await call("/api/login", { method: "POST", body: JSON.stringify({}) });
    expect(res.status).toBe(400);
  });

  it("rejects a cross-origin login", async () => {
    const res = await call("/api/login", {
      method: "POST",
      headers: { origin: "https://evil.test" },
      body: JSON.stringify({ authToken: TOKEN }),
    });
    expect(res.status).toBe(403);
  });

  it("returns no body content beyond ok", async () => {
    const body = await (await call("/api/login", {
      method: "POST", body: JSON.stringify({ authToken: TOKEN }),
    })).json();
    expect(body).toEqual({ ok: true });
  });
});

describe("login guessing limit", () => {
  beforeEach(() => setup());
  const from = (ip, authToken) =>
    call("/api/login", { method: "POST", headers: { "CF-Connecting-IP": ip }, body: JSON.stringify({ authToken }) });

  it("refuses an IP after 10 wrong passwords, even with the right one", async () => {
    for (let i = 0; i < 10; i++) expect((await from("198.51.100.7", TOKEN2)).status).toBe(401);
    const blocked = await from("198.51.100.7", TOKEN);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(blocked.headers.get("set-cookie")).toBeNull();
  });

  it("does not lock the owner out from another IP", async () => {
    for (let i = 0; i < 10; i++) await from("198.51.100.7", TOKEN2);
    expect((await from("203.0.113.9", TOKEN)).status).toBe(200);
  });

  it("forgets the failures after a right password", async () => {
    for (let i = 0; i < 9; i++) await from("198.51.100.7", TOKEN2);
    expect((await from("198.51.100.7", TOKEN)).status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await from("198.51.100.7", TOKEN2)).status).toBe(401);
  });

  it("lets no more than 10 of 25 parallel wrong passwords through to the check", async () => {
    const results = await Promise.all(Array.from({ length: 25 }, () => from("198.51.100.7", TOKEN2)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
    expect(statuses.filter((s) => s === 429).length).toBeGreaterThanOrEqual(15);
    expect((await from("198.51.100.7", TOKEN)).status).toBe(429);
  });

  it("counts a whole IPv6 /64 as one client", async () => {
    for (let i = 0; i < 10; i++) await from(`2001:db8:1:2::${i + 1}`, TOKEN2);
    expect((await from("2001:db8:1:2:ffff:ffff:ffff:ffff", TOKEN)).status).toBe(429);
    expect((await from("2001:db8:1:3::1", TOKEN)).status).toBe(200);
  });

  it("stops everyone after 100 attempts in the window, from any mix of addresses", async () => {
    for (let n = 0; n < 10; n++) {
      await Promise.all(Array.from({ length: 10 }, () => from(`198.51.100.${n + 10}`, TOKEN2)));
    }
    expect((await from("203.0.113.9", TOKEN)).status).toBe(429);
  });

  it("lets the IP try again once the window has passed", async () => {
    await env.DB.prepare("INSERT INTO login_failures (ip, count, window_start) VALUES (?, 10, ?)")
      .bind("198.51.100.7", Date.now() - 16 * 60 * 1000).run();
    expect((await from("198.51.100.7", TOKEN)).status).toBe(200);
  });
});

describe("limitKey", () => {
  it("keeps IPv4 addresses and cuts IPv6 to its /64", () => {
    expect(limitKey("198.51.100.7")).toBe("198.51.100.7");
    expect(limitKey("2001:DB8:0:0:1::1")).toBe("2001:db8:0:0::/64");
    expect(limitKey("2001:db8:aa:bb:cc:dd:ee:ff")).toBe("2001:db8:aa:bb::/64");
    expect(limitKey("::1")).toBe("0:0:0:0::/64");
    expect(limitKey(null)).toBe("unknown");
  });
});

describe("session gate", () => {
  let cookie;
  beforeEach(async () => {
    await setup();
    cookie = cookieFrom(await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) }));
  });

  it("401s /api/sessions without a cookie", async () => {
    expect((await call("/api/sessions")).status).toBe(401);
  });

  it("200s with a cookie", async () => {
    const res = await call("/api/sessions", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect((await res.json()).sessions.length).toBeGreaterThanOrEqual(1);
  });

  it("401s after logout", async () => {
    await call("/api/logout", { method: "POST", headers: { cookie } });
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(401);
  });

  it("401s an expired session", async () => {
    await env.DB.prepare("UPDATE sessions SET expires_at = 1").run();
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(401);
  });

  it("401s a forged token", async () => {
    expect((await call("/api/sessions", { headers: { cookie: "sos_session=deadbeef" } })).status).toBe(401);
  });

  it("revoke-all kills every session", async () => {
    await call("/api/sessions/revoke-all", { method: "POST", headers: { cookie } });
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(401);
  });

  it("rejects a cross-origin revoke-all", async () => {
    const res = await call("/api/sessions/revoke-all", {
      method: "POST",
      headers: { cookie, origin: "https://evil.test" },
    });
    expect(res.status).toBe(403);

    // A 403 that still performed the action would be the real bug -- prove
    // the session survived, not just that the response code looked right.
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(200);
  });
});

describe("password change", () => {
  let cookie;
  beforeEach(async () => {
    await setup();
    cookie = cookieFrom(await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) }));
  });

  it("requires the current token and switches to the new one", async () => {
    const res = await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(200);

    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN2 }) })).status).toBe(200);
    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) })).status).toBe(401);
  });

  it("403s when the current token is wrong, and does NOT change the password", async () => {
    const res = await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ currentAuthToken: TOKEN2, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(403);
    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) })).status).toBe(200);
  });

  it("signs out every other session and keeps this one", async () => {
    const other = cookieFrom(await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) }));
    expect((await call("/api/sessions", { headers: { cookie: other } })).status).toBe(200);
    const res = await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(200);
    expect((await call("/api/sessions", { headers: { cookie: other } })).status).toBe(401);
    expect((await call("/api/sessions", { headers: { cookie } })).status).toBe(200);
  });

  it("takes no more than 10 wrong current passwords per client", async () => {
    const attempt = (currentAuthToken) => call("/api/password", {
      method: "POST",
      headers: { cookie, "CF-Connecting-IP": "198.51.100.8" },
      body: JSON.stringify({ currentAuthToken, newAuthToken: TOKEN2 }),
    });
    for (let i = 0; i < 10; i++) expect((await attempt(TOKEN2)).status).toBe(403);
    expect((await attempt(TOKEN)).status).toBe(429);
    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) })).status).toBe(200);
  });

  it("leaves every record untouched", async () => {
    await env.DB.prepare(
      "INSERT INTO records (id, type, updated_at, device_id, deleted, body) VALUES (?,?,?,?,0,?)",
    ).bind("r1", "task", 1000, "dev", '{"title":"keep me"}').run();

    await call("/api/password", {
      method: "POST",
      headers: { cookie },
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });

    const row = await env.DB.prepare("SELECT body FROM records WHERE id = 'r1'").first();
    expect(row.body).toBe('{"title":"keep me"}');
  });

  it("401s without a session", async () => {
    const res = await call("/api/password", {
      method: "POST",
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(401);
  });

  it("rejects a cross-origin password change", async () => {
    const res = await call("/api/password", {
      method: "POST",
      headers: { cookie, origin: "https://evil.test" },
      body: JSON.stringify({ currentAuthToken: TOKEN, newAuthToken: TOKEN2 }),
    });
    expect(res.status).toBe(403);

    // A 403 that still changed the password would be the real bug -- prove
    // the old password still works, not just that the response code looked right.
    expect((await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) })).status).toBe(200);
  });
});

describe("active session list", () => {
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
  const login = async (ua) => cookieFrom(await call("/api/login", { method: "POST", headers: { "user-agent": ua }, body: JSON.stringify({ authToken: TOKEN }) }));

  it("names devices from their browser, marks this device, and never returns tokens or device ids", async () => {
    await setup();
    const phone = await login(IPHONE);
    await login(MAC);
    const res = await call("/api/sessions", { headers: { cookie: phone } });
    const text = await res.text();
    const { sessions } = JSON.parse(text);
    const names = sessions.map((s) => s.name).sort();
    expect(names).toContain("iPhone · Safari");
    expect(names).toContain("Mac · Chrome");
    expect(sessions.filter((s) => s.current).map((s) => s.name)).toEqual(["iPhone · Safari"]);
    for (const s of sessions) expect(typeof s.lastSeenAt).toBe("number");
    const tokens = (await env.DB.prepare("SELECT token, device_id FROM sessions").all()).results;
    for (const t of tokens) {
      expect(text).not.toContain(t.token);
      expect(text).not.toContain(t.device_id);
    }
  });

  it("signs out one other device by id and refuses this device's own id", async () => {
    await setup();
    const phone = await login(IPHONE);
    const mac = await login(MAC);
    const { sessions } = await (await call("/api/sessions", { headers: { cookie: phone } })).json();
    const other = sessions.find((s) => s.name === "Mac · Chrome");
    const mine = sessions.find((s) => s.current);
    const self = await call("/api/sessions/revoke", { method: "POST", headers: { cookie: phone }, body: JSON.stringify({ id: mine.id }) });
    expect(self.status).toBe(400);
    const res = await call("/api/sessions/revoke", { method: "POST", headers: { cookie: phone }, body: JSON.stringify({ id: other.id }) });
    expect(res.status).toBe(200);
    expect((await call("/api/sessions", { headers: { cookie: mac } })).status).toBe(401);
    expect((await call("/api/sessions", { headers: { cookie: phone } })).status).toBe(200);
    const missing = await call("/api/sessions/revoke", { method: "POST", headers: { cookie: phone }, body: JSON.stringify({ id: other.id }) });
    expect(missing.status).toBe(404);
  });

  it("drops expired sessions on the next sign-in", async () => {
    await setup();
    await login(MAC);
    await env.DB.prepare("UPDATE sessions SET expires_at = 1").run();
    await login(IPHONE);
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first();
    expect(n).toBe(1);
  });

  it("updates last seen at most every 5 minutes", async () => {
    await setup();
    const phone = await login(IPHONE);
    await env.DB.prepare("UPDATE sessions SET last_seen_at = 1000").run();
    await call("/api/sessions", { headers: { cookie: phone } });
    const { last_seen_at } = await env.DB.prepare("SELECT last_seen_at FROM sessions WHERE user_agent LIKE '%iPhone%'").first();
    expect(last_seen_at).toBeGreaterThan(Date.now() - 60000);
  });
});
