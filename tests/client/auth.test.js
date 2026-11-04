import { describe, it, expect, vi } from "vitest";
import { deriveAuthToken } from "../../client/core/crypto.js";
import { setupVault, login, changePassword, checkSession, screenFor } from "../../client/core/auth.js";

// A tiny in-memory server that actually verifies the PBKDF2 output the way
// src/db/vault.js does -- not a canned-response stub. It tracks one vault
// row (authToken/kdfSalt/kdfIterations, mirroring the real `vault` table)
// and answers /api/kdf, /api/setup, /api/login and /api/password the same
// way the real routes do (401 on a login mismatch, 403 on a wrong current
// password, 409 if setup runs twice). Every call is recorded verbatim --
// including the raw serialized body string -- so tests can assert against
// the actual bytes that would go over the wire, not against an object we
// constructed ourselves.
function createFakeServer() {
  let vault = null;
  const calls = [];

  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const fail = (status) => ({ ok: false, status, json: async () => ({ error: "denied" }) });

  async function handle(url, init = {}) {
    const method = (init.method || "GET").toUpperCase();
    const path = String(url).split("?")[0];
    calls.push({ method, path, body: init.body });

    if (method === "GET" && path === "/api/kdf") {
      if (!vault) return ok({ setup: false });
      return ok({ setup: true, kdfSalt: vault.kdfSalt, kdfIterations: vault.kdfIterations });
    }

    if (method === "POST" && path === "/api/setup") {
      if (vault) return fail(409);
      const body = JSON.parse(init.body);
      vault = { authToken: body.authToken, kdfSalt: body.kdfSalt, kdfIterations: body.kdfIterations };
      return ok({ ok: true });
    }

    if (method === "POST" && path === "/api/login") {
      const body = JSON.parse(init.body);
      if (!vault || body.authToken !== vault.authToken) return fail(401);
      return ok({ ok: true });
    }

    if (method === "POST" && path === "/api/password") {
      const body = JSON.parse(init.body);
      if (!vault || body.currentAuthToken !== vault.authToken) return fail(403);
      vault.authToken = body.newAuthToken;
      return ok({ ok: true });
    }

    throw new Error(`fake server: no route for ${method} ${path}`);
  }

  return {
    fetchImpl: vi.fn(handle),
    calls,
    setVault: (v) => {
      vault = v;
    },
  };
}

function bodyOf(calls, path) {
  const call = calls.find((c) => c.path === path);
  if (!call) throw new Error(`no call recorded for ${path}`);
  return JSON.parse(call.body);
}

describe("setupVault", () => {
  it("generates a random kdf salt and sends 600000 iterations", async () => {
    const { fetchImpl, calls } = createFakeServer();

    await setupVault("correct horse battery staple", fetchImpl);

    const body = bodyOf(calls, "/api/setup");
    // 16 random bytes, hex-encoded: 32 lowercase hex chars.
    expect(body.kdfSalt).toMatch(/^[0-9a-f]{32}$/);
    expect(body.kdfIterations).toBe(600000);
  });

  it("never sends the raw password", async () => {
    // The single most important assertion in this file: check the actual
    // serialized request body string, not a variable we control.
    const { fetchImpl, calls } = createFakeServer();
    const password = "super-secret-raw-password-value";

    await setupVault(password, fetchImpl);

    const setupCall = calls.find((c) => c.path === "/api/setup");
    expect(typeof setupCall.body).toBe("string");
    expect(setupCall.body).not.toContain(password);
  });
});

describe("login", () => {
  it("derives the same token as setup for the same password", async () => {
    const { fetchImpl } = createFakeServer();
    const password = "correct horse battery staple";

    await setupVault(password, fetchImpl);

    await expect(login(password, fetchImpl)).resolves.toEqual({ ok: true });
  });

  it("throws wrong-password for an incorrect password", async () => {
    const { fetchImpl } = createFakeServer();
    await setupVault("the-real-password", fetchImpl);

    await expect(login("not-the-real-password", fetchImpl)).rejects.toThrow("wrong-password");
  });

  it("fetches the salt from /api/kdf rather than assuming one", async () => {
    const { fetchImpl, calls, setVault } = createFakeServer();
    const password = "correct horse battery staple";
    // A salt setupVault() would never itself generate (fixed, recognisable),
    // planted directly into the fake vault so the only way login() can
    // possibly derive a matching token is by reading it back from /api/kdf.
    const plantedSalt = "deadbeefdeadbeefdeadbeefdeadbeef";
    const authToken = await deriveAuthToken(password, plantedSalt, 600000);
    setVault({ authToken, kdfSalt: plantedSalt, kdfIterations: 600000 });

    await expect(login(password, fetchImpl)).resolves.toEqual({ ok: true });
    expect(calls.some((c) => c.method === "GET" && c.path === "/api/kdf")).toBe(true);
  });

  it("uses the server's stated iteration count, not a hardcoded one", async () => {
    // If the server ever raises 600k, the client must follow without a
    // rebuild -- proven here by planting a vault whose iteration count is
    // deliberately neither 600000 nor a typical test constant.
    const { fetchImpl, setVault } = createFakeServer();
    const password = "correct horse battery staple";
    const salt = "0123456789abcdef0123456789abcdef";
    const oddIterations = 4242;
    const authToken = await deriveAuthToken(password, salt, oddIterations);
    setVault({ authToken, kdfSalt: salt, kdfIterations: oddIterations });

    await expect(login(password, fetchImpl)).resolves.toEqual({ ok: true });
  });
});

describe("changePassword", () => {
  it("sends both the current and the new token", async () => {
    const { fetchImpl, calls } = createFakeServer();
    await setupVault("old-password-value", fetchImpl);

    await changePassword("old-password-value", "new-password-value", fetchImpl);

    const body = bodyOf(calls, "/api/password");
    expect(body.currentAuthToken).toMatch(/^[0-9a-f]{64}$/);
    expect(body.newAuthToken).toMatch(/^[0-9a-f]{64}$/);
    expect(body.currentAuthToken).not.toBe(body.newAuthToken);
  });

  it("never sends either raw password", async () => {
    const { fetchImpl, calls } = createFakeServer();
    const oldPassword = "old-raw-password-value";
    const newPassword = "new-raw-password-value";
    await setupVault(oldPassword, fetchImpl);

    await changePassword(oldPassword, newPassword, fetchImpl);

    const passwordCall = calls.find((c) => c.path === "/api/password");
    expect(passwordCall.body).not.toContain(oldPassword);
    expect(passwordCall.body).not.toContain(newPassword);
    // Belt and suspenders: the setup call earlier in the same test must not
    // have leaked either password either.
    const setupCall = calls.find((c) => c.path === "/api/setup");
    expect(setupCall.body).not.toContain(oldPassword);
  });

  // Beyond the brief's eight enumerated cases: the self-review checklist
  // separately requires confirming that a password change keeps the same
  // kdf_salt (only the server-side password_salt rotates -- see the brief's
  // note under the reference implementation). That is easy to verify
  // directly against the real derivation rather than eyeballing the code, so
  // it gets a real test.
  it("derives both tokens against the existing kdf_salt and sends no new salt", async () => {
    const { fetchImpl, calls } = createFakeServer();
    const oldPassword = "old-password-value";
    const newPassword = "new-password-value";
    await setupVault(oldPassword, fetchImpl);
    const setupBody = bodyOf(calls, "/api/setup");

    await changePassword(oldPassword, newPassword, fetchImpl);
    const passwordBody = bodyOf(calls, "/api/password");

    expect(passwordBody.kdfSalt).toBeUndefined();
    expect(passwordBody.currentAuthToken).toBe(
      await deriveAuthToken(oldPassword, setupBody.kdfSalt, setupBody.kdfIterations),
    );
    expect(passwordBody.newAuthToken).toBe(
      await deriveAuthToken(newPassword, setupBody.kdfSalt, setupBody.kdfIterations),
    );

    // Proof it actually works end to end: logging in with the new password
    // still succeeds against the unrotated kdf_salt -- no other device would
    // be locked out by this change.
    await expect(login(newPassword, fetchImpl)).resolves.toEqual({ ok: true });
  });
});

// Follow-up fix, post-review: the product requirement is "password lock, but
// stay signed in via cookies," so a fresh page load must not force the
// password prompt when the 90-day session cookie is still valid. `/api/kdf`
// carries no auth signal and the cookie is HttpOnly (unreadable from JS), so
// `checkSession` probes `GET /api/sessions` (session-gated since Task 7)
// purely as a "is the cookie still good" check. Three outcomes, not two: a
// thrown request (offline) must not collapse into "unauthenticated" -- the
// local-first store is still usable without the network, and gating behind
// a login form whose submission cannot succeed serves no one.
describe("checkSession", () => {
  it('reports "authenticated" on a 200 from /api/sessions -- boot must skip the login screen', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ sessions: [] }) }));

    await expect(checkSession(fetchImpl)).resolves.toBe("authenticated");
    expect(fetchImpl).toHaveBeenCalledWith("/api/sessions");
  });

  it('reports "unauthenticated" on a 401 from /api/sessions -- boot must show the login screen', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ error: "unauthorized" }) }));

    await expect(checkSession(fetchImpl)).resolves.toBe("unauthenticated");
  });

  it('reports "offline" (not "unauthenticated") when the probe throws', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });

    await expect(checkSession(fetchImpl)).resolves.toBe("offline");
  });

  it('reports "offline" (not "unauthenticated") on a 500 -- the server is reachable but broken, not "logged out"', async () => {
    // A 500 gating the owner behind a login form that cannot possibly
    // succeed is the same unusable-form problem as a dropped connection,
    // from a different cause -- only a real 401 from `requireSession`
    // means "no session."
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: "boom" }) }));

    await expect(checkSession(fetchImpl)).resolves.toBe("offline");
  });
});

// Follow-up fix, second round of review: checkSession() itself was fully
// covered, but the code turning its answer into what actually appears on
// screen (client/main.js's dispatch) had no test at all -- an inverted
// comparison there would show the login form to an already-authenticated
// owner, the exact bug this task was sent back for, and the committed
// suite would have stayed green. Per the review, that decision is now a
// pure function, exported and tested directly, rather than living inline
// in main.js's boot() where only a DOM environment (deliberately not
// added -- this codebase's pattern is pure logic + screenshot-verified
// views) could exercise it.
describe("screenFor", () => {
  it('maps "authenticated" to "shell"', () => {
    expect(screenFor("authenticated")).toBe("shell");
  });

  it('maps "unauthenticated" to "login"', () => {
    expect(screenFor("unauthenticated")).toBe("login");
  });

  it('maps "offline" to "shell-offline"', () => {
    expect(screenFor("offline")).toBe("shell-offline");
  });

  it('maps an unrecognized state to "shell-offline", never "login"', () => {
    // The failure mode being guarded against is an unknown/future
    // sessionState value silently gating the owner behind a password
    // form. "shell-offline" is the safe default for the same reason the
    // real "offline" branch is: it surfaces cached local-first data with a
    // visible indicator instead of either assuming full connectivity
    // ("shell") or blocking access outright ("login").
    expect(screenFor("some-future-state-nobody-wrote-yet")).toBe("shell-offline");
    expect(screenFor(undefined)).toBe("shell-offline");
  });
});
