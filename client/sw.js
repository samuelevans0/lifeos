// The service worker. Task 18 already composed the notification
// SERVER-SIDE (src/api/tick.js calls composeDebrief and puts the rendered
// title/body straight into the push payload) -- this file decrypts nothing
// and computes nothing. It displays what arrives and caches the shell so
// the installed PWA still opens with no network.
//
// handlePush(event, deps) is exported and pure -- deps is
// { showNotification } -- so the one piece of logic here worth pinning with
// a test (tests/client/sw-logic.test.js) doesn't need a real
// ServiceWorkerGlobalScope to exercise. Same "extract the decision, test it
// directly" pattern as client/core/auth.js's screenFor and
// client/main.js's syncStatusLabel/startSyncing.
//
// `self` does not exist under the client test project's plain-node
// environment (no jsdom is added here, per this codebase's established
// rule -- see docs/PROGRESS.md's Task 13/15A notes), so every
// self.addEventListener call below is guarded exactly the way
// client/main.js guards its own `document`/`navigator` references. Without
// the guard, importing this module for handlePush alone would throw before
// a single test ran (confirmed: this is exactly what the RED run showed
// against the Task 12 one-line stub).
//
// esbuild's build:sw step bundles this file (with its `import`/`export`
// syntax) into a classic IIFE at public/sw.js -- the same pipeline
// client/main.js already goes through via build:app. "Module service
// workers need import" refers to registering the worker itself as
// { type: "module" } (iOS 16.4+ only); nothing here does that, and nothing
// here needs to.

const CACHE_NAME = "samuelos-shell-v1";
const SHELL_ASSETS = [
  "/",
  "/app.css",
  "/app.js",
  "/manifest.webmanifest",
  // One variable face now covers every weight in the app. An offline cold
  // start without it renders every row in the system fallback, which is the
  // look this rework existed to replace.
  "/fonts/space-grotesk.woff2",
];

// Shown when a push arrives with no usable {title, body} -- an absent or
// malformed payload must still tell the owner *something* happened rather
// than silently doing nothing.
const FALLBACK_TITLE = "SamuelOS";
const FALLBACK_BODY = "You have an update.";
const DAILY_DEBRIEF_TAG = "daily-debrief";

export async function handlePush(event, deps) {
  const { showNotification, setBadge, closeNotifications } = deps;
  let title = FALLBACK_TITLE;
  let body = FALLBACK_BODY;
  // undefined, not 0. A payload that carries no count must leave the badge
  // alone -- writing 0 would clear a genuine count every time any other kind
  // of push arrived.
  let badge;
  let kind = null;

  try {
    if (event && event.data) {
      const parsed = JSON.parse(await event.data.text());
      if (parsed && typeof parsed.title === "string" && typeof parsed.body === "string") {
        title = parsed.title;
        body = parsed.body;
      }
      if (parsed && typeof parsed.kind === "string") kind = parsed.kind;
      if (parsed && Number.isInteger(parsed.badge) && parsed.badge >= 0) {
        badge = parsed.badge;
      }
    }
  } catch {
    // No event.data at all, or event.data.text() isn't valid JSON -- either
    // way, fall through with the FALLBACK_* strings already set above.
    // Never rethrow: an unhandled rejection here is what kills the
    // notification outright (rule 4 of this task).
  }

  // A close command is still a real push, so it wakes the installed app even
  // while it is not open. It intentionally produces no new notification:
  // its only job is removing the tagged daily debrief after its reminders are
  // cleared or its day ends.
  if (kind === "clear-daily-debrief") {
    if (typeof closeNotifications === "function") {
      try {
        await closeNotifications(DAILY_DEBRIEF_TAG);
      } catch {
        // Browsers may not expose an existing notification after a restart.
      }
    }
    if (typeof setBadge === "function") {
      try {
        await setBadge(badge ?? 0);
      } catch {
        // Updating an icon badge is secondary to closing the notification.
      }
    }
    return;
  }

  try {
    const options = kind === "daily-debrief"
      ? { body, tag: DAILY_DEBRIEF_TAG, requireInteraction: true }
      // Mail should remain in Notification Center and update the app badge,
      // without requesting sound or vibration from the operating system.
      : kind === "mail" ? { body, silent: true } : { body };
    await showNotification(title, options);
  } catch {
    // A showNotification rejection (permission revoked mid-flight, a
    // browser quirk) must not propagate out of handlePush either, for the
    // same reason.
  }

  // AFTER the notification, and in its own try. The badge is the smaller of
  // the two jobs -- if setAppBadge is missing or refuses (it is iOS 16.4+ and
  // home-screen-installed only), that must not cost him the notification he
  // was actually waiting for.
  if (badge !== undefined && typeof setBadge === "function") {
    try {
      await setBadge(badge);
    } catch {
      // Unsupported, or permission-shaped. Nothing to recover.
    }
  }
}

if (typeof self !== "undefined") {
  self.addEventListener("install", (event) => {
    event.waitUntil(
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.addAll(SHELL_ASSETS))
        // A first install with no network yet (or one asset briefly
        // unreachable) must not fail the whole install -- caches.addAll is
        // all-or-nothing, so one bad request would otherwise leave the
        // worker permanently uninstalled. The fetch handler below still
        // populates the cache opportunistically on every later same-origin
        // GET that actually succeeds.
        .catch(() => {})
    );
    self.skipWaiting();
  });

  self.addEventListener("activate", (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
        .then(() => self.clients.claim())
    );
  });

  // Rule 1: never cache-first the HTML shell -- that strands the installed
  // PWA on its install-time build with no update path. Rule 2: ignore every
  // cross-origin request before anything else -- a service worker fetch()
  // to another origin is blocked by CSP connect-src regardless, and
  // proxying one silently broke CubingClubs from the second visit onward
  // (the first visit has no controlling worker yet, so it looks fine in
  // testing). Network-first, cache only as the offline fallback, applies to
  // the shell exactly like every other same-origin GET -- there is no
  // separate cache-first path for index.html to regress into. /api/* is
  // never intercepted at all: those responses are session-scoped and must
  // never be served stale from Cache Storage, and POST/etc. never reach
  // this far since only GET is handled.
  self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    if (event.request.method !== "GET") return;
    if (url.pathname.startsWith("/api/")) return;

    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(async (cache) => {
              // Every deploy gives /app.css and /app.js a new ?v=, so without
              // this the cache would keep one entry per build for the life of
              // the installation and never let go of any of them. A path only
              // ever needs its newest version: drop the others as it lands.
              if (url.search) {
                for (const key of await cache.keys()) {
                  const keyUrl = new URL(key.url);
                  if (keyUrl.pathname === url.pathname && keyUrl.search !== url.search) {
                    await cache.delete(key);
                  }
                }
              }
              await cache.put(event.request, copy);
            });
          }
          return response;
        })
        // ignoreSearch on the second try: the shell is precached under
        // "/app.css" and "/app.js", but the page now asks for those with a
        // ?v=<build id> on the end (src/index.js stamps it so a deploy cannot
        // be served from a stale browser cache). Without this, an offline
        // cold start looks up the versioned URL, misses, and the installed
        // app opens with no stylesheet and no script.
        .catch(() =>
          caches
            .match(event.request)
            .then((cached) => cached || caches.match(event.request, { ignoreSearch: true }))
            .then((cached) => cached || Response.error())
        )
    );
  });

  self.addEventListener("push", (event) => {
    event.waitUntil(
      handlePush(event, {
        // icon/badge are fixed paths, not derived from the payload -- still
        // no computation happening here, just static presentation the pure
        // handlePush() above doesn't need to know about.
        showNotification: (title, options) =>
          self.registration.showNotification(title, {
            ...options,
            icon: "/icons/icon-192.png",
            // The MONOCHROME glyph beside the notification text, unrelated to
            // the red count on the app icon -- two different things that the
            // web platform unhelpfully both calls "badge". The count is
            // setBadge below.
            badge: "/icons/icon-192.png",
          }),
        // The red count on the home-screen icon. self.navigator exists in a
        // service worker but setAppBadge is iOS 16.4+ and only for an app
        // added to the home screen, so every hop is feature-checked. Zero
        // clears rather than drawing a "0", which is what the Badging API
        // asks for and what every native app does.
        setBadge: (count) => {
          const nav = self.navigator;
          if (!nav) return Promise.resolve();
          if (count > 0) {
            return typeof nav.setAppBadge === "function" ? nav.setAppBadge(count) : Promise.resolve();
          }
          return typeof nav.clearAppBadge === "function" ? nav.clearAppBadge() : Promise.resolve();
        },
        closeNotifications: async (tag) => {
          const notifications = await self.registration.getNotifications({ tag });
          for (const notification of notifications) notification.close();
        },
      })
    );
  });

  // Tapping the notification focuses/opens the dashboard. Fixed target, no
  // payload data consulted -- same "no computation" rule as the rest of
  // this file.
  self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    event.waitUntil(self.clients.openWindow("/"));
  });
}
