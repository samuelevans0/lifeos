# Quality map

Audit of 2026-12-11. What SamuelOS must do, for whom, in which states, on which platform settings, and the bar it is held to. `launch-checks.mjs` checks the parts a machine can check on every deploy.

## People and tasks

One person: Samuel, on his iPhone (installed PWA) and his laptop. Nobody else signs in. Everyone else is a stranger the app must refuse.

| Task | Where | Check |
|---|---|---|
| Unlock on a new or signed-out device | Login screen | launch-checks: form renders, 16px field on phone |
| See today at a glance (tasks, habits, calendar, reminders) | Home cards | preview: signed-in home renders, no sideways scroll |
| Add, edit, complete a task in a couple of taps | Tasks card | preview: add a task, read it on a second device |
| Get reminders and the morning debrief on time | Minute tick, Web Push | production: `/api/health` lastTickAt under 10 min; monitor heartbeat 15 min |
| Read, search, reply to mail (own domain, Gmail, Outlook) | Mail | unit and server tests; no send in checks |
| Hand out and read throwaway addresses | Temp Mail | server tests |
| Track gym, finances, wishlist | Cards | unit tests |
| Change password, sign out other devices, back up | Settings | server tests |

## States

- First run (no vault): "First run" screen claims it. Production is claimed; the preview database is claimed by the checks.
- Signed out: login only; every `/api/*` data route answers 401, cross-origin writes 403 (checked).
- Slow network: boot waits 2 s for the session check, then opens the cached shell offline with last time's data and takes the late answer when it lands.
- Offline: service worker serves the shell network-first, cache as fallback; local-first IndexedDB data; banner while offline; reconnect remounts online.
- Too many wrong passwords: 429 per IP for 15 minutes; the owner on another IP is unaffected.
- Session revoked elsewhere: next session check lands on login.
- Empty lists: each card has its own empty line; nothing seeded.
- Server error: card-level messages; sync retries on wake and on the 5-minute timer.

## Platform inventory (Cloudflare)

| Setting | Choice | Why |
|---|---|---|
| Pages project `samuelos`, production branch `main` | Deploy only through `ship` | Preview, launch check, automatic rollback |
| Domains | `os.374585.xyz`, `samuelos.pages.dev` | Both noindex |
| Advanced mode `_worker.js` | Every response gets headers in `withHeaders` | `_headers` does not reach worker responses |
| Production bindings | D1 `samuelos-db`, R2 `MAIL_STORE`, 14 vars and secrets | Unchanged |
| Preview bindings | D1 `samuelos-preview` only | A preview must never touch real data; mail, push and tick do not run there |
| Cron | Worker `samuelos-tick-pinger`, every minute, calls `/api/tick` with `TICK_SECRET` | Pages cannot cron; heartbeat on `/api/health` |
| D1 load | About 3k rows written and, after `idx_records_type`, about 70k read a day (was 1.86M) | Free-tier read cap is 5M a day, account-wide |
| Caching | HTML `max-age=0`; `app.js` and `app.css` carry the build id; Pages forces 4 h on assets | Old builds cannot strand |
| Headers | X-Frame-Options DENY and `frame-ancestors 'none'` (SAMEORIGIN on the mail-body frames), HSTS 1 year, Referrer-Policy no-referrer, X-Robots-Tag noindex | Meta CSP cannot carry frame-ancestors |
| CSP (meta) | `'self'` only, plus the zone's `cloudflareinsights.com` beacon; no inline style or script | CSSOM writes are not governed by CSP (verified in Chromium 143) |
| Zone Web Analytics auto-install | Left on (zone-wide, shared with 4 other zones) | Allowed in the CSP instead of changing account settings |
| robots.txt | Search crawlers allowed only to read the noindex; AI crawlers blocked | Private app |
| Plan tier | Unknown (token cannot read subscriptions) | Usage sits well under free limits |

## Comparables and the bar

- Todoist: adding a task is one field and Enter, it appears on every device within seconds, and the app opens instantly on a bad signal with yesterday's list. SamuelOS must match that for tasks and the home screen.
- Hey / Gmail: mail opens fast, remote images are blocked until asked, nothing can frame the inbox, and a new phone signs in once and stays signed in. SamuelOS must match that for its own mail.

The bar: every daily task works one-handed on the iPhone, nothing shows empty when the device has last time's data, nothing can be guessed or framed from outside, and a stopped minute tick raises an alert within 15 minutes.

## Misses list, line by line

First launch and cold start
- Empty first run on a new device: cards render from the server after the first sync; the preview check signs in on a fresh second device and sees the new task.
- Screens opening empty: local-first IndexedDB; cards render cached data before sync.
- Old builds stranded by caching: HTML `max-age=0`, build-id asset URLs, service worker network-first for the shell. launch-check checks the cache headers.
- Bfcache restore skipping fetches: sync runs on `visibilitychange`, which fires on restore, and on the 5-minute timer.
- Slow cold reads outlasting a timeout: boot no longer waits on the session check past 2 s (fixed today; it was a black screen on a weak signal).
- Deploy steps only in a runbook: `ship.json` now runs the deploy; migrations still apply by hand (DEPLOY.md section 19).

Later in life
- Editable fact duplicated as a fallback: none found; prices come live from Yahoo with a 15-minute cache and no shipped fallback numbers.
- Scheduled jobs silently stopping: `/api/health` now reports `lastTickAt`; monitor heartbeat at 15 minutes (fixed today).
- Hardcoded dates and seasons: no year literals in client code.
- Sync cursors and queues: cursor is `(updated_at, id)` with its index; outbox drains on load, on focus and on the 5-minute timer.
- Free-tier ceilings: tick reads were 1.86M rows a day and growing; `idx_records_type` cuts that to about 70k (fixed today).
- Worker promises and empty catches: background work goes through `ctx.waitUntil`; the remaining `.catch(() => {})` calls are best-effort R2 deletes and status writes after a failure is already recorded.
- Third-party keys disabling silently: connected Gmail and Outlook accounts are marked "needs login" when a token stops working.

Platform gaps
- `_headers` not reaching worker responses: all headers set in `withHeaders`.
- CSP forgetting the beacon: allowed (fixed today; it logged a CSP error on every load).
- Preview indexable: X-Robots-Tag noindex on every response, preview included.
- Email obfuscation rewriting mailto: no mailto links in the app shell.
- Pages forcing `max-age=14400`: assets are build-id versioned.
- Dispatcher job names with spaces: not applicable (repo clone).
- A CSP blocking its own embed: no embeds; mail bodies use same-origin frames, allowed by SAMEORIGIN.

Things nobody listed
- Phone reality: 16px inputs (checked), no sideways scroll (checked on the signed-in home), touch drag with its own handlers.
- Controls that lie: not covered by checks; judge pass.
- Clients overwriting server values: not re-audited today; judge pass.
- Search: noindex everywhere is intended (private app).
- Security basics: innerHTML only for fixed icon markup and no style attributes (pinned in `tests/client/csp-policy.test.js`).
- Sign-in guessing: there was no limit; now 10 wrong passwords per IP per 15 minutes, checked before the password (fixed today).
- Preview bound to the production database: it had no bindings at all (every data route 500); now bound to `samuelos-preview` only.
- Endpoints that send email: compose is session-only, owner-only, with no daily cap. Left as is: a stolen session is the larger problem, and a cap would block his own bulk replies.
- AI-looking design and invented facts: judge pass.
- Stated design targets: none open.

Checks that lied
- Plan-authored tests: the checks drive the real UI on a real deployment and read results back on a second device.
- Half-applied edits after a cutoff: the fallback model's CSP change was one; reverted and pinned by test.
- Fontless headless browser: the VM's Chromium renders the login text (the first-visit check passes).
- Tool instrumentation reported as defects: the 401 from `/api/sessions` is expected. launch-check's reload probe reads the page at `load` without waiting for the network, so a client-rendered app reports "blank on reload" (text lands 130 to 230 ms later). Fix belongs in `launch-check.mjs`.
- Judging before rollout finished: ship waits for the alias to serve the new build.
