import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";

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
