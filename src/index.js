import { json, HttpError, checkOrigin } from "./lib/http.js";
import { requireSession } from "./lib/session.js";
import { handleSetup } from "./api/setup.js";
import {
  handleKdf,
  handleLogin,
  handleLogout,
  handleSessions,
  handleRevokeAll,
  handlePassword,
} from "./api/auth.js";
import { handleSyncPull, handleSyncPush } from "./api/sync.js";

const NOINDEX = "noindex, nofollow, noarchive";

// The exact set of /api/* prefixes reachable without a session cookie.
// Exported so tests/server/gates.test.js asserts against this list
// directly -- a copy in the test file could drift from the router silently.
export const OPEN_PREFIXES = ["/api/health", "/api/kdf", "/api/setup", "/api/login", "/api/logout"];

function withHeaders(response) {
  const r = new Response(response.body, response);
  r.headers.set("X-Robots-Tag", NOINDEX);
  r.headers.set("X-Content-Type-Options", "nosniff");
  r.headers.set("Referrer-Policy", "no-referrer");
  return r;
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;

  if (path === "/api/health") return json({ ok: true });

  // Machine endpoints: own auth, no origin check, no session. This branch
  // MUST come before both gates below -- a Worker-to-Worker fetch (the
  // Task 18 cron pinger hitting /api/tick) sends no Origin header, so a
  // global origin gate would silently 403 it and the 9 AM push would stop
  // working with nothing visibly broken. Task 18 wires up real HMAC
  // verification here; for now this is a stub, proven reachable (404, not
  // 403/401) by tests/server/gates.test.js.
  if (path.startsWith("/api/tick")) {
    throw new HttpError(404, "not found");
  }

  if (method !== "GET" && method !== "HEAD" && !checkOrigin(request)) {
    throw new HttpError(403, "origin check failed");
  }

  if (!OPEN_PREFIXES.some((p) => path.startsWith(p))) {
    await requireSession(request, env);
  }

  if (path === "/api/kdf" && method === "GET") return handleKdf(request, env);
  if (path === "/api/setup" && method === "POST") return handleSetup(request, env);
  if (path === "/api/login" && method === "POST") return handleLogin(request, env);
  if (path === "/api/logout" && method === "POST") return handleLogout(request, env);
  if (path === "/api/sessions" && method === "GET") return handleSessions(request, env);
  if (path === "/api/sessions/revoke-all" && method === "POST") return handleRevokeAll(request, env);
  if (path === "/api/password" && method === "POST") return handlePassword(request, env);
  if (path === "/api/sync" && method === "GET") return handleSyncPull(request, env);
  if (path === "/api/sync" && method === "POST") return handleSyncPush(request, env);

  if (path.startsWith("/api/")) throw new HttpError(404, "not found");

  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    try {
      return withHeaders(await route(request, env, ctx));
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const message = err instanceof HttpError ? err.message : "internal error";
      if (status === 500) console.error("unhandled", err);
      return withHeaders(json({ error: message }, status));
    }
  },
};
