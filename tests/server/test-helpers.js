// A shared session-cookie helper for server route tests that need
// requireSession to pass. Claims the vault with a throwaway auth token on
// first call (idempotent per test run -- POST /api/setup 409s harmlessly
// on a second call within the same worker instance) and logs in.
export async function getAuthCookie(SELF, base) {
  await SELF.fetch(base + "/api/setup", {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ authToken: "test-auth-token-123456", kdfSalt: "test-kdf-salt", kdfIterations: 600000 }),
  }).catch(() => {});
  const res = await SELF.fetch(base + "/api/login", {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ authToken: "test-auth-token-123456" }),
  });
  const setCookie = res.headers.get("set-cookie") || "";
  return setCookie.split(";")[0];
}
