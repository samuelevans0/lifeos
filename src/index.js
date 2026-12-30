import { handleFarmMail } from "./api/farm-mail.js";
import { life } from "./api/life.js";
import { handleHostHabitShare, handleGuestHabitShare } from "./api/habit-sharing.js";
import { BUILD_ID } from "./build-id.js";
import { mailFrameShell } from "./lib/email-frame.js";
import { json, HttpError, checkOrigin } from "./lib/http.js";
import { requireSession } from "./lib/session.js";
import { handleSetup } from "./api/setup.js";
import {
  handleKdf,
  handleLogin,
  handleLogout,
  handleSessions,
  handleRevokeAll, handleRevokeSession,
  handlePassword,
} from "./api/auth.js";
import { handleSyncPull, handleSyncPush } from "./api/sync.js";
import { handleDebriefSettingsGet, handleDebriefSettingsPost } from "./api/settings.js";
import { handlePushSubscribe, handleVapidPublicKey } from "./api/push.js";
import { handleTick } from "./api/tick.js";
import { handleHealth } from "./api/health.js";
import { handleWallet, handleWalletStatus, handleWalletConnect, handleWalletDisconnect } from "./api/wallet.js";
import { handlePrices, handleCoins } from "./api/prices.js";
import { handleIngest } from "./tempmail/ingest.js";
import { handleMailIngest } from "./mail/ingest.js";
import { handleResendWebhook } from "./api/mail-webhooks.js";
import {
  handleListAddresses, handleCreateAddress, handleRelabelAddress, handleDeleteAddress,
  handleInbox, handleGetMessage, handleMessageBody as handleTempmailMessageBody, handleDeleteMessage, handleMarkUnread,
  handleGetTempmailSettings, handleSetTempmailSettings,
} from "./api/tempmail.js";
import {
  handleListFolders, handleListMailAddresses, handleCreateFolder, handleRenameFolder, handleDeleteFolder,
  handleListThreads, handleGetThread, handlePatchThread, handleDeleteThread,
  handleMessageBody, handleDownloadAttachment, handleSearchMail,
  handleGetMailSettings, handleSetMailSettings,
} from "./api/mail.js";
import { handleMailVapidKey, handleMailPushSubscribe, handleMailPushUnsubscribe } from "./api/mail-push.js";
import { handleUploadAttachment, handleConfirmedSend, handleCompose, handleRetryMessage } from "./api/mail-compose.js";
import {
  handleListConnectedAccounts, handleStartMailConnection, handleMailConnectionCallback,
  handleDisconnectMailAccount, handleConnectedInbox, handleConnectedThread,
  handleConnectedMessageBody, handleConnectedAttachment, handleConnectedFolders, handleConnectedThreadAction, handleConnectedSend,
} from "./api/mail-accounts.js";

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

// The two files that ARE the app. Named explicitly rather than matched by a
// selector: the icons and the manifest gain nothing from a version and
// re-downloading them on every deploy is pure waste.
const VERSIONED = new Set(["/app.css", "/app.js"]);

// Appends the build id: /app.css -> /app.css?v=20260903190549. The query is
// ignored when Pages resolves the asset, so this needs no routing of its own.
class VersionedAsset {
  constructor(attribute) { this.attribute = attribute; }
  element(el) {
    const value = el.getAttribute(this.attribute);
    if (!VERSIONED.has(value)) return;
    el.setAttribute(this.attribute, value + "?v=" + BUILD_ID);
  }
}

function withHeaders(response) {
  const r = new Response(response.body, response);
  r.headers.set("X-Robots-Tag", NOINDEX);
  r.headers.set("X-Content-Type-Options", "nosniff");
  r.headers.set("Referrer-Policy", "no-referrer");
  r.headers.set("Strict-Transport-Security", "max-age=31536000");
  // frame-ancestors is ignored in a <meta> CSP, so framing is refused here.
  // The mail and tempmail bodies carry their own CSP and are framed by the
  // app itself, so they allow same-origin framing only.
  if (r.headers.has("Content-Security-Policy")) {
    r.headers.set("X-Frame-Options", "SAMEORIGIN");
  } else {
    r.headers.set("X-Frame-Options", "DENY");
    r.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  }
  return r;
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = request.method;

  // Public so the uptime monitor can alert when the minute tick stops or its
  // deliveries fail (src/api/health.js).
  if (path === "/api/health") return handleHealth(env);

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

  // Exact one-use request authorized in D1 by the Mail connector.
  if (path === "/api/mail/confirmed-send" && method === "POST") return handleConfirmedSend(request, env);

  // Machine endpoint: own auth (Svix signature, src/lib/resend.js), no
  // origin check, no session -- Resend's webhook POST carries neither.
  if (path === "/api/mail/webhooks/resend") {
    return handleResendWebhook(request, env);
  }

  // Machine endpoint: own auth (a key in the body, src/api/wallet.js), no
  // origin check, no session -- an iPhone Shortcut sends neither. Matched
  // EXACTLY: /api/wallet/key below stays behind both gates.
  if (path === "/api/wallet") {
    return handleWallet(request, env);
  }

  if (path === "/habit-share/guest") return handleGuestHabitShare(request, env);

  if (method !== "GET" && method !== "HEAD" && !checkOrigin(request)) {
    throw new HttpError(403, "origin check failed");
  }

  if (path.startsWith("/api/life/") || (path.startsWith("/api/") && request.headers.has("x-life-account"))) return life(request, env, path);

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

  if (path === "/api/habit-share") return handleHostHabitShare(request, env);

  if (path === "/api/kdf" && method === "GET") return handleKdf(request, env);
  if (path === "/api/setup" && method === "POST") return handleSetup(request, env);
  if (path === "/api/login" && method === "POST") return handleLogin(request, env);
  if (path === "/api/logout" && method === "POST") return handleLogout(request, env);
  if (path === "/api/sessions" && method === "GET") return handleSessions(request, env);
  if (path === "/api/sessions/revoke-all" && method === "POST") return handleRevokeAll(request, env);
  if (path === "/api/sessions/revoke" && method === "POST") return handleRevokeSession(request, env);
  if (path === "/api/password" && method === "POST") return handlePassword(request, env);
  if (path === "/api/sync" && method === "GET") return handleSyncPull(request, env);
  if (path === "/api/sync" && method === "POST") return handleSyncPush(request, env);
  if (path === "/api/debrief-settings" && method === "GET") return handleDebriefSettingsGet(request, env);
  if (path === "/api/debrief-settings" && method === "POST") return handleDebriefSettingsPost(request, env);
  if (path === "/api/push/subscribe" && method === "POST") return handlePushSubscribe(request, env);
  if (path === "/api/push/vapid-key" && method === "GET") return handleVapidPublicKey(request, env);
  if (path === "/api/wallet/key" && method === "GET") return handleWalletStatus(request, env);
  if (path === "/api/wallet/key" && method === "POST") return handleWalletConnect(request, env);
  if (path === "/api/wallet/key" && method === "DELETE") return handleWalletDisconnect(request, env);
  if (path === "/api/prices" && method === "GET") return handlePrices(request, env, url);
  if (path === "/api/coins" && method === "GET") return handleCoins(request, env, url);
  // Phase 5a. All ten session-gated by the block above -- deliberately
  // absent from OPEN_PATHS, and tests/server/tempmail-api.test.js enumerates
  // each route to pin that.
  if (path === "/api/tempmail/addresses" && method === "GET") return handleListAddresses(request, env);
  if (path === "/api/tempmail/addresses" && method === "POST") return handleCreateAddress(request, env);
  if (/^\/api\/tempmail\/addresses\/[\w-]+$/.test(path) && method === "PATCH") return handleRelabelAddress(request, env, url);
  if (/^\/api\/tempmail\/addresses\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteAddress(request, env, url);
  if (path === "/api/tempmail/inbox" && method === "GET") return handleInbox(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+$/.test(path) && method === "GET") return handleGetMessage(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+\/body$/.test(path) && method === "GET") return handleTempmailMessageBody(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteMessage(request, env, url);
  if (/^\/api\/tempmail\/messages\/[\w-]+\/unread$/.test(path) && method === "POST") return handleMarkUnread(request, env, url);
  if (path === "/api/tempmail/settings" && method === "GET") return handleGetTempmailSettings(request, env);
  if (path === "/api/tempmail/settings" && method === "POST") return handleSetTempmailSettings(request, env);

  // Phase 5b. All session-gated by the block above -- deliberately absent
  // from OPEN_PATHS, and tests/server/mail-api.test.js enumerates each route
  // to pin that. Compose/send routes (Task 11) join this block later.
  if (path === "/api/mail/farm") return handleFarmMail(request, env, url);
  if (path === "/api/mail/frame" && method === "GET") return mailFrameShell();
  if (path === "/api/mail/folders" && method === "GET") return handleListFolders(request, env);
  if (path === "/api/mail/addresses" && method === "GET") return handleListMailAddresses(request, env);
  if (path === "/api/mail/accounts" && method === "GET") return handleListConnectedAccounts(request, env);
  if (path === "/api/mail/accounts/callback" && method === "GET") return handleMailConnectionCallback(request, env, url);
  if (path === "/api/mail/accounts/connect/gmail" && method === "POST") return handleStartMailConnection(request, env, "gmail");
  if (path === "/api/mail/accounts/connect/outlook" && method === "POST") return handleStartMailConnection(request, env, "outlook");
  const connectedAccountRoute = /^\/api\/mail\/accounts\/([\w-]+)\/(inbox|folders|thread|body|attachment|action|send)$/.exec(path);
  if (connectedAccountRoute) {
    const [, accountId, operation] = connectedAccountRoute;
    if (operation === "folders" && method === "GET") return handleConnectedFolders(request, env, accountId);
    if (operation === "inbox" && method === "GET") return handleConnectedInbox(request, env, url, accountId);
    if (operation === "thread" && method === "GET") return handleConnectedThread(request, env, url, accountId, ctx);
    if (operation === "body" && method === "GET") return handleConnectedMessageBody(request, env, url, accountId);
    if (operation === "attachment" && method === "GET") return handleConnectedAttachment(request, env, url, accountId);
    if (operation === "action" && method === "POST") return handleConnectedThreadAction(request, env, accountId);
    if (operation === "send" && method === "POST") return handleConnectedSend(request, env, accountId);
  }
  if (/^\/api\/mail\/accounts\/[\w-]+$/.test(path) && method === "DELETE") {
    return handleDisconnectMailAccount(request, env, path.split("/").pop());
  }
  if (path === "/api/mail/folders" && method === "POST") return handleCreateFolder(request, env);
  if (/^\/api\/mail\/folders\/[\w-]+$/.test(path) && method === "PATCH") return handleRenameFolder(request, env, url);
  if (/^\/api\/mail\/folders\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteFolder(request, env, url);
  if (path === "/api/mail/threads" && method === "GET") return handleListThreads(request, env, url);
  if (/^\/api\/mail\/threads\/[\w-]+$/.test(path) && method === "GET") return handleGetThread(request, env, url);
  if (/^\/api\/mail\/threads\/[\w-]+$/.test(path) && method === "PATCH") return handlePatchThread(request, env, url);
  if (/^\/api\/mail\/threads\/[\w-]+$/.test(path) && method === "DELETE") return handleDeleteThread(request, env, url);
  if (/^\/api\/mail\/messages\/[\w-]+\/body$/.test(path) && method === "GET") return handleMessageBody(request, env, url);
  if (/^\/api\/mail\/attachments\/[\w-]+\/download$/.test(path) && method === "GET") return handleDownloadAttachment(request, env, url);
  if (path === "/api/mail/search" && method === "GET") return handleSearchMail(request, env, url);
  if (path === "/api/mail/settings" && method === "GET") return handleGetMailSettings(request, env);
  if (path === "/api/mail/settings" && method === "POST") return handleSetMailSettings(request, env);
  if (path === "/api/mail/push/vapid-key" && method === "GET") return handleMailVapidKey(request, env);
  if (path === "/api/mail/push/subscribe" && method === "POST") return handleMailPushSubscribe(request, env);
  if (path === "/api/mail/push/subscribe" && method === "DELETE") return handleMailPushUnsubscribe(request, env);
  if (path === "/api/mail/attachments" && method === "POST") return handleUploadAttachment(request, env);
  if (path === "/api/mail/compose" && method === "POST") return handleCompose(request, env);
  if (/^\/api\/mail\/messages\/[\w-]+\/retry$/.test(path) && method === "POST") return handleRetryMessage(request, env, url);

  if (path.startsWith("/api/")) throw new HttpError(404, "not found");

  // Two separate things kept a deploy from reaching a browser that had
  // already opened the app earlier that day.
  //
  // 1. Pages serves assets with `max-age=14400` -- four hours in which a
  //    browser answers from its own cache without asking anyone. Setting
  //    max-age=0 here fixes that on *.pages.dev. It does NOT fix it on
  //    os.374585.xyz: the zone's Browser Cache TTL rewrites Cache-Control
  //    on the way out and puts the four hours back, and nothing this Worker
  //    sets can outrank it. Set anyway -- it is correct, and it is what
  //    makes the direct Pages hostname behave.
  // 2. So the fix that actually lands has to be one no cache setting can
  //    undo: the HTML below stamps a build id onto the asset URLs it asks
  //    for. index.html is itself max-age=0 and revalidated on every visit,
  //    so a new deploy hands the browser new URLs -- and a URL it has never
  //    seen cannot be answered from a cache, whatever the TTL says.
  // NOTE: none of this runs under `wrangler dev`. That uses [assets] in
  // wrangler.toml, which serves a matching static file before the Worker is
  // ever invoked, so locally the HTML comes back unstamped. Production is
  // Pages advanced mode (public/_worker.js), where this Worker does see every
  // request. Verify this behaviour against a deployment, not localhost.
  const asset = await env.ASSETS.fetch(request);
  const out = new Response(asset.body, asset);
  out.headers.set("Cache-Control", "public, max-age=0, must-revalidate");
  if (!(out.headers.get("content-type") || "").includes("text/html")) return out;
  // The owner account and its display name are deployment settings, not
  // compile-time constants: the client reads them from these meta tags on
  // load so one codebase can be self-hosted under any owner.
  const owner = /^[a-z][a-z0-9_-]{2,29}$/.test(env.OWNER_ACCOUNT || "") ? env.OWNER_ACCOUNT : "samuel";
  const ownerName = cleanOwnerName(env.OWNER_NAME) || "Samuel";
  return new HTMLRewriter()
    .on("link", new VersionedAsset("href"))
    .on("script", new VersionedAsset("src"))
    .on('meta[name="life-owner"]', { element(el) { el.setAttribute("content", owner); } })
    .on('meta[name="life-owner-name"]', { element(el) { el.setAttribute("content", ownerName); } })
    .transform(out);
}

function cleanOwnerName(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 40);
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
