import { json, HttpError } from "./lib/http.js";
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

  if (path === "/api/health") return json({ ok: true });

  if (path === "/api/kdf" && request.method === "GET") return handleKdf(request, env);
  if (path === "/api/setup" && request.method === "POST") return handleSetup(request, env);
  if (path === "/api/login" && request.method === "POST") return handleLogin(request, env);
  if (path === "/api/logout" && request.method === "POST") return handleLogout(request, env);
  if (path === "/api/sessions" && request.method === "GET") return handleSessions(request, env);
  if (path === "/api/sessions/revoke-all" && request.method === "POST") return handleRevokeAll(request, env);
  if (path === "/api/password" && request.method === "POST") return handlePassword(request, env);
  if (path === "/api/sync" && request.method === "GET") return handleSyncPull(request, env);
  if (path === "/api/sync" && request.method === "POST") return handleSyncPush(request, env);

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
