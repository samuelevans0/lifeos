// Starts after `npm run dev -- --port 8788` has made the Worker available.
// Proves the deployed OAuth shape rather than merely importing the source:
// dynamic registration -> PKCE consent -> token -> authenticated tools/list.
import assert from "node:assert/strict";

const base = process.env.MCP_BASE_URL || "http://127.0.0.1:8788";
const accessCode = process.env.MCP_ACCESS_CODE || "local-verify-access-code";

function base64Url(bytes) {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

function cookieFrom(response) {
  const value = response.headers.get("set-cookie");
  assert(value, "authorization form did not set a CSRF cookie");
  return value.split(";", 1)[0];
}

async function assertStatus(response, expected, label) {
  if (response.status === expected) return;
  throw new Error(`${label}: expected ${expected}, got ${response.status}: ${await response.text()}`);
}

async function main() {
  const health = await fetch(`${base}/health`);
  await assertStatus(health, 200, "Worker health endpoint is unavailable");

  const redirectUri = "http://127.0.0.1:8790/callback";
  const registration = await fetch(`${base}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "SamuelOS local verification",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  await assertStatus(registration, 201, "client registration failed");
  const client = await registration.json();

  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)));
  const authorize = new URL(`${base}/authorize`);
  authorize.searchParams.set("client_id", client.client_id);
  authorize.searchParams.set("redirect_uri", redirectUri);
  authorize.searchParams.set("response_type", "code");
  authorize.searchParams.set("scope", "mail.read mail.write os.read os.write tempmail.read tempmail.write");
  authorize.searchParams.set("state", "verification-state");
  authorize.searchParams.set("code_challenge", base64Url(await sha256(verifier)));
  authorize.searchParams.set("code_challenge_method", "S256");

  const consent = await fetch(authorize, { redirect: "manual" });
  await assertStatus(consent, 200, "authorization form failed");
  const csrfCookie = cookieFrom(consent);
  const form = new URLSearchParams({ csrf: csrfCookie.split("=", 2)[1], accessCode });
  const approved = await fetch(authorize, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: csrfCookie },
    body: form,
  });
  await assertStatus(approved, 302, "authorization approval failed");
  const callback = new URL(approved.headers.get("location"));
  assert.equal(callback.origin + callback.pathname, redirectUri, "OAuth approval did not return to the registered callback");
  assert.equal(callback.searchParams.get("state"), "verification-state", "OAuth state was not preserved");
  const code = callback.searchParams.get("code");
  assert(code, "OAuth approval did not issue an authorization code");

  const token = await fetch(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      code,
      code_verifier: verifier,
    }),
  });
  await assertStatus(token, 200, "token exchange failed");
  const credentials = await token.json();
  assert.equal(typeof credentials.access_token, "string", "token response did not contain an access token");

  const tools = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${credentials.access_token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  await assertStatus(tools, 200, "authenticated tools/list failed");
  const body = await tools.text();
  assert.match(body, /mail_list_threads/, "mail_list_threads was not advertised");
  assert.match(body, /mail_search/, "mail_search was not advertised");
  assert.match(body, /mail_read_thread/, "mail_read_thread was not advertised");
  assert.match(body, /mail_list_folders/, "mail_list_folders was not advertised");
  assert.match(body, /mail_save_draft/, "mail_save_draft was not advertised");
  assert.match(body, /mail_prepare_send/, "mail_prepare_send was not advertised");
  assert.match(body, /mail_confirm_send/, "mail_confirm_send was not advertised");
  for (const name of ["tasks_save", "calendar_agenda", "habits_save", "training_save_set", "wishlist_save", "tempmail_read_message"]) {
    assert.match(body, new RegExp(`"name":"${name}"`), `${name} was not advertised`);
  }
  assert.doesNotMatch(body, /"name":"(?:notes_|tasks_complete|reminders_complete|habits_toggle|wishlist_toggle)/,
    "a private Notes or check-off tool was advertised");
  assert.doesNotMatch(body, /attachment.*download|raw-message/, "attachment content access was advertised");
  console.log("OAuth authorization and SamuelOS MCP tools verified.");
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exit(1);
});
