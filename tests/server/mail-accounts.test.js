import { beforeEach, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";
import {
  authorizationUrl, callbackUrl, openToken, sealToken, sha256Url,
} from "../../src/lib/mail-oauth.js";
import { consumeOAuthState, getConnectedAccount, saveOAuthState } from "../../src/db/mail-accounts.js";
import {
  handleMailConnectionCallback, connectedAccessToken, withConnectedAccount,
} from "../../src/api/mail-accounts.js";
import { listProviderInbox } from "../../src/lib/connected-mail.js";

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM mail_oauth_states").run();
  await env.DB.prepare("DELETE FROM mail_connected_accounts").run();
});

it("seals tokens with random nonces and rejects a different key", async () => {
  const first = await sealToken(env.MAIL_OAUTH_ENC_KEY, "secret-refresh-token");
  const second = await sealToken(env.MAIL_OAUTH_ENC_KEY, "secret-refresh-token");
  expect(first).not.toBe(second);
  expect(first).not.toContain("secret-refresh-token");
  expect(await openToken(env.MAIL_OAUTH_ENC_KEY, first)).toBe("secret-refresh-token");
  await expect(openToken("AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE", first)).rejects.toThrow();
});

it("makes a short-lived OAuth state single use", async () => {
  const hash = await sha256Url("random-state");
  const now = Math.floor(Date.now() / 1000);
  await saveOAuthState(env.DB, { stateHash: hash, provider: "gmail", verifier: "v", expiresAt: now + 60 });
  expect(await consumeOAuthState(env.DB, hash, now)).toMatchObject({ provider: "gmail", code_verifier: "v" });
  expect(await consumeOAuthState(env.DB, hash, now)).toBeNull();
  await saveOAuthState(env.DB, { stateHash: hash, provider: "gmail", verifier: "v", expiresAt: now - 1 });
  expect(await consumeOAuthState(env.DB, hash, now)).toBeNull();
});

it("sends a configured provider sign-in URL only to a logged-in SamuelOS user", async () => {
  const without = await SELF.fetch(BASE + "/api/mail/accounts/connect/gmail", {
    method: "POST", headers: { origin: BASE },
  });
  expect(without.status).toBe(401);

  const cookie = await getAuthCookie(SELF, BASE);
  const response = await SELF.fetch(BASE + "/api/mail/accounts/connect/gmail", {
    method: "POST", headers: { origin: BASE, cookie },
  });
  expect(response.status).toBe(200);
  const { url } = await response.json();
  const redirect = new URL(url);
  expect(redirect.origin).toBe("https://accounts.google.com");
  expect(redirect.searchParams.get("redirect_uri")).toBe(callbackUrl(env));
  expect(redirect.searchParams.get("access_type")).toBe("offline");
  expect(redirect.searchParams.get("code_challenge_method")).toBe("S256");
  expect(redirect.searchParams.get("state")).toBeTruthy();
  const stateHash = await sha256Url(redirect.searchParams.get("state"));
  expect(await env.DB.prepare("SELECT provider FROM mail_oauth_states WHERE state_hash = ?").bind(stateHash).first())
    .toMatchObject({ provider: "gmail" });
});

it("uses the Microsoft sign-in screen with Mail.ReadWrite and Mail.Send", () => {
  const url = new URL(authorizationUrl("outlook", env, "state", "challenge"));
  expect(url.origin).toBe("https://login.microsoftonline.com");
  expect(url.searchParams.get("scope")).toContain("Mail.ReadWrite");
  expect(url.searchParams.get("scope")).toContain("Mail.Send");
  expect(url.searchParams.get("scope")).toContain("offline_access");
});

it("finishes a Gmail connection, stores sealed credentials, and rejects replay", async () => {
  const now = Math.floor(Date.now() / 1000);
  await saveOAuthState(env.DB, {
    stateHash: await sha256Url("one-time-state"), provider: "gmail", verifier: `verifier|${await sha256Url("session-a")}`,
    expiresAt: now + 60,
  });
  const url = new URL("https://os.test/api/mail/accounts/callback?state=one-time-state&code=provider-code");
  const fakeFetch = async (endpoint) => endpoint.includes("oauth2.googleapis.com")
    ? Response.json({ access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600 })
    : Response.json({ emailAddress: "Sam@Gmail.com" });
  const request = new Request(url, { headers: { cookie: "sos_session=session-a" } });
  const response = await handleMailConnectionCallback(request, env, url, fakeFetch);
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("https://os.test/?mail_connect=success#/mail");
  const account = await env.DB.prepare("SELECT * FROM mail_connected_accounts").first();
  expect(account.email).toBe("sam@gmail.com");
  expect(account.refresh_token).not.toContain("refresh-secret");
  expect(await connectedAccessToken(env, account, fakeFetch)).toBe("access-secret");
  await expect(handleMailConnectionCallback(request, env, url, fakeFetch))
    .rejects.toMatchObject({ status: 400 });
});

it("rejects a callback in a different SamuelOS session", async () => {
  const now = Math.floor(Date.now() / 1000);
  await saveOAuthState(env.DB, {
    stateHash: await sha256Url("cross-session-state"), provider: "gmail",
    verifier: `verifier|${await sha256Url("session-a")}`, expiresAt: now + 60,
  });
  const url = new URL("https://os.test/api/mail/accounts/callback?state=cross-session-state&code=provider-code");
  await expect(handleMailConnectionCallback(new Request(url, {
    headers: { cookie: "sos_session=session-b" },
  }), env, url, async () => { throw new Error("provider must not be called"); }))
    .rejects.toMatchObject({ status: 400 });
});

it("keeps connected-account routes behind the SamuelOS session", async () => {
  for (const [path, method] of [
    ["/api/mail/accounts", "GET"],
    ["/api/mail/accounts/callback?state=x&code=x", "GET"],
    ["/api/mail/accounts/id/inbox", "GET"],
    ["/api/mail/accounts/id/action", "POST"],
    ["/api/mail/accounts/id/send", "POST"],
    ["/api/mail/accounts/id", "DELETE"],
  ]) {
    const response = await SELF.fetch(BASE + path, { method, headers: { origin: BASE } });
    expect(response.status, `${method} ${path}`).toBe(401);
  }
});

async function connectForTest({ state, provider, session, tokens, identity }) {
  const now = Math.floor(Date.now() / 1000);
  await saveOAuthState(env.DB, {
    stateHash: await sha256Url(state), provider,
    verifier: `verifier|${await sha256Url(session)}`, expiresAt: now + 60,
  });
  const url = new URL(`${BASE}/api/mail/accounts/callback?state=${encodeURIComponent(state)}&code=provider-code`);
  const fetchImpl = async (endpoint) => [
    "https://oauth2.googleapis.com/token",
    "https://login.microsoftonline.com/common/oauth2/v2.0/token",
  ].includes(endpoint) ? Response.json(tokens) : Response.json(identity);
  return handleMailConnectionCallback(new Request(url, {
    headers: { cookie: `sos_session=${session}` },
  }), env, url, fetchImpl);
}

it("keeps two Gmail accounts and a Hotmail account distinct while normalizing reconnects", async () => {
  const now = Math.floor(Date.now() / 1000);
  const oldRefresh = await sealToken(env.MAIL_OAUTH_ENC_KEY, "legacy-refresh");
  const oldAccess = await sealToken(env.MAIL_OAUTH_ENC_KEY, "legacy-access");
  await env.DB.prepare(`INSERT INTO mail_connected_accounts
    (id, provider, provider_user_id, email, refresh_token, access_token, access_expires_at,
     status, created_at, updated_at)
    VALUES ('legacy-gmail', 'gmail', 'Sam@Gmail.com', 'Sam@Gmail.com', ?, ?, ?, 'connected', 1, 1)`)
    .bind(oldRefresh, oldAccess, now + 3600).run();

  let response = await connectForTest({
    state: "gmail-one", provider: "gmail", session: "session-a",
    tokens: { access_token: "g1-access", refresh_token: "g1-refresh", expires_in: 3600 },
    identity: { emailAddress: "sam@gmail.com" },
  });
  expect(response.status).toBe(303);
  const legacy = await getConnectedAccount(env.DB, "legacy-gmail");
  expect(legacy).toMatchObject({
    provider: "gmail", provider_user_id: "sam@gmail.com", email: "sam@gmail.com", status: "connected",
  });
  expect(await openToken(env.MAIL_OAUTH_ENC_KEY, legacy.refresh_token)).toBe("g1-refresh");

  response = await connectForTest({
    state: "gmail-two", provider: "gmail", session: "session-a",
    tokens: { access_token: "g2-access", refresh_token: "g2-refresh", expires_in: 3600 },
    identity: { emailAddress: "work@gmail.com" },
  });
  expect(response.status).toBe(303);

  response = await connectForTest({
    state: "hotmail", provider: "outlook", session: "session-a",
    tokens: { access_token: "ms-access", refresh_token: "ms-refresh", expires_in: 3600 },
    identity: { id: "microsoft-user-1", mail: null, userPrincipalName: "Sam.Hotmail@Outlook.com" },
  });
  expect(response.status).toBe(303);

  // Reconnecting the second Gmail account with different casing reuses its row
  // and keeps the offline refresh grant when the provider omits a new one.
  response = await connectForTest({
    state: "gmail-two-again", provider: "gmail", session: "session-a",
    tokens: { access_token: "g2-access-new", expires_in: 3600 },
    identity: { emailAddress: "WORK@GMAIL.COM" },
  });
  expect(response.status).toBe(303);

  const { results } = await env.DB.prepare(
    "SELECT id, provider, provider_user_id, email, refresh_token, status FROM mail_connected_accounts ORDER BY provider, email"
  ).all();
  expect(results).toHaveLength(3);
  const work = results.find((account) => account.email === "work@gmail.com");
  expect(work).toMatchObject({ provider: "gmail", provider_user_id: "work@gmail.com" });
  expect(await openToken(env.MAIL_OAUTH_ENC_KEY, work.refresh_token)).toBe("g2-refresh");
  expect(results.find((account) => account.provider === "outlook")).toMatchObject({
    provider_user_id: "microsoft-user-1", email: "sam.hotmail@outlook.com", status: "connected",
  });
});

it("turns provider sign-in failures into proper HTTP errors instead of 500", async () => {
  const now = Math.floor(Date.now() / 1000);
  async function callbackWith(state, fetchImpl, extra = "") {
    await saveOAuthState(env.DB, {
      stateHash: await sha256Url(state), provider: "gmail",
      verifier: `verifier|${await sha256Url("session-a")}`, expiresAt: now + 60,
    });
    const url = new URL(`${BASE}/api/mail/accounts/callback?state=${state}&code=provider-code${extra}`);
    return handleMailConnectionCallback(new Request(url, {
      headers: { cookie: "sos_session=session-a" },
    }), env, url, fetchImpl);
  }

  await expect(callbackWith("network-failure", async () => {
    throw new TypeError("network down");
  })).rejects.toMatchObject({ status: 502 });

  await expect(callbackWith("rejected-code", async () => Response.json(
    { error: "invalid_grant" }, { status: 400 },
  ))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("start again") });

  await expect(callbackWith("identity-failure", async (endpoint) =>
    endpoint.includes("oauth2.googleapis.com")
      ? Response.json({ access_token: "access", refresh_token: "refresh", expires_in: 3600 })
      : new Response(null, { status: 503 }))).rejects.toMatchObject({ status: 502 });

  const denied = new URL(`${BASE}/api/mail/accounts/callback?state=denied&error=access_denied`);
  await expect(handleMailConnectionCallback(new Request(denied, {
    headers: { cookie: "sos_session=session-a" },
  }), env, denied, async () => { throw new Error("provider must not be called"); }))
    .rejects.toMatchObject({ status: 400, message: expect.stringContaining("canceled") });
});

it("keeps a rotated Microsoft refresh token when concurrent requests refresh at once", async () => {
  const oldRefresh = await sealToken(env.MAIL_OAUTH_ENC_KEY, "refresh-old");
  const oldAccess = await sealToken(env.MAIL_OAUTH_ENC_KEY, "access-expired");
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`INSERT INTO mail_connected_accounts
    (id, provider, provider_user_id, email, refresh_token, access_token, access_expires_at,
     status, created_at, updated_at)
    VALUES ('o1', 'outlook', 'ms-1', 'sam@hotmail.com', ?, ?, 1, 'connected', 1, 1)`)
    .bind(oldRefresh, oldAccess).run();
  const stale = await getConnectedAccount(env.DB, "o1");

  const newerRefresh = await sealToken(env.MAIL_OAUTH_ENC_KEY, "refresh-newer");
  const newerAccess = await sealToken(env.MAIL_OAUTH_ENC_KEY, "access-newer");
  const fetchImpl = async () => {
    // Another request finishes first while this request is still at Microsoft.
    await env.DB.prepare(`UPDATE mail_connected_accounts
      SET refresh_token = ?, access_token = ?, access_expires_at = ? WHERE id = 'o1'`)
      .bind(newerRefresh, newerAccess, now + 3600).run();
    return Response.json({ access_token: "access-race", refresh_token: "refresh-race", expires_in: 3600 });
  };
  expect(await connectedAccessToken(env, stale, fetchImpl)).toBe("access-newer");
  const row = await getConnectedAccount(env.DB, "o1");
  expect(row.status).toBe("connected");
  expect(await openToken(env.MAIL_OAUTH_ENC_KEY, row.refresh_token)).toBe("refresh-newer");
  expect(await openToken(env.MAIL_OAUTH_ENC_KEY, row.access_token)).toBe("access-newer");
});

it("does not force sign-in when another request already refreshed after a stale invalid_grant", async () => {
  const oldRefresh = await sealToken(env.MAIL_OAUTH_ENC_KEY, "refresh-old");
  const oldAccess = await sealToken(env.MAIL_OAUTH_ENC_KEY, "access-expired");
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(`INSERT INTO mail_connected_accounts
    (id, provider, provider_user_id, email, refresh_token, access_token, access_expires_at,
     status, created_at, updated_at)
    VALUES ('o2', 'outlook', 'ms-2', 'sam@hotmail.com', ?, ?, 1, 'connected', 1, 1)`)
    .bind(oldRefresh, oldAccess).run();
  const stale = await getConnectedAccount(env.DB, "o2");
  const newerRefresh = await sealToken(env.MAIL_OAUTH_ENC_KEY, "refresh-winner");
  const newerAccess = await sealToken(env.MAIL_OAUTH_ENC_KEY, "access-winner");
  const fetchImpl = async () => {
    await env.DB.prepare(`UPDATE mail_connected_accounts
      SET refresh_token = ?, access_token = ?, access_expires_at = ? WHERE id = 'o2'`)
      .bind(newerRefresh, newerAccess, now + 3600).run();
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  };
  expect(await connectedAccessToken(env, stale, fetchImpl)).toBe("access-winner");
  expect((await getConnectedAccount(env.DB, "o2")).status).toBe("connected");
});

it("marks a connected account for sign-in again when the provider rejects its token", async () => {
  const now = Math.floor(Date.now() / 1000);
  const refresh = await sealToken(env.MAIL_OAUTH_ENC_KEY, "refresh");
  const access = await sealToken(env.MAIL_OAUTH_ENC_KEY, "access");
  await env.DB.prepare(`INSERT INTO mail_connected_accounts
    (id, provider, provider_user_id, email, refresh_token, access_token, access_expires_at,
     status, created_at, updated_at)
    VALUES ('g-revoked', 'gmail', 'revoked@gmail.com', 'revoked@gmail.com', ?, ?, ?, 'connected', 1, 1)`)
    .bind(refresh, access, now + 3600).run();
  await expect(withConnectedAccount(env, "g-revoked", (account, token) =>
    listProviderInbox(account, token, { fetchImpl: async () => new Response(null, { status: 401 }) })))
    .rejects.toMatchObject({ status: 409, message: "sign in to this mail account again" });
  expect((await getConnectedAccount(env.DB, "g-revoked")).status).toBe("reauthorize");
});
