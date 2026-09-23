import { beforeEach, expect, it } from "vitest";
import { SELF, env } from "cloudflare:test";
import { getAuthCookie } from "./test-helpers.js";
import {
  authorizationUrl, callbackUrl, openToken, sealToken, sha256Url,
} from "../../src/lib/mail-oauth.js";
import { consumeOAuthState, saveOAuthState } from "../../src/db/mail-accounts.js";
import { handleMailConnectionCallback, connectedAccessToken } from "../../src/api/mail-accounts.js";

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
