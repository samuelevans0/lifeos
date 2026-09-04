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
import { handleDebriefSettingsGet, handleDebriefSettingsPost } from "./api/settings.js";
import { handlePushSubscribe, handleVapidPublicKey } from "./api/push.js";
import { handleTick } from "./api/tick.js";
import { handleIngest } from "./tempmail/ingest.js";
import { handleMailIngest } from "./mail/ingest.js";
import { handleResendWebhook } from "./api/mail-webhooks.js";
import {
  handleCalendarFeedGet,
  handleCalendarFeedPost,
  handleCalendarFeedDelete,
  handleCalendarFeedRefresh,
} from "./api/calendar.js";
import {
  handleListAddresses, handleCreateAddress, handleRelabelAddress, handleDeleteAddress,
  handleInbox, handleGetMessage, handleDeleteMessage, handleMarkUnread,
  handleGetTempmailSettings, handleSetTempmailSettings,
} from "./api/tempmail.js";

const NOINDEX = "noindex, nofollow, noarchive";

// The exact set of /api/* paths reachable without a session cookie. Matched
// EXACTLY (never a prefix) -- a future route that merely shares a prefix
// with one of these, e.g. /api/logindevices, must not silently inherit the
// open status of /api/login. Exported so tests/server/gates.test.js asserts
// against this list directly -- a copy in the test file could drift from
// the router silently. /api/health is listed here for documentation only:
// it returns before either gate runs (see the early return below), so its
// membership here is never actually consulted.
export const OPEN_PATHS = ["/api/health", "/api/kdf", "/api/setup", "/api/login", "/api/logout"];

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

  // Machine endpoint: own auth (HMAC, src/lib/hmac.js), no origin check, no
  // session. This branch MUST come before both gates below -- a
  // Worker-to-Worker fetch (the Task 18 cron pinger hitting /api/tick)
  // sends no Origin header and carries no cookie, so a global origin gate
  // would silently 403 it and the 9 AM push would stop working with
  // nothing visibly broken. tests/server/gates.test.js's "machine
  // endpoints" suite pins this reachability. Matched EXACTLY, not as a
  // prefix -- the design (docs/superpowers/specs/.../design.md) defines
  // /api/tick as a single endpoint, not a family of sub-paths, so a
  // prefix match would just risk a future /api/tickets silently bypassing
  // both gates too.
  if (path === "/api/tick") {
    return handleTick(request, env, ctx);
  }

  // Machine endpoint: own auth (HMAC, src/lib/tempmail-hmac.js), no origin
  // check, no session -- the relay Worker sends no Origin header and
  // carries no cookie. Matched EXACTLY, not as a prefix, for the same
  // reason /api/tick is (tests/server/gates.test.js pins both).
  if (path === "/ingest") {
    return handleIngest(request, env);
  }

  // Machine endpoint: own auth (HMAC, src/lib/mail-hmac.js), no origin
  // check, no session. A SECOND, DISTINCT path from Tempmail's /ingest --
  // deliberately not shared, so a compromised relay credential for one
  // cannot forge mail into the other's tables. Matched EXACTLY, same
  // reasoning as /api/tick and /ingest above.
  if (path === "/ingest/mail") {
    return handleMailIngest(request, env, ctx);
  }

  // Machine endpoint: own auth (Svix signature, src/lib/resend.js), no
  // origin check, no session -- Resend's webhook POST carries neither.
  if (path === "/api/mail/webhooks/resend") {
    return handleResendWebhook(request, env);
  }

  if (method !== "GET" && method !== "HEAD" && !checkOrigin(request)) {
    throw new HttpError(403, "origin check failed");
  }

  // Session gate applies to the /api/* namespace only -- NOT to the static
  // shell (index.html/app.js/app.css/manifest/icons/sw.js), which falls
  // through to env.ASSETS.fetch below. This was a real, undiscovered bug
  // until Task 20's deploy-readiness suite caught it: applying this gate to
  // every path (as it did before) means GET / itself 401s for anyone
  // without a session cookie -- including a first-time visitor, since there
  // is no way to acquire a cookie without the browser first loading app.js
  // to run client/core/auth.js's setup/login flow. client/main.js's boot()
  // depends on the static shell being reachable unauthenticated: it loads
  // first, and only THEN calls checkSession() (GET /api/sessions, which
  // stays session-gated) to decide whether to render "login" or "shell".
  // The password/session boundary is meant to protect DATA (every other
  // /api/* route), not the app's own JS bundle -- a client-side bundle was
  // never secret to begin with. No prior test caught this because every
  // existing test and scripts/shot.mjs authenticates via direct API calls
  // before ever requesting "/".
  if (path.startsWith("/api/") && !OPEN_PATHS.includes(path)) {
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
  if (path === "/api/debrief-settings" && method === "GET") return handleDebriefSettingsGet(request, env);
  if (path === "/api/debrief-settings" && method === "POST") return handleDebriefSettingsPost(request, env);
  if (path === "/api/push/subscribe" && method === "POST") return handlePushSubscribe(request, env);
  if (path === "/api/push/vapid-key" && method === "GET") return handleVapidPublicKey(request, env);
  // Phase 3. All four are session-gated by the block above -- deliberately
  // absent from OPEN_PATHS, and tests/server/calendar-api.test.js enumerates
  // each method to pin that.
  if (path === "/api/calendar-feed" && method === "GET") return handleCalendarFeedGet(request, env);
  if (path === "/api/calendar-feed" && method === "POST") return handleCalendarFeedPost(request, env);
  if (path === "/api/calendar-feed" && method === "DELETE") return handleCalendarFeedDelete(request, env);
  if (path === "/api/calendar-feed/refresh" && method === "POST") return handleCalendarFeedRefresh(request, env);
  // Phase 5a. All ten session-gated by the block above -- deliberately
  // absent from OPEN_PATHS, and tests/server/tempmail-api.test.js enumerates
  // each route to pin that.
  if (path === "/api/tempmail/addresses" && method === "GET") return handleListAddresses(request, env);
  if (path === "/api/tempmail/addresses" && method === "POST") return handleCreateAddress(request, env);
  if (/^\/api\/tempmail\/addresses\/[\w-]+$/.test(path) && method === "PATCH") return handleRelabelAddress(request, env, url);
  if (/^\/api\/tempmail\/addresses\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteAddress(request, env, url);
  if (path === "/api/tempmail/inbox" && method === "GET") return handleInbox(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+$/.test(path) && method === "GET") return handleGetMessage(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteMessage(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+\/unread$/.test(path) && method === "POST") return handleMarkUnread(request, env, url);
  if (path === "/api/tempmail/settings" && method === "GET") return handleGetTempmailSettings(request, env);
  if (path === "/api/tempmail/settings" && method === "POST") return handleSetTempmailSettings(request, env);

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
