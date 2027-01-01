# Quality map

Mail on phones: tapping the menu again slides folders left and fades the backdrop. Rapid taps reverse smoothly, swipes track the finger and all animations run identically with Reduce Motion on or off. Run scripts/verify-mail-sidebar.mjs.

Mandatory Samuel correction: Freeze habits button opens a modal calendar with no dropdown. Verify dismiss, reopen, same-day and cross-month selection, and automatic save.

Range, pull and returns gates passed per docs/PROGRESS.md. Keep prior price fields across client cache reads and writes and retain explicit coverage. Follow existing hover media query spacing.

Samuel follow-up required: one freeze calendar auto-saves on second date, pull with resistance and visible release and recovery, and measured returns with explicit partial coverage. Check browser interactions, mixed coverage, failed refresh and recovery. Prior freeze header and score checks passed on mobile and desktop.

Mandatory Samuel freeze correction: verify header and no repeated freeze labels, personal credit on partial days, overall credit only on full completion, undo and normal-day recovery. Existing sharing scope.

Both mandatory follow-ups passed. See docs/PROGRESS.md, LifeOS sign-in and friend progress. Keep wrong-password and unknown-account handling separate and use unique ring gradient IDs.

Mandatory Samuel login follow-up: username and password together, unknown user name prompt, owner request and automatic approval transition. Verify wrong password cannot create accounts, pending reload, denial and recovery, and cross-account isolation on preview.

Mandatory 2026-12-20 Samuel correction: exact friend row below habits and read-only popup matching own ring and tiles. Verify touch, keyboard, updates, missing data and dismissal on phone and desktop before release. No account or sharing expansion.

Final LifeOS evidence and owner-device limits: see docs/PROGRESS.md, 2026-12-20. Private household use. Verify real iPhone behavior and any original-browser-only edits before dropping the old browser. No load capacity claim. Lessons: use vector controls, label missing prices and only publish shared progress from authenticated views.

# SamuelOS and AndrewOS

Samuel approved phase one. Investment returns exclude flows, code grants friendship while enabled. Mandatory checks from Samuel’s December 19 request:

- Home greeting switch, tracking in each workout cog, narrower desktop Gym. Check both editions on phone and desktop, including reload.
- Auto-save settings including habit day start. Check invalid input, offline recovery and sync. Confirm permanent deletion from archive and test cancel and stale devices.
- Use profile names and a reusable switchable invite. Verify multiple joins, disabled codes, existing friendships, privacy and older clients.
- Mail navigation on phone and desktop: the address opens its inbox, the arrow expands its folders, custom folders reorder by dragging (`scripts/verify-folder-drag.mjs`, mouse and touch), open Inbox, Sent and custom folders. All inboxes has no folder tabs.
- Mail subfolders: check Personal parent selection, nested Gmail labels with missing parents, Outlook children under Inbox and move destination IDs. Temporary addresses has an inline plus and no empty note. Opening the dialog focuses its heading. Run `scripts/verify-subfolders.mjs` at 320, 390 and 1240 px and `scripts/verify-folder-drag.mjs` for sibling order.
- Mail on a phone: a finger swipe closes the sidebar. Reopen with the network paused and check saved accounts, folders, All inboxes, Personal and Archive. Swipe left to trash only that conversation without leaving Mail (`scripts/verify-mail-reopen.mjs`). Use static placeholders only before the first result. A saved empty inbox shows “No email yet” immediately and stays centred without a spinner until mail arrives (`scripts/verify-mail-sidebar.mjs`).
- SamuelOS Mail: center “No email yet”, pull to refresh, plus only for temporary addresses, reorder folders with one sidebar scroll, remove heading and move creation to settings. Check empty, busy, error, retry and persistence.
- Rotate both ways with keyboard open and closed. Check real tap targets after repeated rotations. Distinguish emulation from iPhone proof.
- Independent chart, rolling 24-hour and lifetime toggles. Check missing history, transfers, prices and calculations. Daily snapshots alone cannot prove rolling results.
- Guide Apple Pay connection and account mapping. Test sample events and retries. Real phone automation needs owner verification.

Release gates from project hubs and AGENTS: verify builds, tests, source scan, diff, recovery, preview and rollback before SamuelOS release. Hold AndrewOS for LifeOS scope decision. No Mail or distribution for Andrew.

December 20 additional mandatory checks: start/end freeze with neutral skips and earned completions. Samuel approved one LifeOS at os.374585.xyz, SamuelOS source, retire AndrewOS after verified cutover, personal feature choices and Samuel-only mail. Friends see names, completion and streaks below habits. LifeOS release held until account isolation, approval, feature enforcement and reversible import with matching data are verified.

2026-12-19 Samuel request, mandatory: synced habit start time only, midnight fallback, late entries and rollover across reload, unchanged task date and past logs. Check model, browser, ship with rollback. No release hold.
Audit of 2026-12-11. What SamuelOS must do, for whom, in which states, on which platform settings, and the bar it is held to. `launch-checks.mjs` checks the parts a machine can check on every deploy.

## People and tasks

One person: Samuel, on his iPhone (installed PWA) and his laptop. Nobody else signs in. Everyone else is a stranger the app must refuse.

| Task | Where | Check |
|---|---|---|
| Unlock on a new or signed-out device | Login screen | launch-checks: form renders, 16px field on phone |
| See today at a glance (tasks, habits, reminders) | Home cards | preview: signed-in home renders, no sideways scroll |
| Tick off today's habits | Habits card | preview: the card mounts without its error line, and a click keeps its tile so the animation plays once |
| Track several counts as one habit (50 3x3 and 6 4x4) | Habits card, type "Multi-habit" (a one-column tile in line with the others, Samuel 2027-01-01) | preview: tile width, create, type a count, step, finish, archive; `tests/client/habit-parts.test.js` |
| Add, edit, complete a task in a couple of taps | To-do card (the only task list since 2026-12-15) | preview: add a task, read it on a second device |
| Get reminders and the morning debrief on time, in his timezone | Minute tick, Web Push | production: `/api/health` lastTickAt under 10 min and `deliveredOk` (warn); monitor heartbeat 15 min with `ok_field` (alerts off since 2026-12-13); debrief time compared in the saved IANA timezone (server tests) |
| Receive personal and temporary mail | lifeos-mail-relay | Check both catch-alls, separate signatures, invalid mailboxes, size limits and retries after a lost response. Keep the previous route until delivery succeeds. |
| Read, search, reply to mail (own domain, Gmail, Outlook) | Mail | unit and server tests; no send in checks |
| Hand out and read throwaway addresses | Temp Mail | server tests |
| Track gym, finances, wishlist | One screen each, from the tab bar (phone) or side rail (desktop) | unit tests; preview: every screen opens and fits at normal and 200% text |
| Log an Apple Pay purchase without typing | iPhone Shortcuts automation to `POST /api/wallet`, then Finances | server and model tests; preview: one purchase sent twice at once appears once in Finances, and a disconnected key stops working |
| Change password, see and sign out other devices | Settings | server tests (password change signs out every other session; per-device revoke) |
| Back up and restore his data | Settings, Backup | client tests (export, replace, merge); nightly copy of `samuelos-db` and the `samuelos-mail` bucket off Cloudflare (`Home Server/cloudflare-backup`, run from the Dell) |
| Use mail and tasks from Claude | MCP connector Worker (`mcp/`) | `mcp/ship.json`: server tests, signed-out checks only (`/health`, OAuth metadata, `/mcp` refuses without a token); no client is registered and no mail is sent |
| Keep the minute tick running | Pinger Worker (`cron-pinger/`) | `other_units` in `ship.json`; the `/api/health` heartbeat proves it runs |
| Quick capture from the laptop | Omarchy helper (`omarchy/`) | no wrangler config, nothing deployed; unit tests |

## States

- First run (no vault): "First run" screen claims it. Production is claimed; the preview database is claimed by the checks.
- Signed out: login only; every `/api/*` data route answers 401, cross-origin writes 403 (checked).
- Slow network: boot waits 2 s for the session check, then opens the cached shell offline with last time's data and takes the late answer when it lands.
- Offline: service worker serves the shell network-first, cache as fallback; local-first IndexedDB data; banner while offline; reconnect remounts online.
- Too many wrong passwords: 429 per IPv4 address or IPv6 /64 after 10 tries in 15 minutes, and for everyone after 100; counted atomically before the password check, on sign-in and on password change.
- Too many sends: 5 seconds between messages and 200 in 24 hours, from the app and the AI connector; the compose screen shows the reason.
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
- Hey / Gmail: mail opens fast, messages look as the sender designed them (remote images load, one-pixel trackers don't; Temp Mail still blocks images until asked), nothing can frame the inbox, and a new phone signs in once and stays signed in. SamuelOS must match that for its own mail.

The bar: every daily task works one-handed on the iPhone, nothing shows empty when the device has last time's data, nothing can be guessed or framed from outside, and a stopped minute tick raises an alert within 15 minutes.

## Misses list, line by line

First launch and cold start
- Empty first run on a new device: cards render from the server after the first sync; the preview check signs in on a fresh second device and sees the new task.
- Screens opening empty: local-first IndexedDB; cards render cached data before sync.
- Old builds stranded by caching: HTML `max-age=0`, build-id asset URLs, service worker network-first for the shell. launch-check checks the cache headers.
- Bfcache restore skipping fetches: sync runs on `visibilitychange`, which fires on restore, and on the 5-minute timer.
- Slow cold reads outlasting a timeout: boot no longer waits on the session check past 2 s (fixed today; it was a black screen on a weak signal).
- Deploy steps only in a runbook: `ship.json` runs the deploy; migrations still apply by hand, and the build step now compares `schema.sql` with both live databases and stops the ship on any gap (`scripts/schema-check.mjs`).

Later in life
- Editable fact duplicated as a fallback: none found; prices come live from Yahoo with a 15-minute cache and no shipped fallback numbers.
- Scheduled jobs silently stopping: `/api/health` reports `lastTickAt` and `deliveredOk` (push failures, scheduled mail stuck or failed, a missed debrief); a monitor heartbeat reads both, but monitor alerts are off since 2026-12-13, so nothing notifies him.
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
- Sign-in guessing: there was no limit; now 10 tries per IPv4 address or IPv6 /64 and 100 overall per 15 minutes, counted atomically before the password check, on `/api/login` and `/api/password` (fixed today). `ship.json` `limits` fires 15 parallel wrong logins at the preview on every ship and refuses if more than 10 get past the limiter. `/api/password` shares the same counter but sits behind the session gate, so its race is covered by server tests, not by `limits`.
- Sessions surviving a password change: changing the password signs out every other device (fixed today; proved on preview). Active sessions list device, browser and last seen, with Sign out per device; no device ids or tokens leave the server.
- Unset secrets: mail and Temp Mail ingest refuse every request when their secret is unset (an unset secret signed as the key "undefined").
- Preview bound to the production database: it had no bindings at all (every data route 500); now bound to `samuelos-preview` only.
- Endpoints that send email: compose and the AI connector's confirmed send have a 5-second cooldown and a 200-a-day cap (fixed today). Sends through a connected Gmail or Outlook account are left to those providers' own limits.
- AI-looking design and invented facts: judge pass.
- Stated design targets: none open.
- Samuel requires full motion in both settings, including list drag.
- Deployable units: the MCP Worker has its own `ship.json`; the pinger is in `other_units`; `omarchy/` deploys nothing.
- Launch-check debris: the check tombstones the task it adds; the earlier test rows on the preview database were tombstoned (preview only).
- Off-platform backup: the nightly Dell job (`Home Server/cloudflare-backup/backup.py`) exports `samuelos-db` and the `samuelos-mail` bucket; `ship` refuses an R2 bucket that job does not list. Built and owned by the parent thread, not checked here.

Checks that lied
- Plan-authored tests: the checks drive the real UI on a real deployment and read results back on a second device.
- Half-applied edits after a cutoff: the fallback model's CSP change was one; reverted and pinned by test.
- Fontless headless browser: the VM's Chromium renders the login text (the first-visit check passes).
- Tool instrumentation reported as defects: the 401 from `/api/sessions` is expected. launch-check's reload probe reads the page at `load` without waiting for the network, so a client-rendered app reports "blank on reload" (text lands 130 to 230 ms later). Fix belongs in `launch-check.mjs`.
- Judging before rollout finished: ship waits for the alias to serve the new build.

## AI tells walk (2026-12-11)

Against `AIbrain/Knowledge/AI tells Samuel spots.md`, app-relevant lines only.

- Eyebrow labels over headings: removed (login, gym, wishlist, finances).
- Icons on every heading, emoji as icons, sparkles: none; the dock uses the app's own icon set.
- More than three radii, sizes off a scale: font sizes now on six tokens (`--t-xs` to `--t-xl`, nothing under 11px) and radii on four (`--r-xs` to `--r-lg`) plus 0 and circles; three clamp() display sizes remain.
- Controls that do nothing: unavailable Connect Gmail and Outlook buttons are hidden instead of shown disabled.
- Hint and tip filler in settings: removed from debrief, notifications, exercise lists, Mail, connected accounts and Temp Mail; the iPhone line is one instruction.
- Interface text explaining internals, `--` as punctuation: Backup and Settings copy rewritten; the backup warning states the plain fact.
- Coaching empty states: shortened to the empty fact (tasks, wishlist, finances, Temp Mail).
- Dashboard stat cards that restate nothing: none; home cards are the lists themselves.
- Vague benefit copy, invented facts: none found. Dark glass surfaces and one violet-to-cyan "done" gradient are Samuel's own pick from five directions (2026-12-16, "Glass, lean more heavily on the dark theme").
- Indeterminate checkboxes with no state shown: mail select-all now draws its partial state.

## Misses list re-walk (today's lines)

Each line dated 2026-12-11 in `AIbrain/Knowledge/Misses Samuel has caught.md`, against this repo.

- Duplicated fallback facts, hardcoded seasons, stale year copy: none (no year literals in client code; prices are live).
- `_headers` vs worker responses, beacon in CSP, preview indexable, email obfuscation, forced asset max-age: covered above.
- Job names with spaces: not applicable.
- Embed blocked by own CSP: no embeds.
- Meta `frame-ancestors`, preview with no bindings, unindexed per-minute reads: fixed today.
- Unescaped strings into innerHTML: pinned by `tests/client/csp-policy.test.js`.
- Limiter before password, /64 and global cap, fail closed: done (the limiter write is part of the request; a database error is a 500, not a pass).
- Preview on the production database, captcha passing with a missing secret: preview uses its own database; ingest secrets fail closed.
- Send endpoints without cooldown and cap: done.
- Signups without confirmation, spreadsheet formulas, cache-busting asset routes, shared pages offline: not applicable (no signups, no sheets, assets are static and versioned, single user).
- Password checks behind a session without a limit; sessions kept after password change: done.
- Map naming a protection the code lacks: every protection above was found in code and tested.
- Phone nav hidden, template subpages, domain facts, location page templates, legal "last updated": not applicable (no public pages).
- Client fetch wiping rendered content: cards keep cached data on a failed sync.
- Senders returning success on a missing key, heartbeat before the work: `deliveredOk` reflects actual delivery results.
- Preview captcha rejecting its hostname: no captcha.
- Fontless headless browser, tool instrumentation, reload probe, judging before rollout: covered under "Checks that lied".
- Quota recorded before the send: outbound rows are written before the send, so the cap now skips failed sends (fixed today, with a test).
- Silent success to a signed-in user: limit errors are shown on the compose screen.
- Missing deployable unit, map from an old hub view: this map was rebuilt from the code (calendar removed; MCP, pinger and omarchy rows added).
- Dropped clause of a numbered item: each finding ID is mapped to evidence in `docs/PROGRESS.md`.
- Checkable facts left unverified: the guessing limit and session revocation were proved on preview, not assumed.
- No off-platform backup: covered by the nightly Dell job (above).
- Launch-check debris: fixed.

## Redesign and Apple Pay (2026-12-16, Tier C)

Shipped as production `2e4dda05` on 2026-12-17 (rollback `8549e38f`); preview and production launch checks passed, 902 tests. Open: a third security review of the mail quota fix after two recheck rounds (Samuel's call).

Tier C because Finances holds his money records, the app holds his mail, and `/api/wallet` writes without a session.

His requirements and where each is checked:

| Asked | Evidence |
|---|---|
| Rebuilt look and feel, Glass direction, dark only | `public/app.css` tokens; no light scheme exists |
| Pushes him to do what he needs to do | Home opens on Habits with a day ring and count left, streaks, then To-do |
| Simple and seamless | One task list, all six apps one tap away, spending form opens on Withdrawal, each app full screen on a phone |
| Mobile first, desktop done properly | Launch checks on both; looked at 390, 820, 844x390 and 1440 |
| Apple Pay taps log spending and lower the linked account's balance | Tests and the preview flow above; the iPhone automation itself needs his phone |

Apple Pay states:
- Unknown card: the purchase waits in Finances until he picks an account once; later taps log themselves.
- No amount, another currency, or a balance that would go below zero: waits in Finances with Add and Dismiss.
- Same purchase twice in 60 seconds: stored once (claimed in one batch, tested with parallel requests).
- Phone offline or server error: the notification says it was not logged, so he adds it by hand. Nothing retries on its own.
- Card set to "Don't log this card": nothing is stored.

Apple Pay endpoint limits: a malformed key touches no table. A well-formed wrong key costs one row read and no write, so a flood costs the same per request as the open `/api/kdf` read and cannot use the write quota. The key is 256-bit random and stored only as a SHA-256, so guessing is not throttled; that is why `ship.json` `limits` does not list it. A correct key is capped at 60 purchases an hour in the statement that checks it, so at worst 1,440 purchases a day, about 10,000 rows written with indexes, against the 100,000 a day free cap. A database error refuses the purchase.

Data notes: `wallet_tap` and `wallet_card` rows sync like every other record and are in the nightly `samuelos-db` copy. The in-app backup file still covers tasks, habits and settings only, as before.

Comparables: Copilot Money and Monarch log card purchases from the bank feed; here the card tap is the feed, so refunds, holds that settle at another amount (gas, tips) and card payments made without Apple Pay are not seen. He edits those in Finances.

Reference for the interface: Things 3 (one list, one column, quiet rows) and Apple Wallet (dark surfaces, figures first).

Walk before judging: misses 160/160, AI tells 64/64. Lines that changed something here: filler line under the lock-screen heading removed; 200% text overflow fixed on login, Finances, Wishlist, Gym, mail compose and mail message, and now checked on every screen; migration applied to both databases before deploy; signed-in screens checked at 390px.

## 2026-12-17: app-wide polish, Tier C
Mandatory from Samuel's approved brief: keep Glass Home, test stable syncing and zero/long streaks, bulk freeze and immediate resume including overlapping legacy pauses, nested task checks, four destinations and contextual settings. Verify every app and error recovery by browser, mobile and desktop, keyboard, large type and reduced motion. Private preview through ship, independent reviews before production. No public access change. Prior mail review exception not granted.

Mandatory Mail regression from the second design review: with six accounts, three temporary addresses and ten folders, keep New address and New folder in view. Scope inbox sizing to the inbox, scroll long account lists separately. Astra replayed the mocked mobile design checks on Dec 18: crowded sidebar 713px content in 713px, folder list 134px. Empty, canceled draft, motion, settings, contrast, naming and failed inbox checks passed. Independent third review requires Samuel's decision.

Dec 18 recheck gates: Samuel owns final review, no more judges. Reconnect during failed push must drain queued work once, even after duplicate wake events. Delayed Archive, Move, temporary message and address deletes must not close newer selections. One active sidebar row after Back. Launch checks must exercise temporary address creation dialog inside Mail and its settings, including enlarged text, since there is no longer a standalone route.

Dec 18 Samuel approved shipping with personal review. Mandatory: identical motion in both modes, drag without transform lag, Mail folder actions and recovery, immediate saved previews without persistent bodies, no address masking or finance price controls. Check rendered phone flows in both modes, provider mocks, tests and ship. Keep authenticated access.

Mocked phone: normal and reduced modes both rendered Mail slides, habit hit and drag with no transform transition. A failed move stayed open, retry sent the selected destination, and a cached thread rendered before the delayed response. Provider tests cover Gmail labels and Outlook inbox-only moves. Test masked incoming addresses and no-transform headers. External provider accounts and physical iPhone untested.

- Tier B, motion and phone Mail follow-up: Samuel approved shared page slides, the original habit press, smoother drag and streak feedback, and visible phone selection. Gate: verify both motion preferences, drag commit/cancel, and select/clear in native and connected lists. Existing Mail actions and data paths stay intact.

- Phone Mail and Finances correction: hold selects, taps add or remove, scroll cancels, and bulk actions stay on one line. Verify first paint of Net worth is quiet while prices are checked and offline warnings still appear after failure. Ship with normal checks.

### Desktop habits layout (2026-12-18)
Samuel approved compact habits and scrolling in the task list only. Mandatory: all eight visible at the reported laptop size, no habit scroller, larger habit lists remain reachable, task list still scrolls, and narrow/touch behavior remains intact. Check signed-in preview at laptop and phone sizes before release. This layout change adds no stored data or service. Multiplayer and payment ingestion need their own gates.

Workout switches: Samuel approved independent Gym and Bodyweight toggles. Check both on, each alone, both off, direct routes, reload and restore without data loss. SamuelOS uses device preferences for these display controls.

### Multiplayer habits
Approved by both owners. Mandatory: explicit invite/accept, opt-out and removal, summary only, revoked codes fail, no cross-app login access, and both editions work with their actual hosts. Pending invites expire after a day. Up to eight relationships. Test bad codes, concurrent acceptance, both revocations, offline recovery and scoped access. Host uses its signed-in session; Andrew sends a separate pairing key only to an isolated summary endpoint. Preview D1 remains separate. No public signup or new service. Keep the existing D1 backup and rollout/rollback path.

The guest endpoint consumes at most two indexed row reads per exchange, bounded by the Worker request quota. Actual guest progress writes are limited to one per minute per accepted pair, or 11,520 daily across eight pairs before index overhead. Joining and removals are bounded by invitations issued by the authenticated owner. No payment or account fields cross the relay.

Laptop habit cutoff, mandatory: retain only the habit cutoff in the shared widget cache, recover previously skipped settings without dropping offline entries, verify both widget bundles and leave the live desktop alone.

### Automatic Pages deploy
Samuel authorized pushes to build-v1 to deploy the existing Pages site. Required: a fresh install resolves both test packages, failed tests block deploy, and a successful push passes schema checks and serves the live site. Fork pushes must not deploy production. Rollback uses the preceding Cloudflare Pages production deployment.

Samuel, 2026-12-20, approved design modes. Mandatory: check fresh Minimalist, per-account Aesthetic, reload and switch back without losing edits. Compare Winter d763288 entrances, checks, dock, ring and settings timing with phone motion reduction on and off. Keep existing mail/drag motion. Ribbon belongs to Aesthetic. Test narrow touch and desktop, failed save and retry, preview and live launch. No search, undo, sync or feature changes. Rollback via Pages.

Release configuration: lifeos-mail in the local Wrangler template is not a deployed bucket. Verified via Cloudflare: no such bucket, preview has no R2 binding, production MAIL_STORE is samuelos-mail and is listed in the nightly backup. Recheck if the production binding changes. Maintainer releases use ship. The separate vault command is only for self-hosters.

Design modes evidence: compared all motion declarations and keyframes to d763288. Chromium mobile touch emulation and desktop checked both motion settings, both designs, account isolation, switching with a draft, reload, add/complete and recovery after injected local preference and IndexedDB failures. Physical iOS untested. Existing mail and drag rules retained. Tests, source scan, schema checks, preview and production launch passed. Lesson: distinguish the local self-host template from the real Pages bindings when verifying backup coverage.
- Mail conversations. Check unified Inbox and Sent with delayed responses, per-account history, replies in both directions, provider Message-ID matching, Cc and Bcc display, and confirmed connector sends with delivery mocked.
- AI mail delivery. Require enabled permission and explicit approval, bind the exact preview once in shared D1, check again before delivery and retries. Exercise revocation, replay, changed body, sending limits and Bcc with mocked delivery.
- Opening mail should show the formatted body once, even on a slow connection. Check replies with quoted tables in the dark reader, newsletters in sender colours, and the last inbox row flush with the bottom without hiding text behind Compose.

### Email notifications
On phone and desktop, Mail settings and general Settings show separate switches for email push, unread email badges and to-do push. Disabling to-do alerts keeps the minute heartbeat and skips missed alerts. Morning debrief stays independent. Only unread Inbox mail drives the icon. With push off the badge refreshes in Mail. Verify device permission separately from account preferences.

### Learn
- Only the owner sees Learn. Check direct links, all five paths, later courses, required and optional steps, and names while locked. Learning order is advisory.
- Test starting and undoing lessons, project stops, Continue, a chapter embed and its external fallback, achievements and HTTPS credential links. Provider playback and credentials are external.
- On narrow and wide screens type, split, indent and paste bullets, then navigate immediately. Exercise failed reads, pending edits, independent device progress, conflicts, and export/restore. Learn uses the authenticated records sync and existing nightly D1 backup. Offline edits need to sync before that backup can include them.

### Phone dock
- Long press and drag any app, including Home. A drop must not navigate. Check cancellation, ordinary taps, Alt+Left/Right, account-local persistence, hidden apps, and rotation back from the original desktop order.
- Learn paints the entire phone viewport behind the dock. The footer remains above the dock. Check the bottom corners for Home content.
