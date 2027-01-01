# Build log

## 2027-01-01 Habit counts change the moment + is pressed

Live 07de0bbc, rollback f8196d5a. A count habit's number waited for the save and then a full card reload, which copied every stored record out about six times. Presses during that wait were lost. `liveCount` (`client/ui/habit-parts.js`) now shows each press at once and saves the newest number behind it, for count habits and Multi-habits. Lists asked for together share one IndexedDB read (`client/core/store.js`). With 6000 records and a 4x slower CPU in Chromium: about 700 ms before, next frame after; five quick presses counted as one before, five after. 1004 tests and both launch checks passed. Real iPhone not tried.

## 2027-01-01 Choose how much each + adds

Live a55f2d5f, rollback d43a903f. Count habits and each count in a Multi-habit have an "Each + adds" field in the add and edit forms (`step`, blank = 1, decimals allowed, used by − too). Counts may be fractional, goals stay whole. Samuel's call: each Multi-habit row looks like a count habit, − on the left, name over count in the middle, + on the right. An open ⋯ menu no longer sits under the next tile on desktop. 1001 tests and both launch checks passed. Checked in Chromium at 1240, 390 and 320 px, not on a real iPhone. The laptop widget source uses the step too, but is untested and not installed.

## 2027-01-01 Multi-habits sit in line

Live f1ecc2ad, rollback bee58103 (same code, deployed by GitHub). For the previous design redeploy commit b0f17a6. Commits e7f6e70 and 30671a5. Samuel's call: "Several counts" is now called "Multi-habit" and is an ordinary one-column tile. Each part is a row with its name and count on the left and − + on the right. It spans enough grid rows for ordinary tiles to stack beside it. The launch check fails if the tile goes wide again. 998 tests passed. Checked in Chromium at 1240, 390 and 320 px, not on a real iPhone.

## 2027-01-01 Habits with several counts, one animation per click

Live 5cf8f2ce, rollback 471fa4e4. Commits 417a0f7, 6998001, 4c1f252, d380d83 and 56c68e9. Each click used to rebuild every habit tile, so with a mouse the new tile replayed its hover animation. Tiles now repaint in place. New habit type "Several counts" (`kind: "multi"`, `client/core/habit-parts.js`): one line per part with its own goal, done when all reach it. The day's entry still carries value 0/1, so older clients and the laptop widget show one checkbox. The MCP habit tool cannot create this type yet.

## 2026-12-31 Quiet empty mailboxes

60d0304 and bd1c95a shipped as 427a9609, rollback da8b7409. A confirmed empty mailbox reopens with its centred message immediately and refreshes without spinning. Static placeholders only before the first result. verify-mail-sidebar.mjs checks phone and desktop through the first new arrival. 990 tests and both launch checks passed.

## 2026-12-31 Mail subfolders and temporary address controls

Production 0c6283d0, rollback d4455271. Changes bc61e8a, 2d7c45a and b9e23f5. Additive migration 2026-12-31-mail-subfolders.sql applied to preview and production. Personal folders use parent IDs. Deleting a parent promotes its children to the top level. Settings → Mail → Folders creates subfolders. Outlook uses provider IDs, Gmail uses label paths. Move shows full paths. The inline plus beside Temporary addresses focuses the dialog heading. No empty note. 990 tests and preview and production launch checks passed. verify-subfolders.mjs checked 320, 390 and 1240 px using fixture mail. No physical iPhone or live provider changes.

## 2026-12-31 Saved mail first and swipe to Trash

Production 2ac94d00, rollback b2bb3f22. Commits 2fcb2d8 and 86bacd5. Restore account and folder names and list previews before refresh. All inboxes now seeds Personal too. No list fade. A left swipe in the unified and individual inboxes uses the existing move-to-Trash path. 988 tests and launch checks passed. Run scripts/verify-mail-reopen.mjs and scripts/verify-mail-sidebar.mjs with PLAYWRIGHT_DIR set to the quality directory. Chromium phone emulation verified the paused-network reopen, fresh mail and both trash requests with fixtures. The reported jump to Finances did not reproduce here. Physical iPhone unverified.

## 2026-12-31 Email-only notifications

b951b7c adds account switches for email push, unread email badges and to-do push in Settings and Mail settings. Migration applied to both D1 databases. Production morning and to-do alerts off, email push on and badge off. Without push, badge updates on Mail refresh. Connected Gmail contributes the new batch on push, not a synced total.

## 2026-12-31 Mail is never blank while loading

Production ddb9eade; rollback 3587d29f (same code as ed81ba81, deployed by GitHub). "Loading folders…" is gone from the sidebar and the move dialog; the folder rows already known stay during a reload. Every mail list shows quiet placeholder rows until its mail or “No email yet” is there. All inboxes also fills each connected account's saved list, so opening one shows its mail at once.

## 2026-12-31 Mail sidebar: address, arrow, drag, swipe

Commits a930dfa, 6a6366f (auto-sync) plus the one with this entry. Production ed81ba81; rollback dd0199bd (first half: address, arrow, drag). 4b2d753b is this same code, deployed by GitHub. For anything older redeploy 3e495ab. The address opens its inbox and the arrow beside it shows its folders. Folders and wishlist items reorder by dragging the row; the up and down arrows are gone. On a phone a leftward swipe closes the sidebar (`client/ui/swipe-close.js`). Loading mail writes no text. "No email yet" jumped to the top left because every refresh removed its centring class while the text stayed; text and class now change together in `setStatus`. Checked in Chromium with mouse and touch, not on a real iPhone.

## 2026-12-30 Instant Trash, refresh button, pen compose

Rollback 521420ce. Trash has no confirm step: rows and open mail leave the screen before the request goes out (`client/ui/mail-trash.js`). It sends `PATCH folderId:trash`, never DELETE, because a repeated DELETE erases a LifeOS conversation for good. Brief failures retry; a move that really fails brings the mail back with a Try again notice. Lists requested before the move finished can't bring it back. Temporary-address messages still confirm since they have no Trash. Desktop has a refresh button beside settings and compose is a pen at the top of the sidebar. Checked in Chromium at three widths in both designs with fixture mail.

## 2026-12-30 Mail opens instantly

Rollback 89108e20. Conversations on screen are fetched before the tap with `?preview=1`, which never marks mail read, and kept in memory only. The preview carries the framed newest message, written into `/api/mail/frame`, a cached sandboxed page whose CSP allows only our own scripts by hash. A service worker can't do this: sandboxed frames bypass it. Remote images load only once the message is opened, so senders learn nothing early. If the prepared copy fails, the frame loads the message directly after 1.5s. Chromium with a 400ms conversation and 450ms body: 27ms from tap to visible, was 813ms. Not checked in iPhone Safari.

## 2026-12-29 To-dos can sit above recurring tasks

Commit 22479c0 (auto-sync). Recurring tasks were always sorted above every to-do, so a to-do dragged above one snapped back. Now a due recurring task starts on top until a drag gives it a place, and both kinds share one order. Ticking a repeating one clears its place, so the next occurrence starts on top again. launch-checks.mjs drags a to-do above a recurring task on the preview. Production 2c1431cf, rollback 6179ee16 (GitHub may already have deployed this change there; to undo the feature, revert 22479c0). Preview and live launch checks passed. The laptop widget keeps the old order until omarchy/install.sh is rerun.

## 2026-12-20 Design modes

Settings → Home → Design. Minimalist by default, Aesthetic from Winter’s d763288. Saved per account in this browser. Both retain motion with Reduce Motion. Preview d85fe552 and production 7d55de16 passed, rollback 4f29271c. See docs/QUALITY.md for checks.

## 2026-12-20 Freeze habits popup

Production 6caedcb3, rollback 6e2015da. Button launches a modal calendar instead of the inline picker. Signed-in mobile browser with fixture data passed touch, Escape, backdrop, Cancel, reopening, same-day and cross-month autosave. Preview and live launch checks passed.

## 2026-12-20 Range, pull and asset coverage

Production 6e2015da, rollback d59c6f4a. Preview 426085ec and production launch checks passed. Browser touch checks: calendar crossing month end, same day, cancellation, partial and full pulls, failed inbox and recovery. Calculation and browser fixtures verified independent partial coverage. The client discarded dayPrice and one missing input suppressed the entire portfolio. Live sample quotes carried prior prices for stock and crypto but not metal spot. Five stock costs missing on Samuel’s account. Count only supported holdings, show coverage and mark missing costs. Device feel not checked on physical iOS.


## 2026-12-20 Freeze scoring and range selection

Live d59c6f4a, rollback f13cd1bc: single frozen banner, personal credit, overall credit for a full sweep only. Mobile and desktop covered empty, partial, all, undo and resume. Follow-up 9300219 is the single calendar for automatic range freezes. Two taps on the same day select a one-day range.


## 2026-12-20 LifeOS sign-in and friend progress

Live f13cd1bc, rollback 86d3dd77. Username and password replace the account picker. New users enter a name and wait for Samuel in Settings > Account requests. Password stays in the page, never persisted. Reload resumes polling and asks for the password again after approval. Do not treat a wrong password as signup. Preview b47ff8c8 passed signed-in approval, automatic entry, Mail denial, existing credentials, wrong password, reload, decline and recovery. Friend rows use “Andrew: 0/2 done - 4 day streak” below habits. Preview 2cd1aa23 verified tap and popup placement with sample progress. Headless phone and desktop covered ring, checkboxes, keyboard, missing progress, live changes and disconnection. Both releases passed production checks.


## 2026-12-20 LifeOS

Live 3371f134 at https://os.374585.xyz. Rollback 3ee1ab50. Final preview 70250ddb and production passed launch checks without warnings. Source scan, 911 tests, both schemas and preview account, friendship, sync isolation, time autosave, scheduled freeze cancellation, chart hiding, Mail pull and rotation checks passed. Live Andrew KDF matches the claimed original vault and differs from Samuel’s. Guest sync and requests require login, guest Mail refused. Confirmed D1 records and existing Andrew friendship. No data copies or namespace changes. Standalone AndrewOS source retired at a9e1e0f, rollback 235df7e. GitHub token cannot archive the repository. Andrew controls his old Pages address. Pending: compare original-device edits, test iPhone rotation and real Apple Pay. Online checkout is not guaranteed by the Shortcuts tap trigger. Return data is unavailable for assets without historical prices or trades with missing costs or proceeds.

Samuel approved one Cloudflare app using this source at os.374585.xyz. Prior commits 9e8f31b and 635e2e2 contain the settings, Mail, habits and account changes. Samuel's D1 and IndexedDB names stay fixed. Separate SQLite vaults use the existing andrewos-sync AndrewVault namespace via LIFE binding. Keep its object name andrew and worker identity. Source in vault-host. No Worker replacement required. Never delete this namespace when retiring AndrewOS. Preview uses the separate preview namespace. D1 migration seeded the existing Andrew friendship. Account approval is distinct from friend codes. Friends share habit names, completion and streaks.

Preview da300aa7: tests, schema, source scan, launch checks and browser account creation/approval, separate sync, guest mail/admin refusal, invite revocation with existing friendship, progress details, and repeated portrait/landscape hit tests passed. Signed-out background sharing warning: defer until online. Real iPhone and Andrew's local-only edits need owner checks. Roll back Pages to 3ee1ab50 if necessary, retain additive tables and vaults.


## 2026-12-17 -- Glass redesign, Apple Pay and mail safeguards live

Production `2e4dda05` (rollback `8549e38f`), launch check 0 failures on preview and production, 902 tests pass. This release carries the Glass dark redesign with the left rail on desktop and bottom pill dock on phones, one task list, Apple Pay purchases in Finances, and the mail quota and password revocation safeguards from the release-gate follow-up.

The production check's 200%-text warning (120px sideways) was the old build served at the swap-over: `8549e38f` measures 117px at the same emulated iPhone 13 width, `2e4dda05` measures 0 on three runs, and the live host no longer overflows.

Not done: the third security review of the mail quota fix awaits Samuel's approval after two recheck rounds; the real iPhone Apple Pay automation is untested.

## 2026-12-17 -- Release gate follow-up

Preview ce8fd92e passed the launch checks before the safeguards follow-up. The defensive recheck found non-atomic password revocation, wallet quota writes and duplicate formatting, concurrent mail and retry admission, and two issues in the separate MCP worker. The follow-up batches revocation, caps writes and normalizes purchase matching, checks mail admission in the write, wires the connector registration callback to D1 and narrows effective token permissions. The Glass follow-up also adds outside tap and Escape for habit menus, gives Gym weights room, brings To-do higher on phones and fixes the lock-screen and repeat labels. Latest preview and remaining design review findings still need verification before production. MCP is a separate deployment unit and was not deployed by Pages.

## 2026-12-17 -- Apple Pay starts at card linking

Samuel confirmed purchases made before linking must not count. Linking clears older pending purchases, including any that sync later. The focused check verifies the starting balance stays unchanged and a new purchase is deducted once. The build passes. Production remains on the previous release: the full suite still needs reconciliation with the earlier wallet, auth and connector changes, followed by the remaining release reviews and ship checks.

## 2026-12-16 -- One task list, then the Glass redesign and Apple Pay

Small changes first (live, production 8549e38f): even phone bar, Tasks card removed with its tasks appended to To-do, recurring tasks on top, Habits first on phones.

Redesign: new tokens and layout in `public/app.css`, full-screen apps behind a six-app tab bar (phone) or rail (desktop), Geist font, habit tiles with a day ring. Apple Pay: `src/api/wallet.js`, `shared/wallet.js`, `client/core/wallet-model.js`, Settings and Finances sections, tables `wallet_state` and `wallet_seen` (applied to both live databases). On the preview, launch checks pass; judges owed before production.

Not tested: the real iPhone automation, and any real iPhone rendering. Laptop widgets still need `omarchy/install.sh`.

Most of this code landed in auto-sync commits: redesign e96881c, Apple Pay 117a60b, then f265aa7 and 45af8bb.

## Finances: spot metal prices and fresh refresh, 2026-12-14

- Gold, silver, platinum and palladium are valued at spot from api.gold-api.com (free, no key), falling back to the Yahoo futures price if it fails. Holdings still store the futures symbols, so no data changes.
- Refresh prices sends `fresh=1`, which skips the 15-minute edge cache for that request and refills it.
- Code landed through auto-sync commit 9de6dcd.

## Finances: other currencies, 2026-12-14

- Bank, cash and CD holdings take a currency (20 common ones). Amounts stay in that currency; totals convert to USD through `/api/prices` using `USD{CCY}=X` quotes inverted on the server (the `{CCY}USD=X` quotes are rounded to 4 decimals, about 6% off for KRW).
- Without a rate the holding shows "No rate found" and stays out of totals; a stale rate shows "Last known rate".
- Transfers and CD payouts must stay in one currency; a holding with transactions can't change currency.
- Code landed through auto-sync commits f2a890a and 772f65b (currency model, form, price pairs, tests).

## Finances: illiquid accounts, CDs, interest, 2026-12-14

- Bank accounts: "Illiquid" flag (counts only toward net worth, not Liquid or Assets) and optional "APY %". With an APY set, `settle()` credits an "Interest" deposit dated the 1st for each whole month after the APY was set, on the balance the month ended with; `interestThrough` on the account stops repeats, so a deleted interest row stays deleted.
- CDs (`kind: "cd"`): starting value, APY, opened, matures, pays-into account, optional current value. Value grows daily from the APY until maturity; a typed current value becomes the new starting point. On or after maturity `settle()` deposits the maturity value into the pay-to account (`cd-payout-<id>`) and removes the CD. CDs count in Assets. An account a CD pays into can't be removed.
- `settle()` runs on open and after a sync pull, only once the device has synced (store cursor set). Record ids are fixed per account-month and per CD, so two devices settling offline write the same rows.
- Suite 839/839. Browser check `scripts/verify-finance-cd.mjs` 11/11 on the Dell at 390 and 1280px (screenshots `docs/screenshots/finances-cd-*.png`).
- CD opening date and starting value are optional (f7a820c): with no opening date the CD grows from the day it was added (`since`); with no starting value the typed current value is the start. Suite 840/840.
- Optional-date CDs shipped as production `20e1da2d` (back-to-back ships trip the preview login limiter; clear `login_failures` on samuelos-preview to retry at once).
- Shipped: production `1aba20c6`, launch check 0/0. First ship attempt failed only because the launch check hit the new preview before it propagated (404s that were 200 a minute later); rerun passed.

## Quality audit round 2, 2026-12-12

- Security: F1-F6 fixed. Login limiter is atomic, keyed per IPv4 or /64, with a 10-per-IP and 100-global cap shared by `/api/password`; a password change signs out every other session; unset secrets fail closed; send endpoints are rate limited, and failed sends no longer use up the cooldown or daily cap.
- Proved on preview: F3 (session B answers 401 after a password change from A, then restored) and F2 (25 parallel wrong logins: 401 x9, 429 x16, Retry-After set).
- K1 `/api/health` reports `deliveredOk` and problems; K2 the launch check tombstones its own task; schema check runs in the build against both databases.
- Phone dock: one column per tile, wrapping 11px labels, launch check fails on any label wider than its tile. Unicode arrow icons replaced with SVG line icons.
- Production `82f0c9ed` (launch check 0 failures, 2 transient delivery warnings), rollback `c5764622`. MCP Worker shipped through `ship`: version `13b831fd`, launch check 0/0.
- Not in production yet: the dock and icon fixes. Ship's `limits` race stops every ship because its urllib requests get Cloudflare 403 (error 1010, default User-Agent) and ship counts 403 as "got through". Fix belongs in assistant-stack `quality/ship`.
- Known limit: at 320px wide the dock labels still overflow.
- Suite 834/834.

## Quality audit, 2026-12-11

- Fallback model's handover reviewed: its `style-src 'unsafe-inline'` was based on a false CSSOM claim (Chromium 143 applies `el.style` writes under `style-src 'self'`); reverted and pinned in `tests/client/csp-policy.test.js`. Its `labelSpan` and test-script stamp kept.
- Fixed in code: frame protection and HSTS as headers (meta `frame-ancestors` is ignored), CSP allows the zone's analytics beacon, `/api/health` reports `lastTickAt`, `idx_records_type` (tick reads 1.86M rows a day to about 70k), boot opens the cached shell offline after 2 s, login limited to 10 wrong passwords per IP per 15 minutes.
- Migrations `2026-12-11-records-type-index.sql` and `2026-12-11-login-failures.sql` applied to `samuelos-db` and `samuelos-preview`. Preview environment now bound to `samuelos-preview` only (it had no bindings).
- `ship.json`, `launch-checks.mjs`, `docs/QUALITY.md` added. Preview `68d576df` passes every check, including sign-in, add a task and read it on a second device, except launch-check's own "blank on reload" (its reload probe does not wait for the network; fix belongs in assistant-stack). Production not shipped until that is resolved.
- Suite 807/807.
- Shipped through `ship` after launch-check's reload probe was fixed: production `6653b804-ec0b-4f0c-a651-59902e55d6a7`, launch-check 0 failures (10 warnings, all the expected 401 from `/api/sessions`). Rollback: Pages deployment `88657d4c-4ed3-47d2-92c5-5977f1849331`.
- Source-scan cleanup (no emoji or em dashes in UI) shipped as production `c5764622`, launch-check 0 failures; rollback `6653b804`. The mail-text.js entity table keeps `source-scan: ok` (it decodes senders' text, not app copy).
- Reverse the index if ever needed: `DROP INDEX idx_records_type;` on `samuelos-db` (run from outside the repo folder). The `login_failures` table must stay while this build is live.

## Recurring tasks mixed into To-do, notes on rows, 2026-11-27

- Due recurring tasks now share one drag order with to-dos instead of sitting at the bottom (`todoList` sorts both kinds by `todoOrder` together; `place` writes each id to its own model). The card is one list in the "tasks" drag group; recurring rows carry `data-dnd-local`, so dnd.js keeps them on their own list and cancels a drop elsewhere. Existing orders were numbered per kind, so the first mix may interleave until he drags. Notes (task and recurring) show under the title, clamped to 4 lines.
- Suite 788/788, verify-drag 21/21 (new: notes shown, recurring above a to-do, refused drop on Tasks, order survives reload; step 9 retargeted because rows now stay in the To-do list), verify-mobile 21/21, on a throwaway D1. Desktop To-do card screenshot-checked; not touch-tested on a real phone. Deployed `88657d4c`; rollback is the previous Pages deployment.

## Omarchy widgets respond instantly, 2026-11-27

- Taps were slow because each one waited for a full helper run (Node start, cache lock, pull, write, push, pull; a read alone is about 0.6 s), taps during a run were dropped, and Habits buttons were disabled while one ran. Both panels now apply the change locally at once (`applyLocal`, same rules as the models), queue helper runs through one process, and show only the last queued reply. A failed change reloads the real state. The helper no longer pulls a second time after a write.
- Checked: qmllint finds no syntax errors, the shell hot-reloaded both plugins with no errors in the journal, helper reads still return live data. Samuel confirmed taps feel near immediate; temporary timing logs showed taps applied at once, queued taps handled in order, and background helper runs of 0.5-0.7 s. His first try after install still felt slow; the cause was not identified (possibly a stale load before the second plugin reload).

## To-do and Tasks swapped, drag between them, 2026-11-27

- Desktop order is now Habits, To-do, Tasks (phone keeps To-do first). The To-do task list joins the Tasks card's `tasks` drag group: dropping a task there flags it (a subtask leaves its parent first); dropping a to-do on any Tasks list, or onto a task to nest it, clears the flag. The empty To-do list keeps a drop placeholder. `setTodo` now skips no-op writes and returns whether it changed; `nestUnder` clears `todo`. Recurring tasks still drag only among themselves. "Back" and "Move to To-do" buttons kept.
- Suite 788/788, verify-drag 17/17 (two new cross-card checks, run against a throwaway D1). Not touch-tested across cards on a real phone. Deployed `d6fc73c7`; rollback is the previous Pages deployment.

## Recurring tasks moved under one button, 2026-11-26

- To-do card shows to-dos, then only due or overdue recurring tasks, always at the bottom (drag stays within each kind). "Show all" and "New recurring task" replaced by "Edit recurring tasks": a sheet listing every recurring task (tap to edit) with New; edit/new return to that list. Omarchy widget follows the same rule via `todoList`; its footer now counts recurring tasks not due yet. Installed on the laptop 2026-11-27; helper there returned 2 due recurring rows and 10 not due from live data.
- Suite 786/786, verify-mobile 21/21 (updated for the new button), add/list journey at 390px on a throwaway D1. Deployed `0a515548`; rollback is the previous Pages deployment.

## To-do list as one ordered list, 2026-11-25

- Recurring items (still reminder records, so alerts and the brief keep working) share one draggable list with to-dos; the UI never says "reminder". Shared `todoOrder` on both record kinds; `todoList`/`placeTodo` in `client/core/todo-groups.js`. Anything due over a week out sits under "Show all". Overdue items show no date. Phone app badge removed (`applyBadge(0)`; push only clears it).
- Omarchy widgets: no counts on the bar icons; lock file holds the owner PID so a killed helper can't leave "cache is busy"; panels use `focusTarget: panel.loadedContent` (a null focus target made Habits close itself).
- Suite 786/786, verify-mobile 21/21, drag-reorder journey checked at phone width. Deployed `f7d2c01e`. Both signed-in panels screenshot-checked on the laptop.

## Calendar removed, To-do card and Omarchy widgets, 2026-11-25

- Calendar removed entirely (card, app, feeds, event alerts, brief events, MCP calendar tools); D1 rows left untouched. The repeating "History LL" event was dropped at Samuel's request.
- To-do card replaces it: tasks with `todo: true` (row menu "Move to To-do", "Back" returns them with project and order) plus reminders grouped overdue/today, next 7 days, "Show all". Reminder add/edit is a sheet on the card. Logic in `client/core/todo-groups.js`.
- Suite 781/781, verify-mobile 21/21, phone-width journey checked. Deployed `ba91e276` and the MCP worker; rollback is the previous Pages deployment.
- `omarchy/`: `sos.js` (bundled to `dist/sos.mjs` by `build.mjs`, with `file-idb.js` standing in for IndexedDB) runs the app's own models from the bar; To-do and Habits widgets (`todo/`, `habits/`); `install.sh [host]` copies them to the laptop. Helper tested against local dev (login, add/tick/back, repeating reminder roll, habits, offline cache, bad cookie). Widgets not yet installed or rendered: laptop unreachable over SSH.

## Notes app removed, 2026-11-25

- Samuel moved his notes to the Obsidian LiveSync vault and asked to drop the Notes app. One-off export: `scripts/export-notes.py` turns a `wrangler d1 execute --json` dump of `note`/`note_folder` rows into a Markdown ZIP by folder (26 notes, 1 folder exported on the PC). `wrangler.toml` has `database_id = "local"`, so remote D1 queries need a config with the real id.
- Removed the dock tile, `#/notes` route, overlay, Settings "Import Obsidian notes" section, notes CSS, notes model/import/UI, the notes-only `markdown.js`, their tests, `verify-notes` and the gym harness's import step. Note rows stay in D1 untouched; the MCP adapter still refuses `note`. `dnd.js` stays (other apps use it).
- Suite 1035/1035; local browser check at 1280 and 390: dock has no Notes, `#/notes` lands on the dashboard, Settings has no import section, no page errors. Deployed `7bad3021` (commit `730bc0c`, rollback `f6f28195`); live app.js has no notes code.

## Finances wallets and numbered coin ids, 2026-11-18

- Reorder (Samuel, same day): hold and drag a row (220ms long press on touch, so swipes still scroll) to move holdings within a section; drag a section heading to move sections; coins inside an open wallet reorder too. Stored as `sortOrder` on holdings and a `finance_prefs` record for section order, so it syncs. Suite 1082/1082, `verify:finances` 69 checks incl. mouse, touch and keyboard, mobile 21/21. Deployed `f6f28195` (commit `8c95126`, rollback `fef9358e`).
- Shared tickers (DADDY-USD is "Crypto Journey"; Daddy Tate is DADDY31830-USD): new session-gated `GET /api/coins?ticker=` merges Yahoo search for `X` and `X-USD` (they answer differently), keeps `X-USD`/`X<digits>-USD`, adds the plain pair if charted; edge-cached a day. The crypto form shows "Which coin" when more than one matches and saves the numbered id; rows show the plain ticker (`coinTicker`). Old saves keep their symbol until edited. Suite 1080/1080, harness picks Daddy Tate live, mobile 21/21. Deployed `fef9358e` (commit `5a67b69`, rollback `bdb8f280`).
- Wallets (Samuel, same day): no separate field. Two or more crypto holdings with the same Name (case-insensitive) collapse into one row with the total and a chevron; it opens to an indented list of the coins under their market names. Open state lasts for the session only. One coin with a name stays a plain row. Deployed `bdb8f280` (commit `f4dc07e`, rollback `39845ef5`).
- `/api/prices`: when `XXX-USD` is not found, Yahoo search is asked for the top-ranked `XXX<digits>-USD` coin (Official Trump is `TRUMP35336-USD`). Only misses pay the extra request; successes stay edge-cached 15 minutes.
- Verification: suite 1079/1079, `verify:finances` 49 checks incl. wallet grouping/subtotal/edit, `verify:mobile` 21/21, live Yahoo returns TRUMP. Harness ran against a throwaway `--persist-to` D1 because the default local vault rejects the harness password; puppeteer needs `PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome` (its pinned Chrome is not installed).
- Deployed `39845ef5` (commit `007be41`; rollback `ac9fadfa`). Live app.js has the wallet code; health 200.
- Limit: search picks Yahoo's top match, so a ticker shared by two big coins could pick the wrong one; "Your price" overrides it.

## Finances layout and gain, 2026-11-17

- One + button (header) opens a chooser: Transaction, Account or holding,
  Recurring bill. Transaction and bill are disabled until an account exists.
  Escape closes the menu, then a form, then the app.
- Order: totals (gain under Assets), due bills, a one-line bills row that opens
  the bill list, Balances by type, then History: chart, then all transactions.
- "Total paid" on stock, crypto and metal holdings and on each buy. Sells
  remove cost proportionally (average cost). A blank buy cost or a missing
  starting cost means no gain is shown. Rows show "+$X (+Y%)"; hide mode keeps
  only the percent.
- Tests 1078/1078, `verify-finances` 46/46, `verify:mobile` 21/21. Deployed
  `ac9fadfa` (rollback `7bdfcab6`); live health 200, `app.js` and `app.css`
  hashes match. Live Yahoo prices still need a logged-in check.

## Finances transactions and recurring bills, 2026-11-17

- Liquid is now bank and cash only (the per-holding checkbox is gone); a new
  Assets figure sits beside it. Snapshots now store `assets` too; earlier
  snapshots counted liquid by the old checkbox.
- `finance_txn` records: deposit, withdrawal, transfer (bank/cash) and buy,
  sell (quantity only; Samuel adjusts the money side by hand). Holdings store
  a starting figure and the current one is derived, so offline entries from
  two devices both survive sync. Changes that take a holding below zero are
  refused. Removing a holding folds its transfers into the other account.
- `finance_recurring` bills (weekly, monthly, yearly; month-end anchored)
  show in a due box at the top with Record or Skip. Plan:
  `docs/superpowers/plans/2026-11-17-finances-transactions.md`.
- Verification: suite 1075/1075, `verify:finances` (now with transactions,
  bills, hide and 390px checks) and `verify:mobile` 21/21 pass locally.
  Deployed `7bdfcab6` (rollback `e0933044`); live health 200, `app.js` and
  `app.css` match the build. Live prices still need a logged-in check.

## Efficiency audit pass 2 and line endings, 2026-11-17

- Restored LF in the 173 files that auto-commit `7c8319d` churned to CRLF
  (content identical under `--ignore-cr-at-eol`) and pinned LF with
  `.gitattributes`. The four files a parallel finances session had open
  (`client/main.js`, `package.json`, `public/app.css`, `src/index.js`) were
  left alone; `.gitattributes` normalizes them when that work is committed.
  Suite 1054/1054 on a clean worktree. The HEAD build is byte-identical to
  live, so no deploy was needed.
- Measured: `app.js` 256KB/72KB gz, all own code (settings.js largest, 31KB);
  `app.css` 159KB/34KB gz; `_worker.js` 185KB/56KB gz, of which postal-mime is
  72KB (needed for mail parsing). Client polling already pauses when hidden.
  Unused CSS is about 0.7KB (habit-grid/cell, tm-address-tab, task-at and
  similar); not removed while app.css is being edited by the finances work.
- Open decision: every minute `/api/tick` reads all event, reminder and
  feed_reminder rows from `records`, which has no index on `type`. Production
  row counts were not measured.
- Note: `repo-backup/commit.sh` runs `git add -A`, so it was not used while
  another session had uncommitted work; commits used exact paths instead.

## Finances app, 2026-11-17

- New dock app (`#/finances`): holdings entered by hand (stocks, crypto,
  bank accounts, metals, cash), net and liquid totals, daily snapshots as
  `finance_snapshot` records, step-line history (1M/3M/1Y/All), and a hide
  toggle remembered per device. Assets only, USD only.
- `GET /api/prices` behind the session gate: Yahoo chart endpoint, 15-minute
  edge cache, failures not cached. A missing price is left out of totals and
  blocks that day's snapshot; saved prices show as "Last known price".
- Verification: suite 1067/1067, `verify:finances` and `verify:mobile` pass
  locally with real Yahoo prices. Deployed `e0933044` (rollback
  `d612b296`); live health 200, `/api/prices` 401 without a session, `app.js`
  and `app.css` match the build. Still unchecked: `/api/prices`
  returns prices from the Worker (if Yahoo blocks Cloudflare, move stocks to
  Stooq CSV), which needs a logged-in check.

## Mail query batching, 2026-11-15

- Efficiency audit: `deleteThread` issued three queries per message, and
  each `mail_search` delete scanned the whole FTS table because
  `message_id` is UNINDEXED. It is now one `db.batch` with `IN` subqueries,
  which also makes the delete atomic. `searchMail` fetched each result
  thread separately; it now loads the page in one `IN (...)` query and keeps
  the FTS order.
- Verification: suite 1054/1054. Deployed `d612b296` (rollback
  `38a30339`); live `app.js`/`sw.js` match the local build. This deploy also
  shipped the 2026-11-12 Archive commit `ffca2d3`. Live mail delete and
  search were not exercised because they need the owner login.

## Burned Temp Mail addresses, 2026-10-05

- Manual burns and scheduled expiry now retain the address name in a separate
  table. Catch-all delivery rejects these names instead of recreating them,
  including case/plus aliases and delivery before the cleanup tick.
- Deliberately creating the same name clears its burned record atomically.
  Previously deleted names cannot be recovered from the old database.
- Added migration `2026-10-05-tempmail-burned-addresses.sql`; its deletion
  trigger records burns atomically and remains compatible with rollback.
- Deployed to `2640ac0f.samuelos.pages.dev`; live domain API health and
  Worker build stamp verified. No real external-sender delivery was run.
- All 1051 tests across 88 files and the production build passed, including
  three new delivery regressions. Rollback target: `b49e91ee-6dfb-48d0-8c04-a380a9d6792a`.


## Mail shows designed email as sent, 2026-12-29

- Email with its own layout or colours now keeps them on a white page, scaled
  to the phone's width; plain email keeps the dark reader below. Remote images
  load on open, except one-pixel trackers. Embedded (`cid:`) pictures still
  do not show.
- SamuelOS mail stored before this date lost its CSS background artwork when
  it was sanitized; new mail and connected mail keep it.
- Short mail lists scroll by one pixel so iOS can rubber-band them.
- Rollback target: `f6eda0f7-feb5-4ef5-bd98-8f19f7bfc442`.


## Mail cold-open speed and dark reader, 2026-09-25

- Mail opens All inboxes immediately and paints the last saved list previews
  before account discovery or Gmail responds. Only bounded sender, subject,
  snippet, date, count, and routing fields are stored on this device; bodies,
  credentials, and pagination cursors are not. The saved view expires after
  seven days and is cleared on account connection/disconnection and session
  revocation. Fresh provider results replace it in the background; a partial
  provider failure keeps the previous rows visible with a retry warning.
- Opened native and connected messages use SamuelOS's dark reader throughout.
  The opaque, sandboxed HTML frame normalizes authored white surfaces and dark
  text while keeping its layout, links, and image isolation. Original image
  pixels are not recolored.
- Removed a redundant folders request on the Mail tile pointer-down. Full
  suite: 1048/1048 tests across 88 files; build and synthetic desktop/375px
  dark-reader browser check passed. Real Gmail cold-open timing and the user's
  own messages still need checking in his normal browser.

## Mail reading, Gmail refresh/alerts, and timed reminders, 2026-09-25

- HTML and plain-text messages now flow on one light conversation surface, with
  no bordered message box or second scrollbar. The sandboxed HTML frame uses a
  nonce-restricted sizing script; it still has an opaque origin. Synthetic
  desktop and 375px browser previews confirmed short and long messages.
- Gmail inboxes reuse their in-session list immediately on reopen, refresh in
  the background every 45 seconds while visible, and reload on window focus.
  Gmail conversation-summary fetches use batches of eight instead of four.
  A first load after a full browser restart still needs the provider request.
- The minute tick checks Gmail history for new unread Inbox mail and sends a
  grouped phone alert through SamuelOS's existing Mail push subscriptions. It
  establishes a cursor first, so connecting does not notify old mail. This
  requires the additive `2026-09-25-mail-gmail-history.sql` migration before
  deploying the Worker. Delivery on a real phone remains to be checked.
- Timed reminders stay out of the morning debrief and app badge until their
  scheduled minute. Untimed reminders still appear on their due day; chosen
  advance alerts for timed reminders remain separate.
- Full suite: 1044/1044 tests across 87 files. Build passed. No real Gmail
  account was opened in the assistant browser.

## Mail polish, 2026-09-24

- Connected Gmail conversations now use the same scan-friendly sender, subject,
  preview, and date hierarchy as Mail. The account drawer shows full account
  names, and mobile shows the selected inbox without repeating its heading.
- Inbox and conversation loading failures have visible retry controls. Failed
  Archive/Trash actions report the problem in the conversation instead of
  only writing to the console. Compose has visible field labels and a sending
  state. The Mail API and AI send permission were not changed.
- Mock-mailbox desktop and 375px phone previews covered list layout, account
  switching, Compose, a simulated 502, and retry. The full suite passed
  1035/1035; production deploy `4a21c415` and `os.374585.xyz` both returned
  health 200. A real signed-in Gmail interaction was not run in the assistant
  browser.

## 2026-12-23 Grok Bot connector redirects

The SamuelOS MCP OAuth allow-list now accepts Grok Bot redirects (`grok.com`, `www.cursor.com`, and `cursor://anysphere.cursor-mcp/oauth/callback`) as well as Claude and ChatGPT. Connector Worker `3124f8fe-4ca2-4171-82a8-3b914ae039df` passed `ship`. Rollback is the previous Worker version.

## 2026-12-23 Gemini can connect

The connector accepts Gemini's own callback path on `oauth-redirect.googleusercontent.com` and lets the sign-in continue to google.com. The code landed in auto-sync commit f860b41. Not checked: a real Gemini sign-in.

## 2026-12-23 Connector sign-in could not return to the assistant

Chromium applies CSP `form-action` to the redirect after the consent form, so `'self'` alone blocked the return to ChatGPT. `consentHeaders(redirectUri)` now lists the asking app's callback origin.

## Mail MCP connector

- A separate Cloudflare Worker in `mcp/` exposes SamuelOS Mail to remote MCP
  clients. It is deliberately not a SamuelOS app feature and adds no native AI
  surface.
- OAuth authorization is protected by a separate, high-entropy connector code.
  Clients receive rotating, revocable OAuth tokens; they never receive that
  code or the SamuelOS password.
- Gmail-style tools now cover thread/folder search and reading, attachment
  metadata, labels, recoverable Trash, and saved drafts. It intentionally has
  no R2 binding, so no client can download, upload, or inspect attachment
  content, raw source, or HTML email.
- Sending is default-denied at the SamuelOS level. The Mail Settings switch
  **Allow AI to send email** is persisted server-side and starts off; while it
  is off, the connector can only draft. When it is on, sending still requires
  an exact preview followed by a separate, single-use explicit confirmation.
- Local and live checks complete dynamic registration, PKCE authorization,
  token exchange, and authenticated tool discovery. Full SamuelOS tests passed
  1010/1010; the live D1 migration added the send gate with the safe default.

## Wishlist

- Wishlist is a seventh direct dock app: add the item name, an optional dollar
  price, and an optional link. A pasted bare website such as
  `store.example.com/item` becomes a safe `https` link; non-web links are
  rejected. Checked items move to a quiet Bought section, while Edit and a
  two-step Remove action keep the list easy to correct.
- It is a local-first `wishlist_item` record type, so it works offline and
  joins the existing sync/outbox path automatically. The mobile view is
  full-screen and uses a compact two-field-plus-Add row, with the optional
  link underneath.
- Verification: focused model/routing tests and full `npm test` 1000/1000
  passed; `npm run build` passed. A real 390×844 browser pass added a named
  $249.99 item using a bare pasted website, confirmed the rendered link, and
  checked it into Bought.
- Products can now carry up to twelve compact, comma-separated tags. They sit
  beside the optional product link below the name, remain available through
  edits and sync, and power the wanted-total calculator: optionally include
  any listed tags, skip any listed tags, then add or subtract one adjustment.
  Unknown prices are counted but never guessed into the total.
- Drag a product by its `↕` handle to place it above or below another item;
  wanted and Bought stay separate, and the resulting order is local-first and
  synced like every other Wishlist edit.

## Gym tracker and Obsidian import

- Gym is a sixth dock app with one Settings-managed master exercise list.
  Each exercise has three pounds/reps set columns; a new civil day starts
  blank, using the last completed workout as faint field hints. A check only
  appears after all six fields are filled, and the only history shown in the
  workout is the last completed date. The browser check caught a fresh-device
  gap: Gym opened from local storage before its first sync pull could land,
  so it now refreshes when the pull writes records rather than asking the
  owner to close and reopen it.
- 2026-11-12: Gym exercises have a per-exercise Weight toggle (pull-ups log
  reps only and still complete), and Settings has one "Track difficulty in
  Gym" switch stored as `gymDifficultyEnabled` on the synced settings row.
  Absent values mean on, so existing data is unchanged. Suite 1053/1053; a
  throwaway-database browser run checked both toggles, completion and
  persistence. Pages deploy `877a4910`; the MCP Worker (`weightEnabled` field)
  is not redeployed because wrangler has no login here.
- 2026-11-12: Gym and Bodyweight Settings rows say Archive (no confirm,
  since it is reversible) instead of Remove, and an Archived list under each
  offers Unarchive. Logs are untouched, so hints and last-done return; an
  unarchived exercise rejoins at the bottom. Suite 1054/1054 and a local
  browser run of archive, workout hiding and unarchive passed.
- Settings now imports phone Obsidian notes from selected `.md` files or a
  normal `.zip` vault export. Imports become separate flat Notes records,
  preserve Markdown unchanged, give colliding names a safe suffix, and leave
  the source files untouched. ZIP import caps file count and size and rejects
  encrypted or unsupported archives.
- Verification: full `npm test` 972/972 and `npm run build` passed. An
  isolated local browser run checked the six-tile mobile dock, empty versus
  completed exercise state, prior-value hints, date-only last-done line, Gym
  Settings controls, and a selected Markdown import. Not committed or
  deployed because the checkout already contains unrelated uncommitted daily
  debrief and habit changes.

## Temp Mail

- **A deploy was not reaching the phone at all.** Pages serves static assets
  with `max-age=14400`, so for four hours a browser answered /app.css and
  /app.js from its own cache without asking the server anything -- which is
  why the phone still showed the pre-restyle Temp Mail. Setting max-age=0 in
  the Worker fixes the *.pages.dev host but NOT os.374585.xyz: the zone's
  Browser Cache TTL rewrites Cache-Control on the way out, and nothing the
  Worker sets outranks it. So the real fix is one no cache setting can undo:
  a build id is generated on every build (`scripts/stamp-build.mjs` writes
  `src/build-id.js`, gitignored) and the Worker stamps it onto the asset URLs
  in index.html with HTMLRewriter. index.html is itself revalidated on every
  visit, so a deploy hands out URLs the browser has never seen and therefore
  cannot answer from cache. The service worker gained two matching pieces: an
  `ignoreSearch` fallback so an offline cold start still finds the precached
  shell under its unversioned name, and eviction of older `?v=` entries for a
  path so the cache does not keep one copy per deploy forever.
  **None of this is exercised by `wrangler dev`** -- that serves a matching
  static file before the Worker runs, so the HTML comes back unstamped
  locally. Only the Pages deployment goes through `_worker.js`. Verify it
  against a deployment, not localhost.
- **Apps no longer open empty and fill in a moment later.** Settings held all
  eight of its sections behind one GET that only the morning-debrief section
  needed, so the whole panel waited a round trip every single time: 163ms to
  first content, measured with a 120ms trip emulated. The seven local sections
  now render immediately and debrief fills its own slot -- 14ms. A failed
  debrief fetch also no longer wipes Backup, Sessions and Change password off
  the screen, none of which had asked the server for anything. Temp Mail keeps
  the last address list and the last inbox per address in memory for the page
  load and paints them at once, so reopening went from ~150ms to 5-9ms; the
  dock also starts the address fetch on pointer-enter and pointer-down, before
  the panel mounts. That prefetched answer is used for the FIRST paint only --
  a later refresh runs precisely when something just changed, so it must not
  reuse a request that predates the change. Notes and Calendar were already
  3-18ms (they read local storage) and were left alone.
- **Every visual effect in the app was removed, because Samuel runs Chrome
  with hardware acceleration off.** With no GPU, a `backdrop-filter` is a
  full software re-rasterisation of everything behind it on every frame, and
  animating opacity or transform means repainting the animated area in
  software each frame rather than handing a finished layer to the compositor.
  The pass immediately before this one had *added* entrance animations and
  hover transitions, which made it worse, not better. Gone now, app-wide:
  all 8 backdrop blurs, all 9 large-radius drop shadows (`0 1.5rem 4rem`
  around a near-full-screen panel), `filter: brightness()` on one hover, both
  Temp Mail entrance animations, and every `transition` -- the file now
  contains zero of each. Overlay grounds went opaque behind a new `--scrim`
  token: without a blur, a translucent scrim just leaves the dashboard
  legible underneath and competing with the panel, and an opaque one also
  skips blending a full-screen layer. Hover and press states stayed, but they
  land instantly and only ever swap a colour on the element under the
  pointer. Full suite: 888 tests; verify-tempmail: 6 checks.
  Headless *and* headful Chrome launched with `--disable-gpu` both
  under-report software raster in a devtools trace, so this was not measured
  against his machine -- it rests on the known cost of these effects without
  a GPU, and on the fact that the app now asks for none of them.
- Temp Mail was restyled and the whole app was made to feel quicker.
  **Type** now has three jobs instead of one: names and subjects stay in the
  app sans, everything machine-written -- the address, the countdown, the
  timestamp, the unread count -- is set in mono, and every button label is a
  small mono cap. No new font file; mono is the system face. The unread
  weight moved off the whole row (three unread messages used to render as
  three fully bold rows) onto the subject alone, with an accent dot in the
  gutter doing the marking. Each address carries a hairline along its bottom
  edge that shortens as its life runs out and turns amber in the last hour.
  Two layout bugs went with it: the inbox timestamp had been landing under
  the sender instead of at the right of the row, and on a phone a long
  subject squeezed the sender column to nothing.
- **Speed.** All three bundles are minified now -- the browser bundle went
  300KB to 155KB, the server one 194KB to 121KB. The ten-second Temp Mail
  refresh compares what it fetched against what is already on screen and
  leaves an unchanged list alone instead of rebuilding it, which had been
  throwing away the reader's scroll position mid-message every ten seconds;
  it also stops polling while the tab is hidden. Every full-screen overlay's
  backdrop blur dropped from 10px to 3px over a darker scrim -- a
  full-viewport blurred layer is recomposited every frame behind a panel
  that already covers most of it. Press states and 110ms hover transitions
  were added so a tap answers before the network does.
- **Found while verifying, not fixed:** the app CSP (`style-src 'self'` in
  index.html) is inherited by the sandboxed message iframe, so every inline
  style in an HTML email is blocked -- even though the server sanitiser
  deliberately keeps them -- and `img-src 'self' data:` means Load remote
  images can never actually load one. HTML mail therefore renders unstyled.
  Fixing it properly means serving message bodies from their own endpoint
  with their own policy rather than loosening the app's policy; left for a
  decision.
- Dead code removed with the restyle: the tear-off address tab pane
  (mountAddressPane) and the old two-pane overlay (mountTempmail in
  tempmail.js), both replaced during the build and unreferenced since,
  plus their ~90 lines of CSS including a 27-point clip-path polygon.
  `hidden` was also being silently overridden anywhere a class set
  `display`, which left an empty message view covering the address list
  after Back and a permanently visible plain-text toggle; the harness now
  pins the toggle case. Full suite: 888 tests; verify-tempmail: 6 checks.
- Temp Mail addresses can now be named or generated randomly, with a title
  and private description. Their burn schedule can be after a decimal number
  of hours, at the end of a chosen date, or manual; per-address Settings
  changes those choices later. The desktop window now reaches 84rem by 54rem
  where available, and Settings rows wrap safely on a phone rather than
  creating horizontal scroll. Live D1 received the additive description
  migration and the app was deployed 2026-09-03. Full suite: 888 tests.
- The address form's burn schedule was simplified to a compact select with
  the matching hours/date field beneath it. Address settings show only fields
  that are actually editable, and saving opens the inbox before its background
  address-list refresh completes. Browser-checked and deployed 2026-09-03.
- While the Temp Mail app is open, its address tabs and inbox now refresh
  every 10 seconds and immediately when the app regains focus. Refreshes
  never overlap, so a slow connection cannot stack stale requests; closing
  the app stops the timer. Built after live incoming mail was repaired and
  deployed 2026-09-03. Full suite: 886 tests passed.
- The desktop Temp Mail window is now a real inbox-sized workspace rather
  than a small dialog: up to 70rem wide, 46rem tall, with a broader address
  pane and larger message rows. The phone layout deliberately stays compact
  and near-full-width. Deployed and live-checked 2026-09-03.
- Temp Mail was then reshaped around the actual use flow: it opens to an
  address menu showing each address and its expiry, selecting one opens only
  that inbox, and creating an address is a focused pop-up with name, optional
  label, and 6h/1d/3d/1w/custom expiry choices. Browser check 5/5, full suite
  886/886, and live files confirmed 2026-09-03.

## Notes app

- Checked Markdown tasks are visually struck through, both after an Obsidian
  paste and when toggled inside a note.
- Notes now save locally first and serialize pending writes. Going back to the
  selector, switching notes, closing the overlay, or deleting a note waits
  for the current edit to reach IndexedDB, so an offline edit cannot be
  replaced by an older delayed save. The model check blocks `fetch` outright
  and confirms that new text and folded-heading state remain available
  locally.
- On phones, the Back-to-notes control appears only while a note is open; it
  is not shown on the note selector, where there is nowhere to go back to.
- Active Markdown lines now retain their heading, list, task, or quote styling
  while their source syntax is hidden. Press Home on a hardware keyboard, or
  tap the start of the line on a phone, to reveal that syntax for a deliberate
  marker edit. Rendered headings include a fold control that hides their
  section until the next heading at the same or higher level; editing a folded
  heading expands it. The Notes browser check covers structured paste, heading
  folding, and explicit marker editing (11/11).
- Reliability audit (2026-08-29): full unit suite (823 tests), Notes,
  Calendar, mobile layout, task drag/drop, and two-device sync all exercised
  against local Wrangler. The Calendar harness's after-22:00 now-line check
  was corrected to match the documented 07:00-22:00 visible timeline rule;
  the app intentionally has no marker beyond the displayed clock range.

- Obsidian imports now stay structured: paste is intercepted as plain
  Markdown and inserted as managed note lines, so the browser cannot flatten
  copied HTML into one contenteditable node. Task syntax (`- [ ]` / `- [x]`)
  renders as a checkbox and can be toggled in place. The editor preserves its
  `notes-editor-mount` class instead of overwriting it, restoring the bounded
  mobile scroll container; the mobile grid now places that mount in column 1.
  Browser verification covers a real clipboard paste, reload persistence,
  and scrolling an 80-item note at a 390 px viewport.
- Fixed the editor's blank-space entry path: its controlled mousedown handler
  now explicitly focuses the contenteditable body after it prevents the
  browser's uncontrolled rich-text edit. Typing after clicking anywhere in a
  short note therefore updates the managed line, debounces into IndexedDB,
  and persists through reloads. The live check now enters text through blank
  editor space and asserts a heading, a bullet list, and bold text before
  confirming the saved card after reload.

- Added the dock-only Notes overlay: a recency-sorted landing grid with
  search and a new-note tile, a desktop sidebar for switching notes, and a
  phone layout that replaces the sidebar with a back button.
- Desktop Notes now groups that sidebar into unfiled and nested folder
  sections. Its controlled Markdown editor also places the caret at the real
  pointer location and supports desktop click-drag text selection, copying,
  same-line cutting, and pasting over a same-line selection without losing its
  managed line structure.
- `client/ui/notes.js` owns the overlay state, model-backed create/update/
  delete flow, Escape and scrim behavior. `client/main.js` enables the Notes
  dock tile and adds `#/notes` hash routing while retaining the existing
  one-overlay-at-a-time and body-scroll-lock rules. `public/app.css` adds the
  matching panel, grid, editor, sidebar, and responsive styles.
- `scripts/verify-notes.mjs` exercises the live app end to end: creation,
  live markdown rendering, reload persistence, raw-source round trips,
  search, sidebar switching, deletion, and the mobile back path. It uses
  direct sync tombstones only to clear prior note fixtures, leaving all other
  local records intact.
- Full suite: `npx vitest run` -- 50 files and 822 tests passed.
- The harness could not run inside the Codex sandbox (Chrome's GPU/network
  child processes crash before assertions there) -- run for real afterward
  against a local `wrangler dev`, which found three real bugs the sandbox-run
  unit suite could not have caught, since none of them touch the pure
  markdown/model logic under test:
  - **A line never actually rendered after Enter.** `note-editor.js`'s Enter
    handler kept the line being left in raw form (`renderRaw`) instead of
    switching it to rendered (`renderLineInto`) -- only a later click on a
    *different* line would trigger the render. In practice this meant typing
    `# Heading`, pressing Enter, and moving on left `# Heading` sitting there
    in raw text forever. Fixed by rendering the left-behind line the same way
    `activate()` already does for any other line the caret moves off of.
  - **The grid and sidebar mounts lost their structural class the first time
    a note opened.** `notes-grid.js` and `notes-sidebar.js` both did
    `container.className = "notes-grid-view"` / `"notes-sidebar"` on a
    container that arrived already classed `notes-grid-mount` /
    `notes-sidebar-mount` from `notes.js` -- a plain assignment replaces the
    whole class list rather than adding to it, so both structural classes
    were silently wiped the first time either view mounted. `app.css`'s
    `.notes-layout-editor .notes-grid-mount { display: none }` and the
    sidebar's grid-column/mobile-hide rules depend on those classes
    surviving; once gone, the landing grid stopped hiding behind the editor
    and the sidebar stopped participating in the responsive layout. Fixed by
    using `classList.add(...)` in both files instead of `className =`.
  - **The harness itself assumed Delete needed a manual "back to grid"
    click.** `notes.js`'s delete handler already calls `backToGrid()`, which
    hides the sidebar; `verify-notes.mjs` then tried to click the now-hidden
    `.notes-sidebar-back`, failing with "not clickable." Fixed by waiting for
    `.notes-layout-grid` directly instead of clicking a control the app had
    already dismissed on its own.
  - Verified: `npx wrangler dev --port 8787` + `node scripts/verify-notes.mjs`
    -- 9/9 checks pass. Full suite re-confirmed green (822/822) after the
    fixes.

## Task 1: Scaffold, schema, and a health endpoint

- Cloudflare Pages advanced-mode scaffold: `package.json`, `wrangler.toml`,
  two-project `vitest.config.js` (server on the Workers pool, client on node).
- `schema.sql` created verbatim from spec §2.4: `vault`, `records` (+
  `idx_records_updated`), `sessions`, `push_subscriptions`, `debrief_state`.
- `src/lib/http.js`: `json()`, `readJson()`, `HttpError`, `checkOrigin()`.
- `src/index.js`: router with trailing-slash stripping, noindex/security
  headers on every response, `GET /api/health`, JSON 404s for unknown
  `/api/*` paths, static asset fallthrough via `env.ASSETS`.
- `tests/server/setup.js` applies `schema.sql` via Vite's `?raw` import
  (no `node:fs` — setup runs inside the workerd sandbox).
- `tests/client/setup.js` loads `fake-indexeddb/auto` for later client tests.
- Tests: `npx vitest run --project server` — 4 passed (health ok, noindex
  header, JSON 404 on unknown API path, schema applied).

## Task 2: Civil-date helpers

- `client/core/civil.js`: The only module permitted to touch `Date` for
  calendar arithmetic. Everything downstream manipulates `YYYY-MM-DD`
  strings, keeping daylight-saving transitions out of streak and repeat
  engines.
- Six public functions:
  - `todayCivil(now, timezone, dayBoundary)`: local civil date respecting
    non-midnight boundaries (e.g., `"03:00"`), using `Intl.DateTimeFormat`
    for DST-correct wall-clock conversion.
  - `addDays(iso, n)`: add/subtract days using Howard Hinnant's epoch-day
    algorithm.
  - `diffDays(aIso, bIso)`: day difference (a - b) using epoch-day math,
    correct across DST transitions.
  - `weekdayOf(iso)`: 0=Sunday..6=Saturday.
  - `daysInMonth(year, month)`: month is 1-12, handles leap years.
  - `compare(aIso, bIso)`: -1/0/1 string ordering.
- Private helpers: `toParts`, `pad`, `toEpochDay`, `fromEpochDay`, `wallClock`.
- Tests: `npx vitest run --project client civil` — 21 passed (addDays, diffDays,
  weekdayOf, daysInMonth, todayCivil including DST spring-forward and
  fall-back, compare). All 25 tests across both projects pass.

## Task 3: Repeat engine

- `client/core/repeat.js`: Computes the next occurrence of a repeating task
  based on a rule and a starting date, consumed by the Tasks card (Task 15).
  No `Date` objects — only civil-date arithmetic via `civil.js`.
- Single public function: `nextOccurrence(rule, fromIso)` where `rule` is
  `{ kind, n?, weekdays?, nth?, anchor }` and returns an ISO date string or
  null.
- Six repeat kinds implemented:
  - `"days"`: Add n days (default n=1). Delegated to `addDays`.
  - `"weeks"`: Add n*7 days. Delegated to `addDays`.
  - `"weekdays"`: Find the next occurrence of any weekday in the `weekdays`
    array (0=Sunday..6=Saturday), wrapping to next week if needed. Returns
    null for empty weekday list.
  - `"monthlyDate"`: Advance to the same day of next month, but CLAMPS if
    the day exceeds the new month's length (31 Jan → 28 Feb, not 3 Mar).
    Uses `shiftMonths` helper with `Math.min`.
  - `"monthlyNth"`: Find the nth occurrence of a weekday. Returns a date
    **strictly after fromIso**: checks the current month first; if it contains
    the nth weekday and that date is after fromIso, returns it; otherwise
    advances through subsequent months (every n months) until found. Returns
    null for empty weekday list. Implemented via `nthWeekdayOfMonth` helper.
    Searches 48 candidate months, so total coverage is 48 × n months (grows
    with n, providing longer horizons for large month increments).
  - `"yearly"`: Add a year, clamping 29 Feb in leap years to 28 Feb in
    common years (same clamping logic as `monthlyDate`).
- Private helpers:
  - `pad(n)`: Zero-pad to 2 digits.
  - `build(y, m, d)`: Construct ISO date string from parts.
  - `shiftMonths(iso, count)`: Month arithmetic with clamping.
  - `nthWeekdayOfMonth(year, month, weekday, nth)`: Returns the ISO date
    of the nth occurrence of weekday in a month, or null if it doesn't exist.
- Contract: every kind returns a date **strictly after fromIso**, or null.
- Defensive: unrecognised `kind`, null rule, and empty `weekdays` arrays
  all return null (no throwing).
- Tests: `npx vitest run --project client repeat` — 25 passed.
  - Original 20: days (month crossing, default n), weekdays (wrapping, single,
    empty), weeks, monthlyDate (clamping, leap year, year boundary), monthlyNth
    (next month, skipping), yearly (clamping), unknown kind.
  - Review fixes (5 new): monthlyDate with n:2 (year boundary), monthlyNth
    with current-month check and n:2 (bi-monthly), yearly with n:3, monthlyNth
    with large n and skip-prone nth (yearly on 5th Tuesday). monthlyNth now
    correctly returns same-month occurrences if strictly after fromIso.
  - Full client suite: 46 passed (21 civil + 25 repeat). Full project: 50 passed.
- Commits: `694e6a6` (initial); `3b3f409` (docs); `73d4a39` (first fixes);
  `c46e8a2` (revert search-bound scaling + large-n test)

## Task 4: The streak engine

- `client/core/streak.js`: Computes habit streaks — the headline number on the
  Habits card. Uses a three-way verdict (count/skip/break) to correctly handle
  pauses: a paused day bridges gaps without inflating the streak, preserving
  the invariant that a pause shields an existing run rather than extending it.
- Three public functions:
  - `isComplete(habit, entry): boolean` — evaluates whether a single entry
    satisfies a habit (checkbox ≥1, quantity ≥target).
  - `isPaused(pauses, habitId, dateIso): boolean` — checks if a date falls
    within any applicable pause (closed ranges, open-ended, or ALL pauses).
  - `computeStreaks({ habits, entries, pauses, today }): { overall, perHabit }`
    — walks backwards from today applying the three-way verdict:
    - Per-habit streak: consecutive counted days from today back to createdOn.
    - Overall streak: consecutive days where every non-archived, non-paused,
      non-newly-created habit is complete. A fully-paused day is neutral
      (skipped), not earned. Today is asymmetric: incomplete today does not
      break the run, but incomplete yesterday does.
- Private helpers: `walkBack`, `indexEntries`, `MAX_LOOKBACK_DAYS`.
- Tests: `npx vitest run --project client streak` — 24 passed.
  - isComplete (5): checkbox, missing entry, quantity at/over/under target.
  - isPaused (5): closed range, open-ended, ALL pause, habit-specific.
  - Per-habit streak (7): consecutive, incomplete today, break on missed,
    pause bridging, completion during pause, createdOn boundary.
  - Overall streak (7): all habits required, one miss breaks run, newly added
    habit exempt, paused habit exempt, fully-paused day neutral, archived
    excluded, no habits, incomplete today doesn't break.
- Full client suite: 74 passed (21 civil + 25 repeat + 24 streak + 4 server).
- Commit: `a1aa91f` (streak engine with all-habits overall rule and pause semantics)

## Task 5: Task sectioning

- `client/core/sort-tasks.js`: Organizes incomplete tasks into five sections
  for display. Consumed by the Tasks card (Task 15) and morning debrief
  notification (Task 11).
- Single public function: `sectionTasks(tasks, today)` returns
  `{ overdue, dueToday, scheduledToday, scheduled, projects }` — five arrays.
  Each incomplete task lands in exactly one section; completed tasks are
  filtered out entirely.
- Five sections and placement rules:
  - **Overdue**: due dates in the past. Sorted oldest first.
  - **Due today**: due dates on today's date.
  - **Scheduled today**: scheduled dates on today or in the past (past
    scheduled dates roll forward to today rather than appearing as overdue).
  - **Scheduled**: scheduled dates in the future. Sorted by date (or due date
    if scheduled exists without due).
  - **Projects**: everything else — undated tasks (with or without a project
    label) and future due dates with no scheduled date.
- Key invariant: **Due dates are hard deadlines and outrank scheduled dates.**
  If a task has both a past/present due date and any scheduled date, it goes
  into a due section, not scheduled.
- Implementation details:
  - Filters completed tasks (completedAt !== null) before sectioning.
  - Uses `compare` from `civil.js` to avoid `Date` objects.
  - Sorting applied only to non-empty sections (overdue oldest first, scheduled
    soonest first).
  - Defensive: empty input and all-completed tasks both return empty sections.
- Tests: `npx vitest run --project client sort-tasks` — 14 passed.
  - Basic placement (5): past due, due today, scheduled today, future scheduled,
    past scheduled.
  - Precedence (2): past scheduled never overdue, due beats scheduled.
  - Future due with no scheduled (1): goes to scheduled section.
  - Project and undated (3): project task in projects, undated task in projects,
    dated project task lifts out of projects.
  - Completed tasks (1): filtered from all sections.
  - Sorting (2): overdue oldest first, scheduled soonest first.
  - Exactly one section per task (1).
- Full client suite: 84 passed (21 civil + 25 repeat + 24 streak + 14 sort-tasks + 4 server).
- Commit: `ce3234c` (five-section task ordering)

## Task 6: Trim the crypto layer and simplify the schema

- **The E2E design (Task 6 as originally built, commit `3a14926`) was
  reversed on 2026-08-11** — spec §8. Records are stored as plaintext JSON.
  The permanent cost of E2E (no server-side email search, ever, in a later
  phase) outweighed a security gain narrower than it appears: E2E in a web
  app you serve yourself protects against a database leak but not against
  account compromise, since whoever controls the server serves the
  JavaScript that does the encrypting. This task deletes the key hierarchy,
  wrapping, recovery code, verifier, and record encryption built for it.
- **What survives, and why:** `client/core/crypto.js` now exports exactly
  three functions — `randomBytes`, `toHex`, `deriveAuthToken`. The
  600,000-iteration PBKDF2 (`deriveAuthToken`) is *not* leftover E2E — it
  stays because Cloudflare Workers enforce a per-invocation CPU limit
  (10ms on the free plan), and a 600k-iteration PBKDF2 costs hundreds of
  milliseconds, so a server-side slow KDF would fail the login request
  outright. The expensive work stays in the browser, where CPU is free;
  the server does one salted SHA-256 of the derived token
  (`password_hash = SHA-256(password_salt || authToken)`). Same shape as
  Bitwarden: an attacker holding a leaked hash still spends the full 600k
  PBKDF2 per password guess before computing a candidate token.
- Deleted: `deriveMasterKey`, `deriveSubkey`, `authTokenFrom`, `kekFrom`,
  `generateDek`, `wrapDek`, `unwrapDek`, `importDek`, `encryptRecord`,
  `decryptRecord`, `makeVerifier`, `checkVerifier`, `generateRecoveryCode`,
  `fromHex`, `toB64`, `fromB64`, `seal`, `open`.
- `schema.sql`: `vault` now holds `password_hash`, `password_salt`,
  `kdf_salt`, `kdf_iterations`, `created_at` — two distinct salts,
  deliberately not collapsed into one: `kdf_salt` is public (client fetches
  it before login to derive its token), `password_salt` is server-only.
  `records` drops `iv`/`ciphertext` for a single `body TEXT` column
  (plaintext JSON, opaque to the server except `src/debrief.js` in a later
  task). `sessions`, `push_subscriptions`, `debrief_state` untouched, except
  removing the now-misleading `-- PLAINTEXT, see note` comments on
  `debrief_state` (every column is plaintext now, so singling those two out
  no longer means anything).
- `tests/server/health.test.js` needed no change: its schema-applied check
  only does `SELECT COUNT(*) FROM records`, no column-shape assertion.
- Tests: `npx vitest run --project client crypto` — 9 passed (down from 21).
  - `randomBytes`/`toHex` (3): requested length, zero-padded hex, no
    repeats.
  - `deriveAuthToken` (6): 64 lowercase hex chars, deterministic for same
    inputs, differs per password/salt/iteration count, handles unicode.
- Full suite: `npx vitest run` — 97 passed (84 prior + 9 crypto + 4 server;
  no regressions elsewhere).
- Original E2E build (now superseded): commit `3a14926`. Replan: `353c461`.
- Commit: `d56b734` (trim crypto layer and simplify schema)

## Task 7: Vault, sessions, and the auth API

- Everything that stands between a stranger with the URL and the owner's
  data: the vault row, password verification, cookie sessions, and the
  login/logout/password-change API.
- `src/db/vault.js`: `getVault`, `createVault`, `setPassword`,
  `verifyAuthToken`, `hashAuthToken`, `timingSafeEqual`. `hashAuthToken` is a
  **single** salted SHA-256 pass over the client's 600k-iteration PBKDF2
  token, deliberately — Cloudflare Workers enforce a per-invocation CPU
  limit that a second slow KDF would blow, and the expensive work has
  already been paid client-side. `verifyAuthToken` compares with
  `timingSafeEqual`, never `===`.
- `src/db/sessions.js`: `createSession`, `verifySession`, `revokeSession`,
  `revokeAll`, `listSessions` — plain rows against the `sessions` table, no
  crypto beyond a random 32-byte hex token.
- `src/lib/session.js`: cookie mechanics (`sessionCookie`, `clearCookie`,
  `readCookie`) plus `requireSession(request, env)`, the gate every
  authenticated route calls first, throwing `HttpError(401)`.
- `src/api/setup.js` (first run) and `src/api/auth.js` (everything else):
  `GET /api/kdf`, `POST /api/setup`, `POST /api/login`, `POST /api/logout`,
  `GET /api/sessions`, `POST /api/sessions/revoke-all`, `POST /api/password`,
  wired into `route()` in `src/index.js` by exact path + method.
- Security properties pinned by tests: `/api/kdf` exposes only `setup`,
  `kdfSalt`, `kdfIterations` — never `password_hash`. Login returns nothing
  but `{ok:true}`. `/api/password` requires both a live session *and* the
  current auth token (`403` otherwise) — an unattended logged-in browser
  cannot lock the owner out. A password change never touches the `records`
  table (record bodies stay opaque to this layer, as they must).
- **Test-file bug found and fixed during this task, in code I wrote:**
  `tests/server/auth.test.js`'s `login` describe block originally used
  `beforeEach(setup)` (a bare function reference) while every other describe
  block wrapped it as `beforeEach(async () => { await setup(); ... })`.
  Vitest always calls hook callbacks with a `TestContext` as the first
  argument (confirmed by reading the installed
  `@vitest/runner/dist/chunk-artifact.js`), and that context is itself a
  callable function object. Passed bare, it landed in `setup`'s
  `authToken = TOKEN` parameter — not `undefined`, so the default never
  fired — and `JSON.stringify` then silently dropped the function-valued
  `authToken` key from the outgoing body. The resulting `/api/setup` call
  correctly 400'd (missing `authToken`, itself a required, separately-tested
  behavior), so no vault was ever created for that block, and the two tests
  expecting a successful login got 401 instead of 200/`{ok:true}`. No
  implementation change could satisfy both the required 400 and that broken
  hook. Root-caused with an isolated probe test (run once, then deleted —
  never shipped) rather than by guessing at the implementation. Fixed with
  the one-line, spec-preserving change `beforeEach(() => setup());`, with a
  comment explaining why the bare reference is wrong. The plan document
  (`docs/superpowers/plans/2026-08-10-samuelos-phase-1-implementation.md`)
  was corrected in the same way so the brief cannot regenerate the bug.
- Tests: `npx vitest run --project server auth` — 21 passed (kdf discovery 3,
  setup 4, login 4, session gate 6, password change 4).
- Full suite: `npx vitest run` — 118 passed (97 prior + 21 new; no
  regressions elsewhere).
- Commit: `e6724bf` (vault, sessions, login and password change)

### Review fixes

- **`/api/setup` had no origin check** (Important, plan defect — the brief's
  own reference code omitted it). A cross-origin page can trigger the setup
  POST as a simple request (`readJson` parses the body regardless of
  declared `Content-Type`, and `text/plain` triggers no CORS preflight), and
  if it lands before Samuel's own first run, the attacker permanently claims
  the sole vault row — every later legitimate setup 409s, with no recovery
  short of hand-editing D1. Fixed by adding `checkOrigin` as the first line
  of `handleSetup`, matching `handleLogin`/`handlePassword`/`handleRevokeAll`.
  Covering test asserts both halves: cross-origin setup 403s, *and* a
  subsequent same-origin setup still succeeds — proving the window actually
  closed, not just that the response code looked right.
- **CSRF gates on `/api/password` and `/api/sessions/revoke-all` were
  untested** (Important) — only `/api/login` had a cross-origin test, so an
  accidental reorder or deletion of either `checkOrigin` call would have
  passed the suite silently. Added one test per route, each asserting both
  the 403 *and* that the guarded action did not happen (password unchanged;
  session still valid).
- **Missing-`authToken` 400 on `/api/login` was untested** (Minor) — the
  equivalent check on `/api/setup` had coverage, this one didn't. Added.
- **`hashAuthToken(authToken, saltHex)` renamed to `(authToken, salt)`**
  (Minor) — the salt is `crypto.randomUUID()` (dashed UUID), not hex; the old
  parameter name lied about the format. Value unchanged, only the name.
- Left as documented, per review ruling: the TOCTOU between `getVault` and
  `createVault` in `handleSetup` (harmless — `vault.id`'s
  `PRIMARY KEY CHECK (id = 1)` turns a lost race into a 500, not a
  double-claim; single-user, first-run-only, not worth a transaction — now
  has a one-line comment saying so) and `src/db/vault.js` holding both the
  crypto helpers and DB access (cohesive — the crypto exists only for vault
  auth).
- Tests: `npx vitest run --project server auth` — 25 passed (4 new: setup
  cross-origin, login missing-authToken, password-change cross-origin,
  revoke-all cross-origin).
- Full suite: `npx vitest run` — 122 passed (118 prior + 4 new; no
  regressions elsewhere).
- Commit: `a25be19` (origin-check setup, CSRF test coverage, salt param naming)

## Task 8: Records and the sync API

- The server half of local-first sync: a dumb pipe that stores and returns
  whole `records` rows and never looks inside `body` (spec §2.3a). Exactly
  one module in the whole server is ever allowed to read inside a body, and
  it doesn't exist yet (`src/debrief.js`, Task 11).
- `shared/merge.js`: `incomingWins(incoming, stored)` — the **one** copy of
  the last-write-wins rule, imported by `src/db/records.js` now and by
  `client/core/store.js` later (Task 9), so the two bundles cannot drift.
  Newer `updated_at` wins; an exact tie goes to the **lower** `device_id`,
  so two devices converge on the same answer without talking to each other.
- `src/db/records.js`: `since(db, sinceMs, limit)` — rows with
  `updated_at > sinceMs`, ordered `(updated_at, id)`, paginated by fetching
  `limit + 1` and slicing to detect `more`. `upsertMany(db, rows)` —
  `INSERT ... ON CONFLICT DO UPDATE`, applying `incomingWins` per row against
  a batched existing-row lookup, and reporting rejected rows as
  `{ id, updated_at }` of the winner. `validateRow(row)` — checks shape only
  (`id`/`type` non-empty strings, `updated_at` finite, `device_id` string,
  `body` string); **never parses `body`**. `CHUNK = 90` bounds every
  `WHERE id IN (...)` lookup and every `db.batch()` call, because D1 binds
  at most 100 parameters per statement — local SQLite does not enforce this,
  so nothing here can be "simplified" away without silently breaking in
  production.
- `src/api/sync.js`: `handleSyncPull` (`GET /api/sync?since=&limit=`, capped
  at `MAX_LIMIT = 500`) and `handleSyncPush` (`POST /api/sync`) — both
  session-gated via `requireSession` first; the push route additionally
  origin-checks via `checkOrigin` before touching the body. Every row in the
  batch is validated in a loop **before** `upsertMany` is called, so one bad
  row 400s the whole request with nothing written — proven by a test that
  sends one valid row alongside one missing a field and confirms neither
  landed.
- Wired into `src/index.js`: `GET /api/sync` and `POST /api/sync`, exact
  path + method match, same pattern as every other route.
- Tests: `npx vitest run --project server sync` — 13 passed: session gate
  (401 on GET and on POST, as two separate tests), store-and-read-back with
  body intact, `since` exclusivity (row at the exact watermark excluded, one
  ms earlier included), tombstone round-trip (`deleted: 1`), newer write
  applied, older write rejected with `{ id, updated_at }` of the winner,
  exact-timestamp tie resolved to the lower `device_id` (incoming `dev-a`
  beats stored `dev-b`), a 250-row batch that exercises the `CHUNK`-bounded
  path end-to-end for a batch large enough to exceed D1's real
  100-parameter ceiling if sent unchunked — note this test cannot prove the
  chunking is *necessary*, only that the chunked path works, because the
  local D1 shim these tests run against does not enforce that ceiling and
  would pass just as green without `CHUNK` (see the comment on `CHUNK` in
  `src/db/records.js`), pagination (120 rows at `limit=100`: first page
  100 rows `more:true`, second page 20 rows `more:false`), 400 on a row
  missing a field with proof the valid row alongside it also didn't land,
  403 on a cross-origin POST with proof nothing was stored, and the pinning
  test for the whole task: a row whose `body` is the literal string
  `not valid json at all` round-trips through `GET /api/sync` verbatim with
  a 200 — the sync layer never parses it.
- `npx vitest run --project client merge` — 4 passed: nothing stored wins,
  newer timestamp wins, an exact tie goes to the lower `device_id`, and
  symmetry (`incomingWins(a, b)` and `incomingWins(b, a)` are never both
  true or both false for a tie).
- Full suite: `npx vitest run` — 139 passed (122 prior + 17 new; no
  regressions elsewhere).
- Commit: `1dc8ed8` (record sync with server-side LWW and D1 chunking)

### Review fixes

- **Intra-batch duplicate ids let array position beat `updated_at`**
  (Important) — `upsertMany`'s existing-row lookup (`fetchExisting`) ran
  once, before the row loop, against the pre-batch snapshot. Two rows
  sharing an `id` in the *same* `POST` body were therefore each compared
  only against that stale snapshot, never against each other: both could
  pass `incomingWins` independently, both became statements, and
  `db.batch()` applied them in array order — so for
  `[{id:"a", updated_at:200}, {id:"a", updated_at:100}]` with nothing
  previously stored, the second (older) statement silently won, and
  `rejected` stayed empty. Trusting "the client can't send duplicate ids"
  was the wrong foundation: `POST /api/sync` is session-gated but otherwise
  takes an arbitrary `rows` array, and the outbox's `keyPath: "id"`
  assumption belongs to one client design (Task 9, not yet built), not to
  this endpoint, which is the sole cross-device LWW authority. Fixed by
  folding duplicate ids down to a single winner **before** the DB lookup,
  using the same `incomingWins` rule as the DB comparison (no second copy
  of the tiebreak), and reporting each discarded batch-mate in `rejected`
  with the same `{ id, updated_at }` shape as a DB loser, so the client
  drops those outbox entries too. Change stayed local to `upsertMany`.
  Verified the fix is load-bearing, not tautological: reverted it, confirmed
  the two most diagnostic new tests failed for the right reason (`100` won
  instead of `200`; `applied: 2` instead of `1`), then restored it.
  Covering tests (`tests/server/sync.test.js`, `intra-batch duplicate ids`):
  older-last-in-batch persists the newer value (the exact bug shape),
  older-first also persists the newer value (proves order-independence),
  an exact tie between two batch-mates resolves to the lower `device_id`
  consistent with the DB path, and the discarded batch-mate appears in
  `rejected`.
- **`limit=0` silently became `200`** (Minor) — `Number(...) || 200` can't
  distinguish an absent `limit` param from an explicit `limit=0`, since `0`
  is falsy either way. Fixed by checking `searchParams.get("limit") === null`
  first (absent → default `200`) before falling back to `Number.isFinite`
  on a present value (invalid/non-numeric → default `200`; valid → clamp to
  `>= 0`). Covering test: `limit=0` now returns zero rows with `more: true`.
- **Contradictory D1-parameter-cap wording** (Minor) — the original prose
  here and in the task report both said local SQLite doesn't enforce the
  100-parameter cap *and* that the 250-row test "proves" `CHUNK` fires,
  which can't both be true. Corrected above: the 250-row test proves the
  chunked path works end-to-end, not that chunking is necessary — the local
  D1 shim accepts over-limit statements silently, so that test would stay
  green with `CHUNK` deleted. Strengthened the comment on `CHUNK` in
  `src/db/records.js` to say this plainly (a green suite is not evidence
  `CHUNK` is safe to remove) and softened the 250-row test's title/added a
  comment in `tests/server/sync.test.js` making the same distinction, so a
  future reader can't rely on either as proof the cap is real.
- Tests: `npx vitest run --project server sync` — 18 passed (13 prior + 5
  new: 4 intra-batch duplicate-id cases, 1 `limit=0` case).
- Full suite: `npx vitest run` — 144 passed (139 prior + 5 new; no
  regressions elsewhere).
- Commit: `34c5ff8` (fold intra-batch duplicate ids in sync, honor limit=0,
  fix D1-cap wording)

## Task 9: Client store and outbox

- The client half of the sync built server-side in Task 8: IndexedDB is the
  source of truth in the browser. Every mutation writes locally and
  instantly, then queues into a durable outbox for Task 10's sync engine to
  drain to the server.
- `client/core/idb.js`: a thin promise wrapper over IndexedDB. `openDb(name)`
  creates three object stores on first open -- `records` (keyPath `id`),
  `outbox` (keyPath `id`), `meta` (keyPath `k`). `get`, `put`, `del`, `all`,
  `clear` each wrap a single-request transaction, resolving on
  `tx.oncomplete` when the underlying `IDBRequest` (e.g. `clear`) carries no
  result to hand back.
- `client/core/store.js`: `createStore({ db, deviceId, now })` returns
  `{ list, get, put, remove, applyRemote, outbox, clearOutbox, meta, setMeta }`.
  Imports `incomingWins` from `shared/merge.js` rather than re-deriving the
  LWW rule -- it is shared with the server precisely so the two cannot drift.
  `body` is `JSON.stringify`'d going into the outbox and `JSON.parse`'d
  coming out of `applyRemote`; there is no encryption layer (Task 6 removed
  it) and no `dek` parameter.
  - `put`/`remove` both write to `records` and queue into `outbox` in the
    same call, keyed by row id so a second write before the outbox drains
    overwrites the first queued entry rather than appending.
  - `remove` writes a **tombstone** (`deleted: 1`), not a hard delete -- a
    hard delete cannot propagate; the other device would just re-add the row
    on its next pull. The row stays in `records` and is excluded from `get`
    and `list` by checking `deleted`.
  - `applyRemote(rows)` applies a pulled batch through `incomingWins` per
    row (newer `updated_at` wins; an exact tie goes to the lower
    `device_id`) and **does not queue what it just applied** -- re-queueing
    an incoming row would make every pull generate a push and two devices
    would ping-pong forever.
  - `applyRemote` isolates a malformed `body`: if `JSON.parse` throws for one
    row in the batch, that record is stored with `damaged: true` and an
    empty body instead of the loop throwing, so one corrupt row can never
    blank the rest of the dashboard. Deleted wire rows skip the parse
    entirely (a tombstone carries no meaningful body).
- Tests: `npx vitest run --project client store` -- 14 passed.
  - Local reads/writes (3): put/get round trip, `list(type)` filters by
    type, tombstoned records excluded from both `get` and `list`.
  - Outbox on write (2): every `put` queues an entry, and that entry's
    `body` is a JSON string (`typeof === "string"`, round-trips via
    `JSON.parse`) -- not the object passed to `put`.
  - `remove()` (1): writes a tombstone (row still present in `records` with
    `deleted: 1`, not deleted) and queues it.
  - `clearOutbox()` (1): drains only the named ids, leaving the rest queued.
  - `applyRemote()` (6): inserts a new remote row; a newer remote row
    overwrites a local one; an older remote row does not; a remote
    tombstone marks the local row deleted; applying a batch leaves the
    outbox empty (no re-queue); a batch with one malformed body (`"{{{"`)
    lands the good row untouched while the bad row is marked
    `damaged: true`, and the call does not throw.
  - `meta()` (1): round-trips a value via `setMeta`/`meta`, returns
    `undefined` for a key that was never set.
- Full suite: `npx vitest run` -- 158 passed (144 prior + 14 new; no
  regressions elsewhere).
- Commit: `8d018e7` (local-first store with durable outbox)

## Task 10: The sync engine

- `client/core/sync.js`: reconciles IndexedDB with the server. Consumes the
  Task 9 store's `outbox`/`clearOutbox`/`applyRemote`/`meta`/`setMeta` and the
  Task 8 `GET`/`POST /api/sync` contract. Single export: `createSync({ store,
  fetchImpl, onStatus, batchSize })` → `{ push, pull, runOnce, start, stop }`
  -- nothing else on the returned object.
  - `push()`: reads the whole outbox, chunks it into `batchSize`-row `POST
    /api/sync` requests (sequential, not parallel), and clears each batch's
    ids from the outbox once its request succeeds. It clears **applied and
    rejected ids alike** -- a rejection means the server already holds a
    newer version, so retrying that row can only lose again. It clears
    strictly by request success (`res.ok`), never by inspecting which ids
    the server listed as applied vs. rejected, so a rejected id is cleared
    by the same code path as an applied one, not a special case bolted on.
    A thrown request (network drop, non-2xx) propagates and leaves that and
    every later batch's rows queued for the next attempt. An empty outbox
    never touches the network.
  - `pull()`: reads the cursor from `store.meta("cursor")`, defaulting to 0
    on a first run, and pages `GET /api/sync?since=&limit=` until the server
    reports `more: false`. The cursor advances **only on a non-empty page**
    (`body.rows.length > 0`), to the last row's `updated_at`; an empty page
    -- even one a server incorrectly marks `more: true` -- neither advances
    the cursor nor keeps looping, so a bug on the server side can't hang the
    client or silently skip rows.
  - `runOnce()`: `push()` then `pull()`, reporting status via `onStatus`.
    Guarded by a `running` flag so a second call while one is in flight is a
    no-op rather than a race -- covered by a direct test (see below), not
    just code inspection. Catches `push`/`pull` failures once at this level:
    a thrown `TypeError` (what `fetch` throws when the network is gone,
    e.g. offline or DNS failure) maps to `"offline"`; anything else (a
    thrown `Error` from a non-2xx response, or any other failure) maps to
    `"error"`. Conflating the two would show "error" for a subway tunnel,
    which is a lie the owner would learn to ignore.
  - `start(intervalMs)`: stops any existing timer, starts a new
    `setInterval(runOnce, intervalMs)`, and **returns the first `runOnce()`
    call** rather than only scheduling future ones -- so a caller awaiting
    `start()` observes the outcome of the immediate first sync, not just a
    timer handle. `stop()` clears the interval.
- Tests: `npx vitest run --project client sync` -- 14 passed. Real
  `createStore` + `fake-indexeddb` throughout (same pattern as
  `store.test.js`); only `fetchImpl` is faked, via a `vi.fn()` keyed on
  `"METHOD /path"` (query string stripped from the key since pull's cursor
  varies it call to call; pagination and offline/error routes use a
  function route instead of a fixed response).
  - push (5): sends the outbox and clears what the server applied, verified
    against the captured request body, not just outbox-emptiness; clears a
    rejected row too (queues "keep" and "lose", server reports "lose"
    rejected, both gone from the outbox after); a thrown request leaves the
    outbox exactly as it was; an empty outbox never calls `fetchImpl`; 250
    queued rows chunk into three `batchSize: 100` requests (`[100, 100,
    50]` row counts asserted per request), outbox empty after.
  - pull (4): cursor advances to the newest row seen; pagination is
    followed across two pages until `more: false`, with both pages' rows
    landing via `applyRemote` and the cursor ending at the last page's last
    row; a first run with no stored cursor requests `since=0`; an empty
    page (deliberately paired with a server-side `more: true` to prove the
    empty-page guard wins) leaves a preset cursor untouched and does not
    loop.
  - status (3): a thrown `TypeError` reports `"offline"`, never `"error"`;
    a 500 reports `"error"`; a clean empty-page round trip ends `"idle"`.
    Each asserts the full `onStatus` call sequence (`["syncing", ...]`), not
    just the final value.
  - Two additional tests beyond the brief's twelve, added to give the
    self-review checklist's concurrency and `start()` claims real evidence
    instead of an eyeballed read of the code: a second `runOnce()` fired
    while the first is still awaiting a gated `fetchImpl` is a no-op (one
    `fetchImpl` call, one `"syncing"`→`"idle"` cycle, not two); `start()`'s
    return value is a `Promise` whose resolution reflects the completed
    first run.
- Full suite: `npx vitest run` -- 172 passed (158 prior + 14 new; no
  regressions elsewhere).
- Commit: `fa84321` (sync engine with pagination, chunked push and honest
  offline status)

## Task 11: The server-side debrief composer

- `src/debrief.js`: composes the text of the 9 AM notification -- "3 overdue
  · 2 due today · 4 habits left" -- that Task 18 will send and Task 19's
  service worker will display. **The single documented exception to "`body`
  is opaque to the server"** (spec §2.3a): a header comment says so, and
  every `JSON.parse` of a record body lives inside this one file. Verified:
  `JSON.parse` appears in `src/` in exactly two places -- here, and
  `src/lib/http.js` (which parses the request envelope, not a body).
- Single export: `composeDebrief(db, { now, timezone, dayBoundary })`. Does
  not reimplement any sectioning/streak/date logic server-side -- imports
  `sectionTasks` from `client/core/sort-tasks.js`, `isComplete`/`isPaused`
  from `client/core/streak.js`, and `todayCivil` from `client/core/civil.js`
  verbatim, so the notification can never disagree with what the dashboard
  shows. esbuild's `build:worker` step bundles these into the Worker; the
  Workers test pool resolves the same relative imports directly, exactly as
  `src/db/records.js` already does for `shared/merge.js` (Task 8).
  - Private `loadByType(db, type)` helper: `SELECT id, body FROM records
    WHERE type = ? AND deleted = 0`, then `JSON.parse`s each row's body,
    attaching `id: row.id`. A row whose body fails to parse is `console`-free
    dropped in a `try/catch` -- one malformed record must not silently kill
    the morning push for every other row.
  - `today` is computed fresh from `{ now, timezone, dayBoundary }` on every
    call via `todayCivil` -- nothing is cached from a stored snapshot, so the
    same unread task correctly reclassifies from "scheduled" to "due today"
    a day later with zero data changes.
  - Habits left = not archived, `createdOn <= today`, not paused (`isPaused`
    against `habit_pause` rows for that habit or `"ALL"`), and not already
    `isComplete` for today's `habit_entry` (if any).
  - Body text: `"N overdue"`, `"N due today"`, `"N scheduled"` (today's
    scheduled-not-due items), `"N habit(s) left"` -- only non-zero parts are
    included, joined with `" · "`, and the whole string is capped at
    `MAX_BODY = 120` via `.slice`. **Returns `null` when every part is
    zero** -- Task 18 checks for `null` and sends nothing; the owner is not
    woken at 9 AM to be told there is nothing to do.
- Tests: `npx vitest run --project server debrief` -- 11 passed, matching the
  brief's enumerated behaviours one-for-one: counts overdue/due-today/habits
  outstanding, pluralises habits ("2 habits left"), computes against the
  *current* day rather than a stored snapshot (same task, same data, reads
  as "due today" one calendar day later), excludes completed tasks, excludes
  deleted (tombstoned) records, excludes archived habits, excludes paused
  habits from the outstanding count, respects the configured timezone (same
  instant, UTC vs. `Etc/GMT+12` twelve hours apart -- different civil day,
  different body), returns `null` when nothing is outstanding, survives a
  malformed record body (`"{{{"`) without throwing while the rest of the
  batch still composes, and never returns a body over 120 characters.
  - The 120-char test seeds 50 rows per category (overdue/due-today/
    scheduled/habits, two-digit counts) and asserts `body.length <= 120` as
    an invariant. It does **not** force the `.slice` to actually fire:
    `composeDebrief`'s body is built purely from counts, not titles or
    names, so with at most four parts the string is short by construction
    (even four four-digit counts land around 65 characters) -- forcing a
    genuine overflow would require a category count around 10^18, which
    obviously can't be seeded. The cap is defended structurally (`MAX_BODY`
    + `.slice`) and this test pins the invariant as a regression guard
    against the format ever growing a new, longer part.
- Full suite: `npx vitest run` -- 183 passed (172 prior + 11 new; no
  regressions elsewhere).
- Commit: `b6fd6f5` (server-side debrief composer)

### Review fix

- **`h.createdOn <= today` had zero coverage** (Important) -- every habit
  fixture in the suite used the same default `createdOn: "2020-01-01"`, so
  deleting that clause from the `habitsLeft` filter in `src/debrief.js`
  still passed all 11 tests. It is not incidental: it is the server-side
  half of a rule `streak.js` already enforces (`computeStreaks` stops a
  habit's walk-back at its own `createdOn`) -- without it, the 9 AM
  notification would count habits Samuel hasn't created yet, and nothing in
  CI would catch the regression. Fixed by adding a test that seeds a habit
  with `createdOn` one day after the test's civil "today" and asserts it is
  excluded (`composeDebrief` returns `null`). Verified the fix is
  load-bearing, not tautological: deleted the clause, confirmed the new
  test failed for the right reason (habit counted as `"1 habit left"`
  instead of the call returning `null`; the other 11 tests stayed green,
  proving the new test is the only one this clause guards), then restored
  it.
- Tests: `npx vitest run --project server debrief` -- 12 passed (11 prior +
  1 new).
- Full suite: `npx vitest run` -- 184 passed (183 prior + 1 new; no
  regressions elsewhere).
- Commit: `e0f66f2` (cover habits not yet created in debrief composer)

## Task 12: Build pipeline and app shell

- The first task that produces something the owner can look at: the chrome
  around the not-yet-built cards, and the esbuild pipeline that produces the
  three shipped bundles.
- **Font**: Space Grotesk Bold (700), self-hosted at `public/fonts/display.woff2`.
  Downloaded from Google Fonts' `css2` API (`family=Space+Grotesk:wght@700`),
  Latin subset, version **v22**:
  `https://fonts.gstatic.com/s/spacegrotesk/v22/V8mQoQDjQSkFtoMM3T6r8E7mF71Q-gOoraIAEj4PVnskPMA.woff2`.
  The CSS API URL is only a build-time fetch source, never shipped -- the
  app's own CSS and HTML reference nothing but the local `/fonts/display.woff2`
  path, and the CSP has no exception for `fonts.gstatic.com`. Verified the
  downloaded file's first four bytes are the ASCII string `wOF2` (`77 6f 46
  32`) before using it, per the brief's requirement. 12,840 bytes. SIL OFL
  licensed, matching the choice already recorded in the ClaudeBrain project
  hub before this task started.
- `client/ui/shell.js`, `public/index.html`, `public/app.css` written
  verbatim from the task brief -- Console tokens, the greeting as the one
  loud element, a `--cards`-driven grid, and a disabled-by-default dock.
- `client/sw.js`: two-line stub per the brief, replaced in Task 19.
- `client/main.js` (not given verbatim -- the brief only fixed `shell.js`,
  `index.html`, `app.css`): boots straight to `renderShell` with two
  placeholder cards (`habits`, `tasks` -- ids chosen to match the real
  mounts Tasks 14/15 will swap in) and a five-tile dock (**Notes, Calendar,
  Temp Mail, Timer, Settings**, per the Canva layout sketch recorded in the
  ClaudeBrain project hub). Every tile ships `enabled: false` in this task:
  Settings is the one tile that becomes real within Phase 1 (Task 16 wires
  it), but nothing has a destination yet as of Task 12, so `onNavigate`
  would fire at a screen that doesn't exist if any tile were enabled early.
  Each placeholder card renders 24 dummy rows so the card chrome and the
  internal scroll are both visible in the screenshot, not just asserted from
  the CSS.
- `scripts/shot.mjs`: authenticated screenshot driver, adapted from
  `../Undercut/scripts/shot.mjs`'s proven pattern (POST setup, fall back to
  login on 409, extract `set-cookie`, send an `origin` header so the
  cross-origin write guard doesn't 403 it) with one SamuelOS-specific change
  -- the password never reaches the server. The script derives an
  `authToken` client-side via `deriveAuthToken` (PBKDF2) from
  `client/core/crypto.js`, imported directly since Node 24 provides
  `globalThis.crypto`. **Uses `kdfIterations: 1000`** for the setup call
  (the real client will use 600,000 -- Task 13); this vault only ever gates
  local screenshot runs, so there's no reason to pay production's PBKDF2
  cost on every invocation. A second invocation (e.g. the mobile shot after
  the desktop one) gets a 409 on `/api/setup` and falls back to `/api/login`
  after reading the real salt/iterations back from `/api/kdf`, exactly like
  production login will. Accepts a hash route (`argv[2]`) and output path
  (`argv[3]`), plus optional `--width=`/`--height=` (default 1440x900).
  `puppeteer` resolves from the parent `Websites/node_modules` by normal
  upward module resolution -- not added to `package.json`.
- **Local D1 gotcha**: `wrangler dev`'s local D1 file starts with no schema
  applied (`vitest`'s Workers-pool tests apply `schema.sql` themselves per
  run, but that's a separate in-memory instance). First `/api/setup` call
  against a fresh `wrangler dev` 500'd with `no such table: vault` until
  running `npx wrangler d1 execute samuelos-db --local --file=schema.sql`
  once. Needed again after deleting `.wrangler/state`.
- **`.gitignore` had a blanket `*.png`** that would have silently dropped
  the screenshots this and every remaining task in the plan needs to commit.
  Added `!docs/screenshots/*.png` immediately after it -- ad hoc screenshots
  elsewhere stay ignored, the intentional verification artifacts don't.
- Build: `npm run build` produces `public/_worker.js` (12.3kb),
  `public/app.js` (3.2kb), `public/sw.js` (95b). All three gitignored
  (generated, never edited directly).
- Full suite: `npx vitest run` -- 184 passed, unchanged from Task 11 (this
  task ships no unit tests -- verification is by screenshot, per the brief).
- **Screenshot verification**, both against `npx wrangler dev --port 8787`:
  - Desktop (1440x900, `docs/screenshots/shell-desktop.png`): two cards
    (Habits, Tasks) fill the width side by side, each showing its dummy rows
    clipped by the card boundary. Confirmed programmatically, not just by
    eye: `document.documentElement.scrollHeight === clientHeight ===
    window.innerHeight === 900` (no page-level scroll) while
    `.card-body.scrollHeight (997) > .card-body.clientHeight (647)` (the
    card itself does scroll). `document.fonts` reports `{family:
    "SamuelOS Display", weight: "700", status: "loaded"}`, and the
    `.greeting` element's computed `font-family` resolves to
    `"SamuelOS Display", ...` -- the font actually loaded, this isn't the
    fallback sans (letterforms are visibly Space Grotesk's, not the system
    UI font).
  - Mobile (390x844, `docs/screenshots/shell-mobile.png`): single column,
    only the Habits card visible above the fold, dock pinned at the
    viewport bottom. Confirmed programmatically that the pin holds during
    scroll, not just in the first frame: `getComputedStyle(dock).position
    === "sticky"`, and the dock's `getBoundingClientRect().bottom` stayed
    at the viewport edge (844 before scrolling, 843.5 after scrolling
    1400px) rather than scrolling away with the content.
- Both verification scripts (`scripts/_verify-tmp*.mjs`) were scratch files,
  deleted after use -- not part of the commit.
- Commit: `9ebf616` (app shell with greeting header, column grid and dock)

## Task 13: First-run setup and login

- The screen standing between a stranger with the URL and the owner's data.
  Two files: `client/core/auth.js` (network + PBKDF2 derivation, no DOM) and
  `client/ui/login.js` (the screen, no PBKDF2 details), wired into
  `client/main.js`.
- `client/core/auth.js` -- copied verbatim from the task brief, five exports:
  `checkSetup(fetchImpl)` (`GET /api/kdf`), `setupVault(password, fetchImpl)`,
  `login(password, fetchImpl)`, `changePassword(current, next, fetchImpl)`,
  `logout(fetchImpl)`, plus the private-ish `deviceId()` helper (dynamic
  `import("./idb.js")`, stores a `crypto.randomUUID()` under `meta.deviceId`
  so it survives reloads). All four network actions throw
  `new Error("wrong-password")` on a 401/403 (`postJson`'s single shared
  status check). `setupVault` generates its own 16-byte `kdfSalt` via
  `randomBytes`/`toHex` and always sends `kdfIterations: 600000`. `login`
  fetches the salt **and** iteration count fresh from `/api/kdf` on every
  call rather than hardcoding either -- the brief's two named risks (a stale
  salt or a hardcoded iteration count would both permanently 401 a correct
  password with no client-side fix short of a rebuild). `changePassword`
  never sends a `kdfSalt` at all -- only `currentAuthToken`/`newAuthToken` --
  so the server-side `kdf_salt` is structurally never touched by a password
  change; only `password_salt` rotates (`src/db/vault.js`, Task 7), which is
  why no other device is locked out by the change.
- `client/ui/login.js` -- `mountLogin(el, { onAuthenticated, fetchImpl })`.
  Calls `checkSetup(fetchImpl)` once to decide which of two forms to render:
  first-run (`setup: false` -- password + confirm, "Create vault") or login
  (`setup: true` -- password only, "Unlock", "Welcome back"). First-run
  blocks submission client-side for a password under 12 characters or a
  confirm mismatch, showing an inline `.auth-error` message without calling
  the network at all. A `wrong-password` rejection from `login()`/
  `setupVault()` shows "Wrong password." on the same still-mounted screen;
  any other rejection (e.g. `checkSetup` itself failing, or a non-2xx from
  the server) shows a generic "could not reach the server" message. Success
  calls `onAuthenticated()` and does nothing else -- `main.js` owns the
  screen swap. No inline `style="..."` attributes or `on*=""` handlers
  anywhere -- every element is styled via a class name resolved in
  `public/app.css`, every handler wired with `addEventListener` -- required
  by the CSP (`style-src 'self'`, no `unsafe-inline`).
- `public/app.css` -- new `.auth`/`.auth-panel`/`.auth-kicker`/
  `.auth-heading`/`.auth-hint`/`.auth-form`/`.auth-label`/`.auth-input`/
  `.auth-submit`/`.auth-error` rules, extending the same panel/mono-label
  visual language `.card`/`.card > h2` already established (Task 12) rather
  than inventing a second design system for one screen: same `--panel`/
  `--line` bordered box, same uppercase-tracked mono kicker/labels, the
  "SamuelOS Display" bold face for the heading (same face as the greeting),
  `--accent` for the focused input border and the submit button. No emoji,
  no pill buttons, no centered marketing-hero copy -- a small bordered panel
  is the correct, expected shape for a password gate, not a hero cliché.
- `client/main.js` wiring: every page load now starts on `mountLoginScreen()`
  rather than `renderShell()` directly. **Judgment call**: the session
  cookie is `HttpOnly` (`src/lib/session.js`), so client JS has no cheap way
  to know it is still valid without a round trip, and nothing in Task 13's
  interfaces adds a "check session" endpoint -- so this build always opens
  on the login gate and swaps to the shell only once `mountLogin`'s
  `onAuthenticated` actually fires in that page load (proven by the E2E
  check below: a page reload after a successful login re-shows "Welcome
  back", it does not silently resume the shell). An alternative -- probing
  `GET /api/sessions` (session-gated, Task 7, otherwise unused this early)
  as a "is the 90-day cookie still valid" check to skip login on a return
  visit -- was considered and deliberately not built, to avoid depending on
  an endpoint outside this task's stated interfaces; flagged as a possible
  follow-up. `apiFetch`/401-interception plumbing was drafted and then
  deliberately **not** kept: no post-login authenticated call exists
  anywhere in `main.js` yet for a 401 to occur on (Tasks 14+ add the first
  ones with the real Habits/Tasks/Settings mounts), so wiring it now would
  have been untestable, unexercised dead code. The one live case of "a 401
  returns to login without wiping local data" in this task's actual scope is
  the wrong-password path on the login form itself -- verified end to end
  below (stays on the same screen, shows an inline error, touches no
  IndexedDB store).
- Tests: `npx vitest run --project client auth` -- 9 passed, matching the
  brief's eight enumerated behaviours one-for-one plus one addition. All run
  against a real in-memory fake server (`tests/client/auth.test.js`) that
  tracks one vault row and actually verifies the PBKDF2 output via
  `deriveAuthToken` -- not canned responses -- mirroring `src/db/vault.js`'s
  401-on-login-mismatch / 403-on-wrong-current-password / 409-on-double-setup
  shape.
  - `setupVault` (2): generates a 32-hex-char (16-byte) `kdfSalt` and sends
    `kdfIterations: 600000`; never sends the raw password (asserted against
    the actual serialized `init.body` string, not a parsed/reconstructed
    object -- the brief's single most important assertion).
  - `login` (4): derives the same token as `setupVault` for the same
    password (round trip); throws `wrong-password` for an incorrect one;
    fetches the salt from `/api/kdf` rather than assuming one (a salt
    `setupVault` itself would never generate is planted directly into the
    fake vault, and the test also asserts a real `GET /api/kdf` call
    happened); uses the server's stated iteration count, not a hardcoded one
    (a vault planted with `kdfIterations: 4242` -- deliberately neither
    600000 nor a typical test constant -- still logs in successfully).
  - `changePassword` (3, one beyond the brief's eight): sends both tokens as
    64-hex-char values that differ from each other; never sends either raw
    password (checked against the serialized body of both the `/api/setup`
    and `/api/password` calls); **addition**, justified by the self-review
    checklist's explicit "password change reuses kdf_salt" requirement --
    derives both tokens against the salt `setupVault` actually received back
    from the server, asserts `passwordBody.kdfSalt` is `undefined` (no salt
    field sent at all), and proves it end to end by logging in with the new
    password afterward against the unrotated salt.
- Full suite: `npx vitest run` -- 193 passed (184 prior + 9 new; no
  regressions elsewhere).
- Build: `npm run build` still succeeds; `public/app.js` grew from 3.2kb to
  11.3kb (the new `login.js`/`auth.js`/`crypto.js` bundled in). Gitignored,
  not committed, same as every prior task.
- **Runtime verification beyond the test suite**, against
  `npx wrangler dev --port 8787` with puppeteer (three scratch scripts,
  deleted after use, same convention as Task 12's `_verify-tmp*.mjs`):
  - First-run form (`{ setup: false }` forced via request interception,
    without touching the real local D1 vault row which was already claimed
    by an earlier task's screenshot run): renders exactly two `.auth-input`
    fields, heading "First run", submit label "Create vault". Both
    client-side validation paths fired live in a real browser: a 5-character
    password produced "Password must be at least 12 characters." with no
    network call, and a 23-character password with a non-matching confirm
    produced "Passwords do not match."
  - End to end against the real dev worker (real vault, real password, no
    interception): submitting the wrong password showed "Wrong password.",
    stayed on the login screen, and `document.cookie` read back empty (the
    session cookie is `HttpOnly` -- confirms no session leaked to JS and
    none was created). Submitting the correct password mounted the real
    shell (`.greeting` present, `.auth-panel` gone, 2 `.card` elements).
    Reloading the page afterward re-showed "Welcome back" rather than
    silently resuming the shell -- the documented judgment call (no session
    probe) behaving as designed, not as an accidental bug.
- **Screenshot** (`docs/screenshots/login.png`, 1440x900): the returning-user
  login form against the local dev vault that was already set up by an
  earlier task's screenshot run -- "SamuelOS · Vault" kicker, "Welcome back"
  heading in the Space Grotesk display face, "Enter your password to
  continue." hint, a focused password field with the accent-teal focus ring,
  "Unlock" button. Captured with a small pre-auth variant of
  `scripts/shot.mjs` (`scripts/_shot-login-tmp.mjs`, deleted after use) since
  the real `shot.mjs` always authenticates first and this screenshot needed
  to show the actual gate, not the shell -- it skips the setup/login POSTs
  entirely and just navigates unauthenticated to `/`.
- Commit: `6be0fbc` (first-run setup and login)

### Review fix

- **The login gate appeared on every page load even with a valid session
  cookie** (Important, product-requirement miss) -- the owner's stated
  requirement is "password lock, but stay signed in via cookies," so the
  90-day session cookie (`src/lib/session.js`) was supposed to make repeat
  visits skip the password prompt. As first built, `main.js` always mounted
  `mountLoginScreen()` with no session check at all, so the cookie bought
  nothing -- flagged as a concern in the original submission, sent back
  before review rather than after.
- **Fix**: `client/core/auth.js` gets one new export, `checkSession
  (fetchImpl)`, which probes `GET /api/sessions` (session-gated since Task
  7, otherwise only consumed by the future Settings screen) purely as an
  "is the cookie still good" check -- `/api/kdf` carries no auth signal, and
  the cookie itself is `HttpOnly` (unreadable from JS either way, so there
  is no cheaper client-side check). Returns one of three strings, not a
  boolean:
  - `"authenticated"` (200) -- `client/main.js`'s `boot()` skips the login
    screen entirely and mounts the shell directly.
  - `"unauthenticated"` (401) -- mounts the login screen, as before.
  - `"offline"` (the fetch itself throws -- no network) -- **deliberately
    not folded into "unauthenticated."** The local-first store still holds
    the owner's data, and gating it behind a login form whose submission
    cannot possibly succeed (no network to send it over) is the wrong
    failure mode for a local-first app. `boot()` mounts the shell anyway,
    passing `offline: true` through to `renderShell` (`client/ui/shell.js`,
    new optional parameter, default `false`), which appends a small
    `.offline-banner` ("Offline · showing cached data", `--warn` colored,
    mono, inside the existing `.greeting` header) rather than a new
    root-level element -- `#root`'s `grid-template-rows: auto 1fr auto` is
    sized for exactly three direct children, so a fourth sibling would have
    silently misaligned the header/grid/dock rows; the banner lives inside
    the already-auto-sized header row instead.
  - Neither the `"offline"` nor the `"unauthenticated"` branch touches
    IndexedDB -- confirmed by code inspection (`checkSession` only calls
    `fetchImpl`) and, for the offline branch specifically, by an
    instrumented `indexedDB.open` probe during a live boot: zero calls
    recorded (see verification below).
- **The debatable branch, decided**: a thrown probe request (offline) mounts
  the shell with an indicator rather than showing the login form. The
  alternative -- treating "can't reach the server" the same as "not
  authenticated" -- would block access to data that is already sitting in
  IndexedDB for a failure the login form couldn't fix anyway (its own
  submission would hit the same network problem). Chose usability of
  already-cached local-first data over a stricter "always demand the
  password when in doubt" reading, consistent with the app's local-first
  design principle (IndexedDB is the source of truth, spec's own framing).
- Tests: `npx vitest run --project client auth` -- 12 passed (9 prior + 3
  new), added in TDD order (RED: `checkSession is not a function` against
  all three new tests; GREEN after implementing it):
  - `"authenticated"` on a 200 from `/api/sessions`, asserting the exact
    call (`fetchImpl` called with `"/api/sessions"`).
  - `"unauthenticated"` on a 401.
  - `"offline"`, not `"unauthenticated"`, when the probe throws a
    `TypeError` -- the same offline/error distinction `sync.js`'s
    `runOnce()` already draws (Task 10), applied here to the boot path.
- Full suite: `npx vitest run` -- 196 passed (193 prior + 3 new; no
  regressions elsewhere).
- Build: `npm run build` still succeeds; `public/app.js` grew from 11.3kb to
  11.9kb.
- **Runtime verification**, against `npx wrangler dev --port 8787` with
  puppeteer, three isolated browser contexts in one scratch script
  (`scripts/_verify-session-probe-tmp.mjs`, deleted after use) so cookies
  from one scenario couldn't leak into the next (an early version of the
  script reused one browser context across scenarios and produced a false
  pass on scenario 2 for exactly that reason -- caught and fixed before
  trusting the result):
  - **Authenticated** (a real session cookie obtained via `/api/login`,
    set on a fresh context): `{"hasAuthPanel":false,"hasGreeting":true,
    "hasOfflineBanner":false,"cardCount":2}` -- shell mounted directly, no
    login screen ever rendered.
  - **Unauthenticated** (fresh context, no cookie):
    `{"hasAuthPanel":true,"heading":"Welcome back"}` -- login screen shown,
    unchanged from before this fix.
  - **Offline** (fresh context, `/api/sessions` request aborted via
    Puppeteer request interception, `indexedDB.open` instrumented before
    navigation): `{"hasAuthPanel":false,"hasGreeting":true,
    "offlineBannerText":"Offline · showing cached data","cardCount":2}`
    with **zero** recorded `indexedDB.open` calls during the entire boot --
    the shell mounted, the banner showed, and local data was structurally
    untouched.
- **Screenshot**: `docs/screenshots/login.png` not re-captured -- the
  unauthenticated/no-cookie path (what the screenshot shows) is byte-for-
  byte the same code path as before this fix, confirmed by the
  "unauthenticated" runtime check above matching the screenshot's prior
  "Welcome back" state exactly.
- `wrangler dev`/`workerd` processes from both this fix and the prior
  session were left running on port 8787 (a respawning-child quirk of this
  stack outlasted individual `Stop-Process` calls); fully cleared this time
  via `taskkill /F /T` on both root process trees, confirmed by re-checking
  `Get-NetTCPConnection -LocalPort 8787` returned empty.
- Commit: `f1bdf9e` (skip the login screen when a valid session cookie
  already exists)

### Second review fix

- **The boot dispatch that actually satisfies the requirement had no
  test** (Important) -- `checkSession()` was fully covered (all three
  branches), but `client/main.js`'s `boot()` -- the code turning its answer
  into `mountShell()` vs `mountLoginScreen()`, and `shell.js`'s `offline`
  banner -- was not. An inverted comparison there (e.g. `state ===
  "authenticated"` mistakenly guarding the login branch) would show the
  password form to an already-authenticated owner, the exact bug this task
  was sent back for, and the committed suite would have stayed green
  throughout. The prior round's Puppeteer verification was real but lived
  in scratch scripts deleted after use -- evidence for me, not a
  regression guard for anyone else.
- **Fix**: extracted the decision into a pure function, `screenFor
  (sessionState)` in `client/core/auth.js`, returning `"shell"` |
  `"login"` | `"shell-offline"`. `boot()` in `main.js` now reads
  `screenFor(await checkSession(fetch))` and does nothing but mount --
  the logic worth pinning with a test lives in `screenFor`, not inline in
  a function only a DOM environment could exercise. **Deliberately did not
  add jsdom or any DOM test environment** -- this codebase's established
  pattern is pure/testable logic plus screenshot-verified views (every
  prior task), and the review explicitly called out preserving it.
  - `"authenticated"` -> `"shell"`, `"unauthenticated"` -> `"login"`,
    `"offline"` -> `"shell-offline"`.
  - **An unrecognized value defaults to `"shell-offline"`, never
    `"login"`** -- explicitly required by the review: silently gating the
    owner behind a password form on some future/unexpected state would be
    the same failure mode this whole fix exists to prevent. `"shell-
    offline"` was chosen over `"shell"` (assuming full connectivity, which
    an unknown state doesn't warrant claiming) for the same reason the
    real offline branch exists: show what's already cached locally, with a
    visible indicator, rather than asserting something unverified either
    way.
- **Minor fix, same file**: `checkSession()` previously mapped *any*
  non-ok response to `"unauthenticated"`, so a server-side 500 gated the
  owner behind a login form that couldn't succeed either -- same
  unusable-form problem as the offline case, different cause. Now only a
  literal 401 (the one status `requireSession`, `src/lib/session.js`, ever
  throws) maps to `"unauthenticated"`; every other non-ok status
  (including a 500) maps to `"offline"` -- the server being reachable but
  broken is much closer to "can't currently tell" than to "you are logged
  out."
- Tests: `npx vitest run --project client auth` -- 17 passed (12 prior + 5
  new), TDD order (RED: `screenFor is not a function` on four new tests
  plus one `AssertionError: expected 'unauthenticated' to be 'offline'` on
  the 500 case; GREEN after implementing both).
  - `checkSession` 500 -> `"offline"` (not `"unauthenticated"`).
  - `screenFor("authenticated")` -> `"shell"`.
  - `screenFor("unauthenticated")` -> `"login"`.
  - `screenFor("offline")` -> `"shell-offline"`.
  - `screenFor` on an unrecognized string and on `undefined`, both ->
    `"shell-offline"`, never `"login"`.
- Full suite: `npx vitest run` -- 201 passed (196 prior + 5 new; no
  regressions elsewhere).
- Build: `npm run build` still succeeds; `public/app.js` grew from 11.9kb
  to 12.3kb.
- **Runtime spot-check** of the one genuinely new behavior (the 500
  mapping) against `npx wrangler dev --port 8787` with Puppeteer request
  interception forcing a 500 from `/api/sessions`
  (`scripts/_verify-500-tmp.mjs`, deleted after use):
  `{"hasAuthPanel":false,"hasGreeting":true,
  "offlineBannerText":"Offline · showing cached data","cardCount":2}` --
  shell mounted with the offline indicator, login form never rendered.
  Did not re-run the authenticated/unauthenticated/offline(network-failure)
  scenarios again, since those paths are unchanged from the prior round's
  verification and are now additionally pinned by `screenFor`'s direct
  unit tests, which the previous round's scratch scripts were not.
- `wrangler dev`/`workerd` for this fix's own verification cleared via
  `taskkill /F /T` on the root process tree; confirmed empty via
  `Get-NetTCPConnection -LocalPort 8787` afterward.
- Commit: `d38c2f1` (extract testable `screenFor()` dispatch and treat a
  500 as offline)

## Task 14: The Habits card

- The top card on the owner's dashboard -- the first thing he sees each
  morning, above Tasks. He chose the strictest possible overall-streak rule
  (every non-paused habit, every day, no exceptions), so this card's headline
  number is either trusted or ignored; there is no middle ground. Two exports
  from `client/ui/habits.js`, deliberately kept apart: `createHabitsModel
  (store)` (store-backed, no DOM -- what `tests/client/habits-model.test.js`
  exercises) and `mountHabits(el, model)` (the view, no business logic).
- **All streak math is imported from `client/core/streak.js`, never
  reimplemented**: `computeStreaks`, `isComplete`, `isPaused` are the model's
  only source of streak numbers. The one place this file comes close to
  "streak logic" is the 30-day history strip `load()` builds for the grid --
  it calls `isComplete`/`isPaused` per `(habit, day)`, the same
  direct-composition pattern `src/debrief.js` already uses for "habits left"
  (Task 11). It never touches `computeStreaks`' walk-back/continuity/
  createdOn-floor machinery (`walkBack`, `MAX_LOOKBACK_DAYS`, the "today is
  exempt from breaking" rule), so it cannot disagree with the trusted streak
  number -- it only decorates it. Chose **per-habit** grids over one
  card-level aggregate grid for this reason: an aggregate day-status
  ("was every required habit complete on date X") would have meant
  reimplementing the overall closure's `required.every(...)` predicate
  outside `streak.js`, which is exactly the kind of duplication the brief's
  "do not reimplement any of it in the model" rule is aimed at. A per-habit
  strip needs only the two exported primitives, composed the same way
  `debrief.js` already does, and still satisfies the brief's literal render
  spec ("a compact 30-day completion grid").
- `createHabitsModel(store)`, backed by three record types already defined
  in `schema.sql`'s comment and the spec's §2.5 payload shapes (`habit`,
  `habit_entry`, `habit_pause`) -- store types this task is the first to
  actually use:
  - `load(today)`: one call for `mountHabits` to paint from -- the trusted
    `overall` number, and per active (non-archived) habit: `streak`, `done`,
    `value`, `paused`/`pauseReason`, and a 30-day `history` strip.
  - `isDone(id, today)`, `quantity(id, today)`: direct queries, independent
    of `load()`, so tests can call them right after a mutation without going
    through the view's snapshot shape.
  - `toggle(id, today)`: flips a checkbox habit, or a quantity habit between
    0 and its target. `setQuantity(id, today, value)`: direct value write,
    clamped to `>= 0`.
  - **One `habit_entry` per habit per day, not one per toggle**: every
    write goes to the deterministic id `entry:<habitId>:<date>` via
    `store.put`, so a repeated toggle overwrites the same row instead of
    appending. Pinned directly: toggling three times leaves exactly one
    row in `store.list("habit_entry")`.
  - `add({name, kind, target, unit}, today)`: **stamps `createdOn` from the
    caller's `today` argument, never `new Date()` inside the model** -- the
    only thing that makes "a new habit cannot retroactively break an
    existing streak" (`streak.js`'s `createdOn` floor) testable at all.
    Appends with `order = max(existing orders) + 1`. **Clamps a quantity
    habit's `target` up to `1`** -- `streak.js` documents `target >= 1` as
    an assumption it relies on and names habit creation as the place that
    must enforce it; chose clamp over reject (simpler call site, no error
    path the view would need to surface) since the brief allows either.
  - `reorder(ids)`: writes `order` to match array position for every
    named id, skipping a no-op write when a habit's order already matches
    (`habit.order === index`).
  - `pause(id, reason, from, to = null)`: always a fresh record
    (`crypto.randomUUID()`), reason and `from` stored verbatim, `to`
    defaulting to `null` for an open-ended pause.
  - `resume(id, today)`: finds the open pause (`to === null`) for that
    exact `habitId` (never an `"ALL"` pause -- resuming one habit must not
    accidentally reopen an entire-household pause) and **writes `to` on
    the same record id via `store.put`** -- it is structurally incapable
    of deleting, since nothing in this method ever calls `store.remove`.
  - `archive(id)`: sets `archived: true` via `store.put` on the same id.
    Never calls `store.remove` -- `computeStreaks` already filters
    archived habits out of both the per-habit walk and the overall
    "every habit" requirement (`client/core/streak.js`), so this alone
    drops the habit from the trusted number while the row stays in the
    store, retrievable via `store.get`.
- `mountHabits(el, model)`: overall streak as the card's headline number
  (large, `--accent` colored, "SamuelOS Display" face -- the one other loud
  element besides the greeting); the ordered habit list, each row a
  checkbox or a `-`/value/`+` stepper plus its own streak line, a `Paused —
  <reason>` badge when `habit.paused`, and its 30-day grid; an "Add habit"
  control (collapsed form: name, type select, target/unit fields that show
  only for "Quantity"); drag-to-reorder via HTML5 DnD wired entirely with
  `addEventListener` (`dragstart`/`dragover`/`drop`), computing the full
  target order from the list's live DOM order and persisting it through
  `model.reorder`. **Habit names reach the DOM through `textContent` only**
  -- verified by grep, zero `innerHTML` in the file. No inline
  `style="..."` attributes or `on*=""` handlers anywhere -- every visual
  rule lives in `public/app.css`, every handler is `addEventListener`
  (verified by grep: zero `.style.` property writes in the file either,
  unlike the placeholder cards in `client/main.js` which still use CSSOM
  property assignment for their throwaway rows).
  - **Pause/resume have no UI control on this card.** Re-read the design
    spec (§3.4) before building: "manage habit pauses" is explicitly listed
    under *Settings*, not Habits. The card only *displays* pause state (the
    badge); creating or clearing a pause is Task 16's job. `resume()` exists
    and is tested because the model's interface requires it and the "never
    deletes" invariant needs a regression guard now, not because this task's
    view calls it anywhere yet.
  - **"Today" for the view**: no `timezone`/`dayBoundary` parameter exists
    yet anywhere in this task's interfaces (Settings, Task 16, will add the
    persisted version) -- `currentToday()` calls `todayCivil(new Date(),
    Intl.DateTimeFormat().resolvedOptions().timeZone, "00:00")`, using the
    browser's own IANA zone and the same `"00:00"` default `civil.js`
    itself already uses. Recomputed on every interaction (toggle, stepper
    click, add-submit) rather than captured once at mount.
- `client/main.js`: replaced the Habits placeholder with the real card.
  Added a single lazily-created, memoized IndexedDB connection
  (`getStore()`: `openDb()` + `deviceId()` from `client/core/auth.js` +
  `createStore`) shared by the Habits card now and the Tasks card later.
  `habitsCard().mount(el)` stays synchronous (matches `shell.js`'s
  un-awaited `card.mount(body)` call) and kicks off `getStore().then(...)`
  internally, same fire-and-forget pattern `mountLoginScreen()` already
  uses for `mountLogin`.
- `public/app.css`: new `.habits*`/`.habit-*` rules extending the existing
  panel/mono-label language -- no new visual system. Small border-radii
  matching `.card`/`.auth-input` (`0.25rem`-`0.35rem`), `--ok`/`--bad`/
  `--warn` for grid-cell hit/miss/paused, `--accent` for the headline
  number and the stepper/submit hover states. No emoji, no gradients, no
  pill shapes.
  - **Bug caught before committing, not by a test**: `.habits-add-form`
    and `.habits-add-field` both use the `hidden` DOM property to
    collapse, but `.habits-add-form { display: grid; ... }` has equal CSS
    specificity to the browser's own `[hidden] { display: none }` rule and
    author styles win ties over user-agent styles regardless of source
    order -- so the add-habit form rendered permanently open in the first
    screenshot attempt. Fixed with an explicit `.habits-add-form[hidden] {
    display: none; }` override (the inner `.habits-add-field[hidden]` rule
    already had one, which is why the target/unit fields correctly stayed
    hidden while the outer form did not -- the asymmetry is what made the
    bug visible at all). Re-screenshotted after the fix; confirmed via a
    throwaway Puppeteer check afterward that the form starts hidden, opens
    on the toggle click, and closes again after a successful submit.
- Tests: `npx vitest run --project client habits-model` -- 11 passed,
  matching the brief's ten enumerated behaviours one-for-one plus one
  addition:
  - `add()` (3): `createdOn` from the caller's `today` (a date nowhere near
    the real clock, e.g. `2031-06-15`, so a `new Date()` regression would
    fail loudly); increasing `order` across three adds; **beyond the
    brief's ten** -- required by the "Four rules" section and the
    self-review checklist's explicit "target >= 1 enforced at creation" --
    `target: 0` on a quantity habit persists as `target: 1`.
  - `toggle()` (1): a checkbox habit on, then off again, via `isDone`.
  - Quantity habits (2): a partial value (`5` of `8`) records via
    `quantity()` but `isDone()` stays `false`; a value at target completes.
  - `habit_entry` (1): toggling three times leaves exactly one row, keyed
    `entry:<habitId>:<date>`.
  - `pause()`/`resume()` (2): `pause()` stores `{habitId, reason, from,
    to: null}` verbatim; `resume()` leaves the record count at `1`, the
    same record `id` as before, `to` set to the resume date, and `reason`
    unchanged -- proving it updated in place rather than deleting and
    recreating.
  - `streaks()` (1): two habits, matching entries, asserts both `overall`
    and `perHabit[id]` for each -- computed by `computeStreaks`, not by
    any arithmetic in the model.
  - `archive()` (1): archiving a second, never-completed habit raises
    `overall` from what it would have been (0) to `2`, and
    `store.get(archivedId)` still resolves with `body.archived === true`
    -- excluded from the number, not deleted from the store.
  - Additionally spot-checked outside the committed suite (not part of the
    ten, not committed as a test): `reorder([c, a, b])` on three
    freshly-added habits left `order` as `[0, 1, 2]` in the new sequence
    `[C, A, B]` -- confirms the interface method works before trusting
    drag-and-drop to call it.
- Full suite: `npx vitest run` -- 212 passed (201 prior + 11 new; no
  regressions elsewhere).
- Build: `npm run build` succeeds; `public/app.js` grew from 12.3kb to
  ~19kb (bundling `habits.js` and its `civil.js`/`streak.js` imports into
  the app bundle for the first time).
- **The mid-session-401 item carried from Task 13**: not handled by this
  task, and said so rather than claiming otherwise. Checked directly before
  writing any code: `client/core/store.js` is local-only IndexedDB and
  never calls `fetch`, and this task's own interface list (`Consumes:
  computeStreaks, isComplete, isPaused ... ; todayCivil; the store`) does
  not include `client/core/sync.js`. So wiring the Habits card adds **no**
  authenticated fetch call site -- the context note anticipating one was
  aspirational, not accurate for this task's actual scope. `client/main.js`'s
  existing comment on this (written in Task 13) has been corrected in place
  to say so plainly and to stop pointing at "Tasks 14+" as if any of them
  automatically qualify. The first real call site is whenever
  `client/core/sync.js`'s `push()`/`pull()` get wired into `boot()`, not yet
  assigned to a specific task as of this one; that site should route a 401
  back through `mountLoginScreen()`.
- **Screenshot** (`docs/screenshots/habits.png`, 1440x900): seeded three
  habits directly into the same page's IndexedDB (a throwaway,
  deleted-after-use script -- `scripts/shot.mjs` alone launches a fresh
  browser profile per run, so a separately-seeded IndexedDB would never be
  visible to it) with ~14 days of entries and one open-ended pause, built to
  produce specific, checkable numbers rather than arbitrary data:
  **Meditate** (checkbox, created 20 days ago, complete on 9 of the last 10
  days with one deliberate miss) -- streak **9**, checkbox ticked; **Water**
  (quantity, target 8 glasses, complete most days, **5/8 today**) -- streak
  **8**, stepper visibly mid-progress; **Read** (checkbox, paused 6 days ago
  for "travel", complete for a week before that) -- streak **7** (the
  pre-pause run, bridged across the ongoing pause without being inflated by
  it -- the exact "pause bridges, doesn't extend" rule `streak.js` encodes),
  `Paused — travel` badge visible, checkbox unticked. **Overall streak: 8**
  -- lower than Meditate's own 9 because Water's partial-today entry doesn't
  count *today* (tolerated, per the "today doesn't break the run" rule) but
  does cap how far the *overall* run currently reaches, while Meditate's own
  streak isn't affected by Water at all. Verified programmatically before
  saving the PNG, not just eyeballed: extracted `.habits-number`,
  `.habit-streak`, `.habit-badge`, `.habit-qty`, `.habit-checkbox.checked`,
  and grid `hit`/`miss` cell counts per row via `page.evaluate`, and all
  matched the seeded data's expected numbers exactly (overall `8`; streaks
  `9`/`8`/`7`; `"5/8 glasses"`; Read's checkbox `false` with the pause
  badge present). The card also visibly shows the 30-day grid's leading
  "before createdOn" blank cells (habits created 20 days ago, grid spans
  30) and a real mix of hit (green) / miss (red) / paused (dim amber)
  cells on every row.
- **Live interaction check beyond the automated suite** (views have no
  jsdom coverage in this codebase; verified against the real dev worker
  instead, throwaway script deleted after use, same convention as Tasks
  12/13): from a genuinely empty store (`0` habit rows), opened the
  add-habit form via the toggle button (`hidden` flips `true` ->
  `false`), submitted a checkbox habit named "Stretch" (`1` row appears,
  form collapses back to `hidden: true`), toggled its checkbox, and
  reloaded the page -- the checked state survived the reload (`true` before
  and after), proving the toggle went through IndexedDB and not just
  in-memory DOM state. Zero console errors attributable to this task's
  code; the only console output was a pre-existing, unrelated CSP
  `frame-ancestors`-via-`<meta>` notice and `manifest.webmanifest` 404s
  (Task 19's PWA manifest doesn't exist yet).
- **Not covered / not verified**: actual HTML5 drag-and-drop reordering in
  a real browser (Puppeteer's CDP-level drag simulation is unreliable
  enough that a false pass would have been worse than no attempt; the
  underlying `model.reorder()` call it makes was verified directly
  instead, see above). Mobile layout for this card specifically (Task 12's
  mobile screenshot already proved the shared `.card`/`.card-body` shell
  behaves correctly at 390px; nothing in this task's CSS changes that
  behavior, and no new mobile-specific rule was added). Pause/resume have
  no screenshot of their *creation* flow, since no UI exists for that in
  this task (Task 16, per the design spec) -- only the resulting badge is
  shown.
- `wrangler dev`/`workerd` for this task's verification runs required two
  rounds of `taskkill /F /T` (the same respawning-child quirk noted in Task
  13) -- first pass left a re-spawned `workerd.exe` and its `node.exe`
  parent still listening on `8787`; second pass against those specific PIDs
  cleared it. Confirmed empty via `netstat -ano` afterward, no
  `workerd.exe` process remaining.
- Commit: `b97dea1` (habits card with streaks, quantities, pauses and
  reordering)

### Review fix

- **The 30-day grid mis-colored a habit completed during a pause**
  (Important) -- `load()`'s per-day classifier in `client/ui/habits.js`
  checked `isPaused` before `isComplete`; `client/core/streak.js`'s own
  per-habit classify closure (`computeStreaks`' `walkBack` callback) checks
  them in the opposite order, `isComplete` first. Nothing in `buildRow`
  disables the checkbox or stepper while a habit is paused, so the owner
  can tick a habit during a pause -- and per his own stated rule for this
  feature ("if the habit completed during the pause, then increase the
  streak number"), that's supposed to be a deliberate, rewarded action.
  With the inverted order, the streak number and the checkbox both
  correctly counted that day while the grid alone painted it amber
  ("paused") instead of green ("hit") -- three parts of one card
  disagreeing about the same day.
- **Fix**: swapped the two conditions in the history loop so `isComplete`
  is checked before `isPaused`, matching `streak.js` exactly. Also
  rewrote the file-header comment, which had claimed the history strip
  "cannot disagree with the trusted streak number, only decorate it" as
  if that were true by construction -- it wasn't; this exact bug is proof
  it wasn't. The comment now names the actual mechanism that makes it
  true (matching classify order), not just the intent.
- **Test added**: `tests/client/habits-model.test.js`, `load(): 30-day
  history grid` -- seeds a habit paused across an open-ended range with
  one entry completing it on a day inside that range, and asserts that
  day's `history` status is `"hit"`, plus that a neighboring
  paused-but-not-completed day still reads `"paused"` (so the fix isn't
  "stop checking `isPaused` at all"). Verified load-bearing, not
  tautological: reverted the fix, confirmed the new test failed for the
  right reason (`expected 'paused' to be 'hit'`) while the other 11 tests
  stayed green, then restored it.
- Tests: `npx vitest run --project client habits-model` -- 12 passed (11
  prior + 1 new).
- Full suite: `npx vitest run` -- 213 passed (212 prior + 1 new; no
  regressions elsewhere).
- **Minor fix**: `client/main.js`'s `getStore().then((store) =>
  mountHabits(...))` had no `.catch()` -- an `openDb()`/`deviceId()`
  rejection became a silent unhandled promise rejection: the card simply
  never painted, nothing visible to the owner, nothing in the console he'd
  think to check. Added a `.catch()` covering the whole chain (store
  construction and `mountHabits` itself) that logs to console and renders
  a visible `.habits-error` message ("Couldn't load habits. Reload to try
  again.") in the card body. New `.habits-error` rule in `public/app.css`,
  matching `.habits-empty`'s styling with `--bad` in place of `--dim`.
- Build: `npm run build` succeeds; `public/app.js` ~35.5kb (negligible
  change from the fix).
- **Screenshot re-captured** (`docs/screenshots/habits.png`): same three
  habits and dates as before, plus one deliberate addition -- Read (the
  paused habit) now has a completion logged on day -3, squarely inside its
  6-day-and-counting "travel" pause. That changes Read's own streak from
  **7 to 8** (the mid-pause completion counts, exactly the owner's stated
  rule), while **overall stays 8** (a paused habit is excluded from the
  "every habit" requirement regardless of whether it's completed that day
  -- `streak.js`'s overall closure filters paused habits out of `required`
  entirely, so completing one doesn't change whether it filters in; only
  the per-habit walk cares). Verified programmatically before saving:
  `page.evaluate` read the actual CSS class of the day -3 grid cell
  (`habit-cell-hit`) and a neighboring paused-but-not-completed day
  (`habit-cell-paused`) directly off the DOM, confirmed both matched
  expectations, then screenshotted. Also visually confirmed by cropping
  and zooming Read's grid row: one green cell sits inside a cluster of
  amber cells, the fix visibly readable in the committed PNG itself, not
  only in the assertion.
- **Found, not touched**: `docs/superpowers/plans/2026-08-10-samuelos-
  phase-1-implementation.md` appeared modified in the working tree during
  this fix round, adding a new "Task 15A: Wire the sync engine into the
  running app" section -- not an edit made by this task. Left entirely
  untouched and unstaged; it independently confirms the report's earlier
  finding that sync wiring is out of Task 14's scope and belongs to a
  separate, now-named task.
- `wrangler dev`/`workerd` for this fix round's verification again needed
  two rounds of `taskkill /F /T` (same respawning-child quirk as the
  original task and as Task 13) -- confirmed clear via `netstat -ano`
  afterward, no `workerd.exe` remaining.
- Commit: `782d71a` (grid classifies isComplete before isPaused so a pause
  never masks a completed day)

## Task 15: The Tasks card

- The second card on the dashboard, below Habits -- the most-looked-at list
  in the app. Same split as Task 14's `habits.js`: `createTasksModel(store)`
  is store-backed but DOM-free (what `tests/client/tasks-model.test.js`
  exercises); `mountTasks(el, model)` is the view and holds no business
  logic of its own.
- **Sectioning is never re-derived.** `sectionTasks` (`client/core/
  sort-tasks.js`, Task 5) is the only place that decides which of the five
  buckets a task belongs in; the model's `sections(today)` composes it
  directly against the flattened task list, the same direct-composition
  pattern `habits.js` uses for `streak.js`. `nextOccurrence`
  (`client/core/repeat.js`, Task 3) is likewise only ever called, never
  reimplemented.
- **`completeTask(store, task, today)`**, the one piece of real logic this
  card has, copied verbatim from the brief and exported standalone (not
  folded into the model closure) so the two stay line-for-line checkable:
  a one-time task (`body.repeat` falsy) is completed by stamping
  `completedAt: Date.now()`. A repeating task is **rescheduled, not
  completed away** -- `completedAt` is written back as `null` and `due`/
  `scheduled` advance via `nextOccurrence`, each only if it was already set
  on the task (`due: body.due ? next : null`). **Anchoring is a genuine
  fork**: `anchor: "completion"` computes `nextOccurrence` from `today`
  (the plants get watered three days after you actually did it, not three
  days after whenever they were last nominally due); anything else
  (`anchor: "date"`, or no anchor at all) computes from
  `body.due || body.scheduled || today` (rent stays on the 1st even if
  paid late). **An unrecognised repeat rule** -- `nextOccurrence` returns
  `null` -- **completes the task** exactly like a one-time task, rather
  than looping forever or leaving it permanently un-completable and
  invisible to every section.
- `createTasksModel(store)`'s other methods, all against the `task` and
  `project` record shapes from spec §2.5:
  - `load()`: the full raw task list, unsectioned, unfiltered by
    completion. Not exercised by the ten pinned tests -- exists so the
    view can look up a task's current fields when opening the editor on an
    existing row, since the interface has no separate `get(id)` and
    `sections()`/`projects()` alone don't cover "give me task X as-is".
  - `add(fields)` / `update(id, fields)`: `add` stamps `completedAt: null`
    and `createdAt: Date.now()` and normalizes every optional field to
    `null` rather than `undefined`, matching the wire shape `sort-tasks.js`
    expects (`task.due`, not `task.due ?? undefined`). `update` merges
    fields onto the existing stored body via `store.get` + spread, so a
    partial edit (e.g. just `notes`) never clobbers the rest of the record.
  - `remove(id)`: `store.remove` -- a tombstone, per Task 9's contract, not
    a hard delete.
  - `addProject(name)` / `removeProject(id)`: `addProject` appends with
    `order = max(existing) + 1`, same pattern as `habits.js`'s habit
    ordering. **`removeProject` tombstones the project record only** --
    it never touches any task's `project` field. A task that pointed at a
    since-deleted project keeps carrying that (now stale) id: projects are
    labels, not containers (spec §2.5), so a task's existence and identity
    never depend on the label still existing. The view resolves an
    unresolvable project id the same as "no project" when displaying, and
    the editor keeps a stale id selectable (as "Unknown project") so
    re-saving an orphaned task without touching the project field doesn't
    silently clear it.
- `mountTasks(el, model)`: an "+ Add task" toggle **pinned to the top of the
  card** (the brief's explicit instruction -- this reverses Habits, where
  the add control sits at the bottom, because this is the list the owner
  edits most), then the five sections in order, each with a heading
  showing its live count. One form builder (`buildTaskForm`) is shared by
  add and inline edit: title, due, scheduled, a repeat kind select (days /
  weeks / monthly-on-date / yearly -- `weekdays` and `monthlyNth` need
  extra parameters, weekday list and nth-occurrence, that the brief's
  editor field list ("repeat kind + interval + anchor") doesn't call for,
  so they're left off the picker; `repeat.js` itself is untouched and
  still supports both) with interval (`n`) and anchor shown once a kind is
  picked, a project select (plus a "New project (optional)" text field
  that creates one inline via `model.addProject` on submit), and notes.
  Editing swaps a row's own `<li>` content for the same form in place;
  cancel or submit both resolve through the shared `refresh()`, which
  re-fetches `sections()`/`projects()` and repaints the whole card --
  simpler than tracking per-row state, and safe because nothing here holds
  DOM references across a refresh.
  - **Ordering within a section** (deferred from Task 5): `scheduledToday`
    is sorted by title in the view before rendering. `projects` is
    grouped by project name (unlabeled tasks first, under "No project"),
    then title within each group -- `sectionTasks` itself is untouched;
    both sorts happen in `mountTasks`, never in `sort-tasks.js`.
  - Dated tasks show their project as a chip (`.task-chip`) resolved
    against a fresh `id -> name` map built from `model.projects()` each
    refresh; undated project tasks don't repeat the chip since the
    Projects section already groups them under the project's name.
  - Completing a task is a checkbox (`.task-checkbox`, unchecked by
    default since a section only ever holds incomplete tasks) rather than
    a toggle -- there is no "uncomplete" affordance in this UI, matching
    `complete()`'s own one-directional semantics.
  - **All user text reaches the DOM through `textContent`** -- verified by
    grep, zero `innerHTML` in the file. No inline `style="..."` attributes
    or `on*=""` handlers -- verified by grep, zero `.style.` property
    writes and zero `setAttribute("style"`; every visual rule lives in
    `public/app.css`, every handler is `addEventListener`.
  - **`currentToday()`** is a second copy of `habits.js`'s function of the
    same name (browser IANA zone, `"00:00"` boundary, same as `civil.js`'s
    own default) rather than an import from it -- this file stays as
    self-contained as `habits.js` is from it. Both will move to a shared
    helper once Task 16 (Settings) makes the day boundary configurable and
    there's a real reason to centralize it, same reasoning `habits.js`
    already documented for itself.
- `client/main.js`: `tasksCard()` replaces the `placeholderCard("tasks", ...)`
  stub, same shape as `habitsCard()` including its Task-14-review-fix
  rejection handling (`getStore().then(...).catch(...)`, rendering a
  `.tasks-error` message rather than leaving a silent unhandled rejection
  and a card that simply never paints). The now-unused generic
  `placeholderCard` helper was deleted entirely -- Tasks was its last
  caller.
- `public/app.css`: new `.tasks*`/`.task-*`/`.projects-group-name` rules
  extending the existing panel/mono-label language -- no new visual
  system, no emoji, no pill shapes, same small border-radii as `.habit-*`.
  `--bad` for the overdue due-date meta line, `--accent` for the repeat
  badge, otherwise `--dim`/`--line`/`--ink` throughout.
- Tests: `npx vitest run --project client tasks-model` -- 10 passed,
  matching the brief's ten enumerated behaviours one-for-one (RED first:
  `Cannot find module '../../client/ui/tasks.js'`; GREEN after
  implementing):
  - `complete()` (5): a one-time task disappears from every section
    (asserted against all five, not just the one it started in); a
    repeating task reschedules (`completedAt` stays `null`, `due` advances
    from `2026-08-10` to `2026-08-11` for `{kind:"days",n:1,anchor:"date"}`);
    a completion-anchored repeat anchors to `today` -- completed `08-10`
    with `{kind:"days",n:3}` on a task due `08-01` lands on `2026-08-13`,
    not the date-anchored `2026-08-04`, the brief's own named regression
    case; a scheduled-only task (no due) advances `scheduled` and leaves
    `due` `null`; an unrecognised rule (`{kind:"orbital-decay"}`) completes
    the task (`completedAt` a real number, not stuck at `null`).
  - `sections()` (1): one task per bucket (overdue/dueToday/scheduledToday/
    scheduled/projects), each landing in exactly the expected section.
  - Projects as labels (4): a project exists via `projects()` immediately
    after `addProject`, no task required; an undated project task stays in
    `projects`; a dated project task (`due: today`) is lifted into
    `dueToday` and is absent from `projects`; deleting a project leaves the
    task's row intact with its stale `project` id still attached, while the
    project itself no longer appears in `projects()`.
- Full suite: `npx vitest run` -- 223 passed (213 prior + 10 new; no
  regressions elsewhere).
- Build: `npm run build` succeeds; `public/app.js` 56.1kb (up from ~35.5kb,
  bundling `tasks.js` and its `sort-tasks.js`/`repeat.js` imports into the
  app bundle for the first time).
- **Screenshot** (`docs/screenshots/tasks.png`, 1440x900): seeded six tasks
  and two projects directly into the page's own IndexedDB (`scripts/
  _seed-tasks-tmp.mjs`, scratch, deleted after use -- same convention as
  Task 14's habits seed script), one per section plus the two
  project/repeat requirements folded into existing sections rather than
  added as extras: **File taxes** (due 5 days ago) -- Overdue (1);
  **Pay rent** (due today, `{kind:"monthlyDate",n:1,anchor:"date"}`) --
  Due today (1), doubling as the repeating-task proof, visible "REPEATS"
  badge; **Water plants** (scheduled today) -- Scheduled today (1);
  **Renew website hosting** (due in 10 days, project "Website") --
  Scheduled (1), doubling as the dated-project-task proof, visible
  "WEBSITE" chip next to the due date; **Fix the fence** (project "Home",
  undated) and **Clean the garage** (no project, undated) -- Projects (2),
  grouped under "Home" and "No project" respectively. Verified
  programmatically before saving, not just eyeballed: `page.evaluate`
  extracted each section heading's text and count
  (`["Overdue (1)","Due today (1)","Scheduled today (1)","Scheduled (1)",
  "Projects (2)"]`), a `.task-row` count of `6`, exactly one
  `.task-repeat-badge`, one `.task-chip` reading `"Website"`, and both
  group labels (`"No project"`, `"Home"`) -- all matching the seed data
  exactly. The rendered PNG shows all five section headings with non-zero
  counts, the red "OVERDUE ·" meta line on File taxes, the teal "REPEATS"
  badge on Pay rent, the "WEBSITE" chip on Renew website hosting, and the
  Projects section's two named groups -- not three empty sections, per the
  brief's explicit bar for what the screenshot has to prove.
- **Not covered / not verified**: live interaction in a real browser beyond
  the seed script's read-only proof (add/edit/delete/complete were not
  clicked through Puppeteer this round -- the ten model tests are the
  behavioral proof for `complete()`'s logic, and the view has no business
  logic of its own to verify beyond "does it render what the model
  returns," which the screenshot's DOM assertions cover). Drag-to-reorder
  does not apply to this card (not in the brief). Mobile layout
  specifically for Tasks (Task 12's mobile screenshot already covers the
  shared `.card`/`.card-body` shell at 390px; nothing here changes that
  behavior).
- `wrangler dev`/`workerd`: the respawning-child quirk noted in every prior
  task hit again -- a plain `Stop-Process -Force` on the `workerd`
  processes left two freshly respawned ones within two seconds. Traced the
  actual parent chain with `Get-CimInstance Win32_Process` (`npx` ->
  `wrangler` bin -> the real dev-server `node` process -> `workerd`) and
  `taskkill /F /T` on the top-level `npx` PID took the whole tree down in
  one pass. Confirmed clear via `Get-Process workerd` and
  `Get-NetTCPConnection -LocalPort 8787`, both empty afterward.
- Commit: `cf66932` (tasks card with five sections, repeats and project
  labels)

### Review fix

Two Important findings, one disclosed at submission with a stated scope
decision, the other a sharper consequence of it the reviewer found.

- **Only four of spec §3.3's six repeat kinds were reachable from the
  editor's picker** (Important) -- `REPEAT_KINDS` offered `days`/`weeks`/
  `monthlyDate`/`yearly`; `weekdays` and `monthlyNth` were missing. The
  original submission's stated reasoning ("the brief's field list didn't
  call for the extra parameters") was the wrong authority to defer to --
  spec §3.3 line 327 enumerates the vocabulary explicitly ("every N days,
  specific weekdays, every N weeks, monthly on a date, monthly on the nth
  weekday, yearly"), and the task instructions are explicit that the spec
  governs where the brief's condensation and the spec diverge. The cost of
  leaving it: `repeat.js` (Task 3) implements all six, including a
  `monthlyNth` search that took two review-fix rounds to get right (one of
  them a regression where a search-bound change would have made a
  once-yearly "5th Tuesday" rule silently stop repeating forever) -- all of
  that work was unreachable from the product. The owner runs a cubing club
  that meets on a recurring weekday (a real "2nd Tuesday of the month"
  case), which is what made this concrete rather than academic.
- **Editing an existing `weekdays`/`monthlyNth` task silently destroyed its
  repeat rule** (Important, the sharper consequence) -- `repeatSelect.value
  = initial.repeat?.kind` had no matching `<option>` for either kind, so
  the select resolved to `""` (a real DOM behavior: assigning `.value` to
  an absent option value is a silent no-op, not an error), and the submit
  handler treated an empty kind as "no repeat." Opening the editor on such
  a task and hitting Save with zero changes wrote `repeat: null`. Nothing
  in Phase 1 creates a task of either kind yet, but Task 17 (backup import)
  and Task 15A (cross-device sync) both land soon and either can introduce
  one -- silent data destruction on a no-op save is exactly the kind of bug
  that surfaces months later against a real repeat rule the owner actually
  relies on.
- **Fix, contained to `client/ui/tasks.js`'s `buildTaskForm`**:
  - `REPEAT_KINDS` now lists all six kinds, ordered to match spec §3.3's
    vocabulary sentence verbatim.
  - Two new pure, exported functions are the single source of truth for
    both directions: `repeatFormValues(repeat)` computes the exact field
    values the form should initialize to from a stored rule;
    `repeatFromFormValues(values)` computes the exact rule object the
    submit handler persists from the current field values.
    `buildTaskForm`'s initialization code and its submit handler call
    these and nothing else, so the DOM code and the tested code cannot
    drift apart the way they did before this fix.
  - New controls: seven weekday checkboxes (`.tasks-add-weekdays` /
    `.tasks-add-weekday-option`) producing `rule.weekdays: [...]` for
    `weekdays`; an "Occurrence" select (1st-5th) plus a single "Weekday"
    select for `monthlyNth` -- deliberately one weekday, not a checkbox
    group, because `repeat.js:59` only ever reads `weekdays[0]`, and
    letting a user pick several with the rest silently ignored would be
    its own small version of the same bug class. Each control group's
    `hidden` is toggled by `updateRepeatVisibility()`, keyed off the
    selected kind.
  - **Bug caught while wiring the new fields, not by a test**: toggling
    `.hidden` on individual `.tasks-add-field` elements (the new `nField`/
    `weekdaysField`/`nthField`/`weekdayField` visibility toggling) silently
    did nothing, because `.tasks-add-field { display: grid }` and the
    browser's own `[hidden] { display: none }` are equal specificity and
    author styles win regardless of source order -- the exact bug Task 14
    hit and fixed for `.habits-add-field`, just not yet fixed for this
    card's own field class since nothing had toggled an individual
    `.tasks-add-field` before now (only the outer `.tasks-add-repeat-detail`
    wrapper, which already had its own override). Added
    `.tasks-add-field[hidden] { display: none; }`.
  - `load()` is now wired into the edit flow (`buildRow`'s edit button
    calls `model.load()` + `model.projects()` and looks up the task by id
    from the fresh list, rather than reusing the closed-over `task` from
    the last `refresh()`) so its comment's claim -- "the view uses this to
    look up a task's current fields when opening the editor" -- is now
    literally true rather than aspirational. Kept rather than deleted: the
    brief's interface list names `load()` as part of what
    `createTasksModel` produces, and that's the specification.
  - `.task-action` (Edit/Delete) grew from `font-size: 0.62rem;
    padding: 0.2rem 0.45rem` to `font-size: 0.68rem; padding: 0.5rem 0.7rem;
    min-height: 2.25rem; min-width: 3.5rem` -- a clearer touch target on
    the card's primary controls, no stated numeric constraint to hit, just
    made them tappable. Visible in the re-captured screenshot below.
  - **Deferred, not changed, per explicit instruction**: the two-button
    (Edit/Delete) row chrome stays as-is. A single overflow control might
    read calmer on mobile, but that's the owner's call on his own
    daily-driver interface, being raised with him separately rather than
    decided here.
- Tests: `npx vitest run --project client tasks-model` -- 16 passed (10
  prior + 6 new). Verified load-bearing before trusting them, not just
  written and left green: reverted `REPEAT_KINDS` to the pre-fix four-kind
  list and `repeatFromFormValues` to its pre-fix generic-only branch,
  reran, and confirmed exactly the 4 tests tied to the fix failed for the
  right reason (`weekdays` round-trip: expected `weekdays:[1,3,5]`, got
  `n:1` instead; `monthlyNth` weekday-collapse test: expected `[4]`, got
  `undefined`), the other 12 stayed green, then restored the fix.
  - "every repeat kind spec §3.3 names is reachable from the picker": a
    structural guard against this exact regression class recurring --
    diffs `REPEAT_KINDS`' non-empty values against the spec's six kinds.
  - "a monthlyNth rule survives populate-then-submit with no changes": the
    reviewer's specifically requested case -- a `{kind:"monthlyNth", n:1,
    nth:2, weekdays:[2], anchor:"date"}` rule ("2nd Tuesday") round-trips
    through `repeatFormValues` then `repeatFromFormValues` unchanged.
  - "a weekdays rule survives populate-then-submit with no changes": same
    round trip for `{kind:"weekdays", weekdays:[1,3,5], anchor:"completion"}`.
  - "a days/weeks/monthlyDate/yearly rule still survives the same round
    trip": regression guard that the four previously-working kinds didn't
    break while adding the two new ones.
  - "monthlyNth's weekday select expresses exactly one weekday, matching
    repeat.js reading only weekdays[0]": a rule with three weekdays
    collapses to the first on populate and stays collapsed to one on
    submit -- no silent multiplication or silent loss.
  - `load()` (1, beyond the review's ask): confirms it returns the full
    raw task list including a freshly-added task's title, now that it has
    a real call site.
- Full suite: `npx vitest run` -- 229 passed (223 prior + 6 new; no
  regressions elsewhere).
- Build: `npm run build` succeeds; `public/app.js` 59.8kb (up from 56.1kb).
- **Screenshot re-captured** (`docs/screenshots/tasks.png`, 1440x1300 --
  taller than the original 1440x900 because this capture's seed data adds
  a 7th task and, at shorter heights, the Projects section's second group
  scrolled below the fold inside the card's internal scroll, defeating the
  point of a screenshot meant to prove every section visible): same six
  tasks as the original capture, plus **Cubing club meetup** (due today,
  `{kind:"monthlyNth", n:1, nth:2, weekdays:[2], anchor:"date"}` -- "2nd
  Tuesday of every month") -- the newly-reachable kind this re-capture
  exists to prove, visible "REPEATS" badge alongside Pay rent's. Due today
  now shows `(2)`. Verified two ways before saving, not just eyeballed:
  (1) the same DOM-assertion proof as the original capture, updated --
  `rowCount: 7`, `repeatBadges: 2`, section headings
  `["Overdue (1)","Due today (2)","Scheduled today (1)","Scheduled (1)",
  "Projects (2)"]`; (2) a live end-to-end check of the actual bug this
  fix closes -- the seed script clicked "Edit" on Cubing club meetup in
  the real running app and read the opened editor's own DOM back:
  `repeatKindValue: "monthlyNth"` (pre-fix this would have resolved to
  `""`, the exact silent-drop the review found) and
  `repeatKindVisibleOptions` listing all seven picker options including
  `"monthlyNth"`. The rendered PNG shows both repeat badges, the enlarged
  Edit/Delete buttons, the "WEBSITE" chip, and both Projects groups ("No
  project" / "Home") fully visible, not scrolled off.
- `wrangler dev`/`workerd`: same respawning-child quirk as every prior
  round -- traced the parent chain (`Get-CimInstance Win32_Process`,
  `npx` -> `wrangler` bin -> dev-server `node` -> `workerd`) and
  `taskkill /F /T` on the top-level `npx` PID cleared the whole tree in one
  pass. Confirmed empty via `Get-Process workerd` and
  `Get-NetTCPConnection -LocalPort 8787` afterward.
- Commit: `3c375ff` (make all six repeat kinds reachable and stop editing
  from dropping them)

### Review fix (round 2)

Round 1 fixed the reachability/silent-drop bugs but introduced one new
Important gap in the same failure family: the "Specific weekdays" picker
now existed and worked for a *populated* selection, but nothing stopped
saving it with **zero** days checked.

- **Finding**: `repeatFromFormValues` built `weekdays` from whatever
  checkboxes happened to be checked, with no minimum-selection guard, and
  nothing in `buildTaskForm` validated the group before submit. Picking
  "Specific weekdays," checking nothing, and saving produced
  `{ kind: "weekdays", weekdays: [] }`. `repeat.js:47` returns `null` for
  an empty `weekdays` array, and `completeTask` treats a `null` next
  occurrence as "complete it, do not reschedule" -- so the *next* time that
  task was checked off, it would silently stop being a repeating task
  forever, with no error or warning at either the save or the completion
  step. Verified this was real, not hypothetical, before fixing: traced
  the exact call chain (`repeatFromFormValues` → stored `repeat` →
  `nextOccurrence` → `completeTask`'s `if (!next)` branch) rather than
  taking the report at face value.
- **Fix, two layers, matching the instruction's explicit "block, don't
  default" requirement**:
  1. `repeatFromFormValues` now throws a new exported `RepeatValidationError`
     when `kind === "weekdays"` and the resulting array is empty, instead
     of returning the empty-array shape. A default (e.g. "today's weekday")
     was explicitly ruled out by the instruction -- it would hand the owner
     a repeat rule he never specified, a different kind of surprise than
     the one being fixed.
  2. `buildTaskForm`'s submit handler now calls `repeatFromFormValues`
     first, synchronously, **before** any side-effecting work (creating a
     new project via the "New project" field, or calling `onDone`/
     `model.add`/`model.update`). Catching `RepeatValidationError` there
     writes its message into a new `.tasks-add-error` `<p>` next to the
     weekday checkbox group (`weekdaysError`, hidden by default) and
     `return`s -- nothing else in the form is touched, cleared, or reset.
     The error clears itself the moment any checkbox changes or the repeat
     kind changes away from `weekdays` (`weekdaysWrap`'s own `change`
     listener; `updateRepeatVisibility`). **Deliberately not a native
     `required` on any one checkbox** -- a checkbox group's `required` only
     demands that *that specific* box be checked, which isn't the
     constraint (any one of the seven satisfies it); the instruction called
     this out explicitly and it was verified against how HTML's `required`
     actually behaves on a checkbox before choosing the message-based
     approach instead.
  3. **Structural backstop**, independent of the view: `client/ui/tasks.js`
     adds `assertValidRepeat(repeat)`, called from both `createTasksModel`'s
     `add(fields)` and `update(id, fields)` (only when `"repeat" in
     fields`, so a partial update that doesn't touch `repeat` is
     untouched). It throws the same `RepeatValidationError` for the same
     empty-`weekdays` shape, so no caller -- the editor, a direct test, a
     future backup-import or sync-apply path -- can persist it, not just
     the one the form happens to block. Scoped narrowly to this one shape,
     not repeat rules generally: it is the one shape that turns into the
     silent-forever failure via `nextOccurrence` returning `null`; every
     other kind's `n`/`nth` is already normalized to a safe value at the
     `repeat.js` engine layer itself.
- **Checked the same failure class across the other five kinds, as
  instructed, and found no equivalent gap**: `nth`/`weekday` for
  `monthlyNth` are native `<select>` elements, which always carry a
  selected value (the re-reviewer independently confirmed this in round
  1). For `n` (`days`/`weeks`/`monthlyDate`/`yearly`/`monthlyNth`):
  `repeatFromFormValues`'s existing `Math.max(1, Math.trunc(Number(values.n))
  || 1)` already clamps the *persisted* value to `>= 1` for every input
  tried (`"0"` → `1`, `"-3"` → `1`, `""` → `1`, `"abc"` → `1`, `"3.7"` →
  `3`) -- verified by hand-tracing each case through the expression, not
  assumed. `repeat.js:36` normalizes again independently at read time
  (`Number(rule.n) > 0 ? Number(rule.n) : 1`), so even a value that
  bypassed the form's own clamp (e.g. a direct `model.add()` call, same
  hypothetical class as the `weekdays` backstop above) could never crash
  or silently strand a task the way an empty `weekdays` array does --
  `nextOccurrence` always returns a real date for these five kinds
  regardless of what `n` was. There is also no display anywhere in the
  card that renders a live "every N days" string derived from the input's
  in-progress value -- the row shows only a static "Repeats" badge, no
  interval wording -- so there is no place for a mid-typing "0" to appear
  as a claim about what will actually happen. **No code change made for
  `n`** across any of the five kinds; this was a check, not a fix, per the
  instruction's own framing ("say what you found and whether you changed
  anything").
- Tests: `npx vitest run --project client tasks-model` -- 18 passed (16
  prior + 2 new), both requested explicitly by the instruction. Verified
  load-bearing the same revert-and-confirm way as every fix round in this
  task: reverted the empty-array throw in `repeatFromFormValues` and
  emptied out `assertValidRepeat`'s body, reran, confirmed both new tests
  failed for the right reason (`expected function to throw an error, but
  it didn't`; `promise resolved "<uuid>" instead of rejecting`), the other
  16 stayed green, then restored both.
  - `"repeatFromFormValues throws rather than producing a rule with an
    empty weekdays array"` -- the reviewer's first requested case, direct
    against the pure function.
  - `"no code path through the model can persist { kind: 'weekdays',
    weekdays: [] }"` -- the reviewer's second requested case, against the
    model boundary: `model.add()` with the invalid shape rejects and
    writes nothing (`store.list("task")` stays empty); `model.update()`
    on an existing, validly-repeating task rejects the same way **and
    leaves the task's original rule untouched**, not partially applied.
- Full suite: `npx vitest run` -- 231 passed (229 prior + 2 new; no
  regressions elsewhere).
- Build: `npm run build` succeeds; `public/app.js` 60.8kb.
- **Live verification beyond the unit tests** (scratch Puppeteer script,
  `scripts/_verify-weekdays-block-tmp.mjs`, deleted after use), against
  `npx wrangler dev --port 8787`, the real DOM, a real IndexedDB: opened
  the add-task form, typed "Take out recycling," picked "Specific
  weekdays," left all seven checkboxes unchecked, submitted. Result:
  `errorVisible: true`, `errorText: "Pick at least one day of the week."`,
  `titleValuePreserved: "Take out recycling"`, `formStillOpen: true`, and
  **zero** task rows in IndexedDB. Then checked one box and resubmitted
  without retyping anything: the task saved successfully (title appears in
  the rendered list) and the form closed normally -- confirming the block
  is not a dead end, just a gate. This is the strongest evidence in this
  fix round: not a unit test against pure functions, the actual form, in a
  real browser, against a real store.
- No screenshot re-capture -- not requested; the committed
  `docs/screenshots/tasks.png` from round 1 already shows the closed
  reachability gap and this round changed no rendered task-card content,
  only the add/edit form's validation behavior.
- `wrangler dev`/`workerd`: same respawning-child quirk, same fix -- traced
  the parent chain (`Get-CimInstance Win32_Process`) and `taskkill /F /T`
  on the top-level `npx` PID cleared the whole tree in one pass each of the
  two times `wrangler dev` was started this round (once for the earlier
  screenshot capture already committed under round 1, once for this
  round's live verification). Confirmed empty via `Get-Process workerd`
  and `Get-NetTCPConnection -LocalPort 8787` after each.
- Commit: `03901cc` (block saving a weekdays repeat rule with no day
  selected)

## Task 15A: Wire the sync engine into the running app

**Added 2026-08-11, mid-build**, after `grep -rn "createSync" client/
--include=*.js` turned up only its own definition. Task 10 built and tested
`client/core/sync.js` at twelve cases; nothing had ever called it. The app
was local-first only as far as IndexedDB -- nothing written after login ever
reached the server, which made inert every property earlier tasks defended:
the LWW tiebreak, `shared/merge.js` having exactly one implementation,
tombstones, the D1 parameter chunking, the rejected-row contract.

- **`client/main.js`**:
  - `syncStatusLabel(status)` (exported): maps `"syncing"/"idle"/"offline"/
    "error"` to `"Syncing…"/"Synced"/"Offline"/"Sync failed"`. Any other
    value -- `undefined`, a future status nobody's written yet -- gets
    `"Sync unknown"`, never `"Synced"`: telling the owner his data is safe
    when the engine is in an unanticipated state is the one wrong answer
    this function can give, same rationale as `screenFor`'s
    unrecognized-state default (Task 13).
  - `startSyncing({ sync, screen, onSessionLost })` (exported): the pure
    lifecycle decision, extracted the same way Task 13 extracted `screenFor`
    so it's testable without jsdom (none added; this file is the first
    client-project test to import `client/main.js` at all, so its former
    unconditional `document.getElementById(...)` / `boot()` calls at module
    scope had to be guarded behind `typeof document !== "undefined"` --
    otherwise importing it for `syncStatusLabel` alone would throw before a
    single test ran). Returns `null` (never calls `sync.start()`) unless
    `screen === "shell"` -- covers both "unauthenticated" (`"login"`, would
    401-loop draining an outbox nobody's logged in for) and "offline at
    boot" (`"shell-offline"`, no server to sync against, store stays
    readable regardless) with one gate. When it does start, it returns
    `{ sync, handleUnauthorized() }`: calling `handleUnauthorized()` stops
    the timer and calls `onSessionLost()`, guarded so two requests that both
    land a 401 in the same run (a push batch and a concurrent pull) can't
    double-fire it. Never touches the store -- it never has a reference to
    one.
  - `wireSync(store, shellHandle)` (private): builds a `guardedFetch` that
    inspects the raw response status for 401 and calls
    `handleUnauthorized()` -- chosen over adding an `onUnauthorized` hook to
    `client/core/sync.js` because that file isn't in this task's file list
    and its own `onStatus` can only ever say `"error"`, indistinguishable
    from a 500. Wires `createSync`'s `onStatus` to
    `shellHandle.setSyncStatus(syncStatusLabel(status))`, and registers
    `visibilitychange`/`focus` listeners that call `sync.runOnce()` on wake
    -- removed inside `onSessionLost` so a refocus after logout can't
    restart the 401 loop.
  - `enterShell(offline)` (private): shared by `boot()` (already-
    authenticated page load) and the login screen's `onAuthenticated` (a
    fresh login) -- both mean "show the shell," only the online case also
    means "start sync." `getStore().then(wireSync).catch(...)` mirrors the
    Task 14 review-fix rejection-handling shape already used by
    `habitsCard()`/`tasksCard()`, so a failure to open the store surfaces as
    `"Sync failed"` instead of a silent hang claiming `"Syncing…"` forever.
- **`client/ui/shell.js`**: `renderShell` takes a new `syncStatus` param and
  now returns `{ setSyncStatus(text) }`. Reuses the existing
  `.offline-banner` class verbatim for the sync-status line rather than
  inventing a second style, per the brief -- the two never render together,
  since `offline` only ever comes from `screenFor`'s `"shell-offline"`
  branch, which never starts sync. `public/app.css` needed no changes as a
  result.
- **401 handling, the choice**: inspecting the raw fetch response status in
  `client/main.js`'s `guardedFetch`, not adding an `onUnauthorized` hook to
  `createSync`. `client/core/sync.js` is unmodified -- exactly as Task 10
  left it.
- Tests: `npx vitest run --project client boot-sync` -- 8 passed.
  - RED confirmed by `git stash push --keep-index -- client/main.js
    client/ui/shell.js` (test file left in place, untracked) then rerunning:
    failed with `ReferenceError: document is not defined` at the old
    unconditional `const root = document.getElementById("root")`, popped
    the stash back for GREEN.
  - `syncStatusLabel` (2): names each of the four statuses; an unrecognised
    status (`"wat"`, `undefined`) is never `"Synced"`.
  - `startSyncing` (6, using a fake `{ start, stop, runOnce }` sync -- same
    separation `screenFor`'s tests use): starts when authenticated; does
    NOT start when unauthenticated; does NOT start when offline at boot; a
    401 (`lifecycle.handleUnauthorized()`, simulating what `guardedFetch`
    calls) stops the timer and calls `onSessionLost`; a second 401 doesn't
    double-fire `onSessionLost`; a 401 does not touch IndexedDB -- a real
    store (fake-indexeddb) with one row is unaffected, `list()` returns the
    same row before and after.
- Full suite: `npx vitest run` -- 239 passed (231 prior + 8 new).
- Build: `npm run build` succeeds; `public/app.js` 66.1kb (up from 60.8kb).
- **Step 5, the end-to-end proof**: `scripts/verify-sync.mjs` (committed).
  Two separate IndexedDB databases (`fake-indexeddb/auto`, same isolation
  pattern `tests/client/sync.test.js` already uses between test cases, used
  twice in one process instead of once), two distinct `deviceId`s, two real
  `/api/login` sessions against one running `npx wrangler dev`. Device A
  writes a habit and pushes it; device B pulls and is asserted to have
  received it (title and body verified, not just presence); device B then
  edits the same record and pushes; device A pulls and is asserted to see
  the edit -- proving the reverse direction and exercising the actual
  last-write-wins path (`shared/merge.js`'s `incomingWins`, the same
  function both `client/core/store.js#applyRemote` and
  `src/db/records.js#upsertMany` consume) rather than just "a new record
  replicates once." Default password matches `scripts/shot.mjs`'s exactly
  (`screenshot-password-1234`) since local `wrangler dev` D1 state
  (`.wrangler/state`) persists across script runs -- there is one vault per
  machine regardless of which script claims it first; a 401 from a password
  mismatch now gets an explicit error naming the `wrangler d1 execute`
  command to reset local state. Actual output:
  ```
  verify-sync: two devices against http://127.0.0.1:8787
    authenticated device A (verify-device-a-d24cc112-...) and device B (verify-device-b-76be270a-...)
    device A wrote habit 03b65ed8-5423-43cf-b45e-23ad25b822bf
    device A synced (pushed the new habit)
    device B synced (pulled)
    PASS: device B sees habit 03b65ed8-... written by device A -- body: {"name":"Two-device convergence check","createdBy":"device-a"}
    device B synced (pushed its edit)
    device A synced (pulled)
    PASS: device A sees device B's edit -- body: {"name":"Two-device convergence check (edited by B)","createdBy":"device-a"}
  verify-sync: PASS -- both directions converged through a real wrangler dev server
  ```
- **Live verification beyond the script and the unit tests**, against the
  real running app in a real browser (Browser pane, DOM read/written via
  `javascript_tool` rather than clicks, since the pane wasn't compositing
  frames for screenshots this session -- console-level interaction only,
  no visual capture taken): logged in against `wrangler dev` (same shared
  local vault/password as `verify-sync.mjs`), confirmed the shell painted
  `.offline-banner` text `"Synced"` beneath the greeting (`bannerCount: 1`,
  reusing the existing class, no second style). Added a real task through
  the Tasks card's own add form ("401 survival check ...") -- confirmed in
  IndexedDB (`recordCount: 3`, `outboxCount: 1`, the new title present).
  Then called `POST /api/logout` from the page's own `fetch` (real cookie
  jar, real Set-Cookie clear) to kill the session server-side without
  touching the app's JS state at all, and dispatched synthetic
  `visibilitychange`/`focus` events to trigger the wake listener. Result:
  the shell unmounted and the login form reappeared (`hasPasswordInput:
  true`, `hasCards: 0`, body text `"Welcome back / Enter your password to
  continue."`) -- `handleUnauthorized` fired for real, not just in a test
  double. Re-read IndexedDB immediately after: `recordCount: 3`,
  `outboxCount: 1`, task title unchanged -- byte-for-byte the same as
  before the 401, proving the "leave IndexedDB alone" requirement against
  the real store, not just the fake one in `boot-sync.test.js`.
- `wrangler dev`/`workerd`: same respawning-child quirk as every prior
  round. `Get-CimInstance Win32_Process` traced the parent chain (`npx` ->
  `wrangler` bin -> dev-server `node` -> two `workerd` processes);
  `taskkill /F /T` on the top-level `npx` PID (found via
  `ParentProcessId`/`ProcessName` filtering, not assumed) cleared all nine
  processes in the tree in one pass. Confirmed empty via `Get-Process
  workerd,wrangler` and a `curl` against `127.0.0.1:8787` returning no
  connection afterward.
- Files changed: `client/main.js`, `client/ui/shell.js`,
  `tests/client/boot-sync.test.js` (new), `scripts/verify-sync.mjs` (new).
  `public/app.css` needed no change (`.offline-banner` reused verbatim, per
  the brief).
- Commit: `85f0b38` (wire the sync engine into boot with a status indicator)

## Task 15B: Adopt the global origin and session gate

**Added 2026-08-11, mid-build, after a security finding.** Task 7's review
caught that `/api/setup` had no `checkOrigin` and fixed it there only.
SamuelOS checked origin **per handler**, which is exactly why a handler
could be missed -- its three sibling projects (My Email, Tempmail,
Undercut) all gate globally in the router instead, making the omission
structurally impossible. This task adopts that shape before Tasks 16, 18
and 20 add more routes, so every route added from here on inherits both
gates for free.

- **`src/index.js`**: `route()` restructured into the sibling-project order,
  load-bearing:
  1. `/api/health` -- open, returns immediately.
  2. **machine endpoints** (`/api/tick` prefix) -- own auth, both gates
     skipped, returns immediately. Currently a 404 stub; Task 18 wires up
     real HMAC verification here. This branch **must** precede the origin
     gate: a Worker-to-Worker `fetch` (the Task 18 cron pinger) sends no
     `Origin` header, so a global origin gate reached first would silently
     403 it and the 9 AM push would stop working with nothing visibly
     broken -- the exact failure Undercut's own build hit.
  3. **origin gate** -- every non-GET/HEAD request, via the existing
     `checkOrigin`.
  4. **session gate** -- every request whose path doesn't start with one of
     `OPEN_PREFIXES`, via the existing `requireSession`.
  5. route dispatch (unchanged path+method table).
  6. static asset fallthrough (unchanged).
  - `OPEN_PREFIXES` (exported const): `["/api/health", "/api/kdf",
    "/api/setup", "/api/login", "/api/logout"]` -- the session-gate open
    set. `/api/tick` is not in this list; it never reaches the gates at
    all, exiting via its own branch above. `tests/server/gates.test.js`
    imports and asserts against this exact array rather than keeping a
    copy, so the router can't drift out from under the test.
- **`src/api/auth.js`, `src/api/setup.js`, `src/api/sync.js`**: deleted the
  now-redundant per-handler calls -- `checkOrigin` from `handleLogin`,
  `handleSetup`, `handleRevokeAll`, `handlePassword`, `handleSyncPush`;
  `requireSession` from `handleSessions`, `handleRevokeAll`,
  `handlePassword`, `handleSyncPull`, `handleSyncPush`. Left in place, both
  would still work -- the point of deleting them is to remove the
  responsibility from the handlers entirely, since "each handler gates
  itself" was the belief that produced the original `/api/setup` hole.
  `handlePassword`'s `verifyAuthToken(currentAuthToken)` check is
  untouched: that's a business rule (an unattended logged-in browser can't
  change the password), not a duplicate of either gate.
- Tests: `tests/server/gates.test.js` (new, 15 cases) -- tests the
  **router**, not individual handlers:
  - every non-GET route in `/api/setup`, `/api/login`, `/api/logout`,
    `/api/password`, `/api/sessions/revoke-all`, `/api/sync` 403s a
    cross-origin POST (`it.each`, enumerated explicitly).
  - `GET /api/kdf` and `GET /api/sync` work with **no** `Origin` header at
    all.
  - `/api/sync` (both verbs), `/api/sessions`, `/api/password` all 401
    without a cookie (`it.each`, enumerated explicitly).
  - `OPEN_PREFIXES` equals exactly the five open paths -- a route silently
    joining that list later fails this test.
  - the `/api/tick` stub is reached (404) with neither an `Origin` header
    nor a cookie -- proves it is genuinely exempt from both gates, not just
    coincidentally unblocked.
- **Deliberate behaviour change, existing test fixed to match** --
  `tests/server/health.test.js`'s `"404s an unknown api path as json, not
  html"`: the session gate matches on the **requested path against
  `OPEN_PREFIXES`**, not on whether a route actually exists for it, so an
  unmatched `/api/*` path (e.g. `/api/nope`) now hits the gate the same as
  a real route and 401s when unauthenticated, rather than falling through
  to the dispatcher's terminal 404 unauthenticated. This is a fail-closed
  default consistent with the whole point of this task (every path not on
  the explicit open list requires a session, including ones nobody wrote a
  handler for) and matches Undercut's own shape (its `handleApi` gates
  before its own fallback 404 too). Split into two tests: unauthenticated
  now expects 401 (still JSON, not HTML), and a new case proves the
  dispatcher's 404 fallback still fires once a session exists (POSTs
  `/api/setup` for a cookie first). No other existing test in `auth.test.js`
  or `sync.test.js` needed a status change -- every one of those combines
  either (valid cookie + bad origin) or (no cookie + same origin), and both
  gates already agreed on the outcome for those combinations regardless of
  which ran first; the only place the two orderings actually disagreed was
  exactly the unrouted-path case above, where the old code ran no gate at
  all.
- Full suite: `npx vitest run` -- 255 passed (239 prior + 15 new in
  `gates.test.js` + 1 net new in `health.test.js`, no regressions).
- Build: `npm run build` succeeds.
- Commit: `f0a0891` (central origin and session gates in the router)

### Review fixes

- **`OPEN_PREFIXES` used `startsWith` where exact matching belongs**
  (Important) -- no route collided today, but this task exists specifically
  to make the gating guarantee structural rather than remembered, and
  prefix matching on a fixed list of five literal paths reintroduced a
  subtler version of the exact bug class it was created to eliminate: a
  future route sharing a prefix with an open one (`/api/logindevices`,
  say) would silently join the session-open set. Renamed to `OPEN_PATHS`
  (prefix semantics no longer apply, so the old name would have read
  wrong) and switched to `OPEN_PATHS.includes(path)`. Confirmed the
  failure mode was real before fixing it: temporarily reverted just
  `src/index.js` (`git stash push --keep-index -- src/index.js`) and
  reran the two new pinning tests against the old code --
  `/api/loginXYZ` came back **404** (fell through to the dispatcher's
  unmatched-route fallback with no session check ever having run, not
  even a 401) instead of the expected 401.
- **`/api/tick` had the same problem, and worse** (bundled into the same
  fix) -- `path.startsWith("/api/tick")` meant `/api/tickets` would have
  hit the machine-endpoint branch and skipped **both** gates entirely, not
  just the session gate. Switched to an exact match (`path === "/api/tick"`)
  rather than the brief's illustrative trailing-slash-prefix shape
  (`/api/poll/`), because the design
  (`docs/superpowers/specs/2026-08-10-samuelos-phase-1-design.md:230`)
  defines `/api/tick` as a single endpoint, not a family of sub-paths --
  there's nothing for a trailing slash to usefully distinguish. Same
  stash-and-rerun proof: `/api/tickets` came back **404** (the machine
  stub, bypassing both gates) against the old code instead of the expected
  403 (the origin gate, which is what a normal unlisted route should hit).
- **Bonus finding, already closed by the centralisation itself, no code
  change needed**: `/api/logout` had **no origin check at all** under the
  old per-handler scheme (`handleLogout` never called `checkOrigin`), and
  no test covered it -- a second real hole, on top of the `/api/setup` one
  that motivated this task, both invisible under per-handler gating and
  both closed the same way by the unconditional origin gate now in the
  router.
- Tests: `tests/server/gates.test.js` gained 2 cases (17 total) --
  `/api/loginXYZ` still 401s without a cookie (proves exact matching, not
  prefix, on `OPEN_PATHS`) and `/api/tickets` still 403s cross-origin
  rather than hitting the machine-endpoint stub (proves exact matching on
  the `/api/tick` branch). Both were run RED against the pre-fix router
  (via the stash-and-rerun above) before being confirmed GREEN against the
  fix.
- Full suite: `npx vitest run` -- 257 passed (255 prior + 2 new, no
  regressions).
- Commit: `1f19a50` (exact-match OPEN_PATHS and /api/tick, per review)

## Task 16: Settings

- **`src/api/settings.js`** (new): `handleDebriefSettingsGet`/`handleDebriefSettingsPost`,
  wired into `src/index.js` at `GET|POST /api/debrief-settings` with no
  per-handler `checkOrigin`/`requireSession` call -- inherits both from the
  router's central gates (Task 15B), same discipline as every route added
  since. GET reads `debrief_state` (id=1) and answers with schema.sql's own
  defaults (`09:00`, enabled, `America/New_York`) when no row exists yet,
  the same "answer with a sane default before first write" shape
  `handleKdf` uses for `setup: false`. POST validates `debriefTime` against
  `^([01]\d|2[0-3]):[0-5]\d$` and `timezone` by attempting
  `new Intl.DateTimeFormat(undefined, { timeZone })` in a try/catch,
  400ing either failure before touching the DB, then upserts via
  `INSERT ... ON CONFLICT(id) DO UPDATE` (the same pattern
  `src/db/records.js` already proved against this project's D1 test shim) --
  a singleton row, so repeated identical POSTs are idempotent by
  construction rather than by convention.
- **`client/ui/settings.js`** (new): `mountSettings(el, { store, fetchImpl })`,
  the sole export. Six sections per spec 3.4: change password (via Task 13's
  `changePassword`), morning debrief (time/enabled/timezone), day boundary,
  manage habit pauses, backup (mount point only -- see Scope below), active
  sessions with "sign out everywhere." Renders as a fixed overlay over the
  dashboard rather than a shell-grid card -- see the file's header comment:
  reusing `renderShell`'s cards/dock grid would tear down and rebuild the
  whole shell tree on every navigation, including the exact DOM node Task
  15A's `wireSync()` closures point at for the sync-status text, silently
  breaking that indicator after the first trip through Settings. The
  overlay leaves the dashboard (and those closures) untouched.
  - **The one design point that matters**: the debrief section's displayed
    time/enabled/timezone come ONLY from `GET /api/debrief-settings` (the
    server's authoritative copy, what the cron tick reads) -- never from
    the local `settings` record. Saving writes the server row first (via
    POST); only once that succeeds does it also update the local
    encrypted-free `settings` record (spec 2.5's singleton shape,
    `{ debriefTime, debriefEnabled, dayBoundary, timezone }`) with the same
    values, so a rejected (400) time or zone never lands locally either.
  - Timezone input is a `<select>` populated from `Intl.supportedValuesOf
    ("timeZone")` (a standard built-in, so this stays a zero-dependency
    change) when available, falling back to a plain text field otherwise --
    either way the server is the actual gate.
  - Day boundary is local-only: `debrief_state` has no day-boundary column,
    and nothing outside this screen reads the persisted value back yet
    (Habits/Tasks/the debrief composer all still use their own hardcoded
    `"00:00"`, per their own file comments naming this task as where it'd
    become configurable). Persisted to the `settings` record now so a
    future task has one place to look; wiring consumers to it is
    deliberately NOT done here.
  - Manage habit pauses composes `createHabitsModel(store)`'s own
    `pause()`/`resume()` directly, never reimplementing pause semantics --
    same direct-composition discipline `habits.js` documents for
    `streak.js`.
  - Active sessions lists `GET /api/sessions` (Task 7, unchanged); "sign
    out everywhere" calls `POST /api/sessions/revoke-all` (also unchanged)
    then `window.location.reload()` -- that request also revokes the
    session viewing Settings, so reloading is simpler and more honest than
    faking a logged-out UI state in place, and lands on the same
    boot()/checkSession() login path a session expiring mid-use already
    uses.
  - CSP discipline held throughout: no `innerHTML`, no inline
    `style="..."` or `on*` attributes, every handler via
    `addEventListener`, every section's own class namespace
    (`public/app.css`'s new `.settings-*` block).
- **`client/main.js`**: dock's `settings` tile flipped to `enabled: true`
  (spec 3.1: "the dock is built in Phase 1 with only Settings live").
  `onNavigate("settings")` sets `location.hash = "#/settings"`; a
  `syncSettingsWithHash()` function (called once from `enterShell()` and on
  every `hashchange`) opens/closes a single persistent overlay mount node
  (created lazily, appended to `document.body`, never touching `#root`) by
  mounting/clearing `mountSettings` into it. The `hashchange` listener is
  registered exactly once for the page's lifetime (guarded by a module
  flag), not once per `enterShell()` call -- `enterShell()` can run again
  after a mid-session 401 forces a relogin, and a second listener would
  double-fire every later hash change. This also makes the direct-link case
  work for free: `syncSettingsWithHash()` runs once right after the shell
  mounts, so a fresh load of `/#/settings` (what `scripts/shot.mjs` does)
  opens the overlay immediately without any Settings-specific boot logic.
  Closing (the panel's own Close button, clicking the scrim, or Escape --
  all in `settings.js`) just clears `location.hash`; `main.js` never knows
  which of the three fired.
- **`public/app.css`**: new `.settings-*` block (overlay/panel/sections/
  forms/rows/badges) reusing the existing panel/mono-label/accent-button
  language verbatim -- no new visual system introduced for this screen.
- Tests (RED then GREEN): `tests/server/settings.test.js`, 8 cases matching
  the brief's own enumeration one-for-one -- session-gated on both verbs ·
  POST persists all three fields (read back via the raw `debrief_state`
  row, not round-tripped through GET, to pin what the table the cron tick
  reads actually contains) · GET reads back what POST wrote · defaults
  before any write · an invalid time (`"25:00"`, `"9:00"`, `"abc"`) 400s
  and leaves the stored value untouched · an unknown IANA zone 400s ·
  cross-origin POST 403s · POST is idempotent (repeated identical writes
  leave exactly one row). Confirmed RED first: `npx vitest run --project
  server settings` -- 6 of 8 failing (404, the route not yet existing);
  the 2 that already passed did so because the router's post-Task-15B
  central gates already 401/403 any unrouted path, which is itself the
  behaviour the "session-gated"/"cross-origin" cases were written to pin.
  Then GREEN after implementing `src/api/settings.js`: 8/8.
- Full suite: `npx vitest run` -- 265 passed (257 prior + 8 new, no
  regressions).
- Build: `npm run build` succeeds (`public/app.js` 84.4kb, up from Task
  15's size with `client/ui/settings.js` now bundled in).
- Manual verification (Claude Browser, against `wrangler dev`): logged in,
  clicked the now-enabled ST dock tile, confirmed the overlay opens with
  all six sections populated (network trace showed `GET
  /api/debrief-settings` 200 and `GET /api/sessions` 200), confirmed Close
  unmounts the overlay and clicking ST again reopens it, no new console
  errors beyond the pre-existing benign pre-login `/api/sessions` 401
  probe and an unrelated pre-existing CSP `frame-ancestors`-in-`<meta>`
  warning. "Sign out everywhere" was NOT exercised live (it would have
  invalidated the session mid-verification); its handler reuses
  `/api/sessions/revoke-all`, already covered by `auth.test.js`.
- Screenshot: `docs/screenshots/settings.png`, captured via `MSYS_NO_PATHCONV=1
  node scripts/shot.mjs "/#/settings" docs/screenshots/settings.png` against
  `wrangler dev`. Shows the overlay open over the dashboard with Change
  password, Morning debrief (defaults: enabled, 09:00, America/New_York --
  the server's values, since no `debrief_state` row existed yet) and the
  top of Day boundary visible; the panel scrolls internally for the
  remaining sections (Manage habit pauses, Backup, Active sessions),
  confirmed rendered via a live Browser pass rather than the single static
  frame.
- **Scope, deliberately left to later tasks**: Backup export/import is
  Task 17 -- this task's Backup section is a labeled mount point
  (`section.dataset.section = "backup"`) with an explanatory note and
  nothing else, per the brief. Day-boundary consumption by Habits, Tasks,
  or the debrief composer is not wired -- only persistence. No
  `tests/client/*` file was added for `settings.js`: the brief's Test:
  field names only `tests/server/settings.test.js`, and this codebase's
  established pattern (no jsdom) verifies DOM-heavy UI by screenshot/manual
  pass rather than a client unit-test file, the same way `login.js` and the
  view halves of `habits.js`/`tasks.js` have none either.
- Process hygiene: `wrangler dev` (for the screenshot and manual pass) was
  started via the Bash tool's background mode; a plain `Stop-Process` on
  `workerd`/`wrangler` left two respawned `workerd.exe` behind (same
  quirk Task 15A's build log documents), so it was cleared with
  `taskkill /F /T` on the top-level `npx` PID found via `Get-CimInstance
  Win32_Process`'s parent-chain trace, and confirmed empty with a follow-up
  `Get-Process workerd,wrangler`.
- Commit: `0f587e0` (settings with password change, debrief schedule and
  sessions)

### Review fixes

- **The Escape listener leaked on every open/close cycle** (Important) --
  `mountSettings` registered `document.addEventListener("keydown", ...)`
  fresh on every call but only ever removed it if Escape itself fired.
  `closeSettings()` in `client/main.js` disposed the overlay by clearing
  `settingsMount.textContent`, which tears down every listener scoped to a
  node inside that subtree -- but a `document`-level listener isn't in that
  subtree and survives. The primary flow (open via the ST tile, close via
  the Close button or the scrim) accumulated one live handler per cycle for
  the whole session. Fixed by returning an `unmount()` function from
  `mountSettings` -- `client/main.js` now stores it (`settingsUnmount`) and
  calls it before every `settingsMount.textContent = ""`, the same
  "give the caller something explicit to call" shape the `settingsWired`
  guard already used for the hashchange listener one function up.
  `mountSettings` also stopped being an `async function`: every listener
  (the Escape one included) is now attached SYNCHRONOUSLY before it
  returns, and network/IndexedDB-backed section content loads afterward
  through a detached `async` IIFE the caller never awaits -- chosen over
  keeping it `async` and returning the unmount function as the resolved
  value, specifically to close the race window where a rapid
  open-then-close could fire before a still-pending listener registration
  landed.
  - Verified live (Claude Browser against `wrangler dev`): monkey-patched
    `document.addEventListener`/`removeEventListener` to track a running
    net count of `"keydown"` registrations, then ran 5 open/close cycles
    via the dock tile and the Close button. Before the fix this would have
    climbed 1, 2, 3, 4, 5; after the fix every cycle showed `afterOpen: 1,
    afterClose: 0` -- net count returns to zero every time, no
    accumulation. Escape itself still closes correctly
    (`dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`
    confirmed hash clears and the panel unmounts).
- **`TIME_RE` duplicated between client and server** (minor) -- moved to a
  new `shared/time.js` (`isValidTime(value)`), the same "one copy, imported
  by both bundles" pattern `shared/merge.js` already established for
  `incomingWins`. `src/api/settings.js` and `client/ui/settings.js` both
  import it now; neither keeps its own copy of the pattern.
- **Deferred, not changed, per explicit instruction**: the coarse failure
  boundary where a `debrief-settings` fetch failure blanks the whole
  overlay including unrelated sections. Logged for the final review, not
  touched here.
- Tests: no new test cases -- both fixes are structural/DOM-lifecycle
  changes to code with no existing automated coverage (this codebase's
  established pattern for DOM-heavy view files is screenshot/manual
  verification, not jsdom; see the original Task 16 entry above). Verified
  by the live listener-count instrumentation described above instead.
- Full suite: `npx vitest run` -- 265 passed, unchanged from before the
  fix (no regressions; the fixes touch no code path any existing test
  exercises).
- Build: `npm run build` succeeds.
- Commit: `78f6eaf` (release the Escape listener on Settings close, dedupe
  TIME_RE)

## Task 17: Backup export and import

- `client/ui/backup.js` -- the owner's escape hatch: "back up and import ALL
  DATA" was one of his original requirements, and the only feature in this
  build whose failure mode is losing everything he has. No API route -- both
  directions run in the browser against IndexedDB, which already holds the
  complete dataset (Task 9's store).
- Three pure/async exports, all DOM-free:
  - `exportBackup(store)` -- reads every known record type (`task`,
    `project`, `habit`, `habit_entry`, `habit_pause`, `settings` -- store.js's
    `list(type)` interface has no "every type" method, so this is an
    explicit, documented constant `BACKUP_TYPES`; a future new record type
    must be added to it or it silently falls outside both export and
    replace-mode's wipe) and returns a pretty-printed JSON string:
    `{ format: "samuelos-backup", version: 1, exportedAt, records: [...] }`.
  - `parseBackup(text)` -- validates the WHOLE file (JSON syntax, `format`,
    `version` -- rejects a future one -- and every record's shape:
    id/type/updated_at/device_id/deleted/body) before returning anything.
    Never touches a store; doesn't even receive one. This is what makes
    "validate before writing" true by construction rather than by
    convention: there is no code path from a bad file to a store write,
    because `importBackup` only ever runs on an object this function already
    accepted whole.
  - `importBackup(store, parsed, { mode })` -- two-phase. Phase 1 (read-only)
    classifies every file record against what's currently stored via
    `incomingWins` (`shared/merge.js`, imported not reimplemented -- the same
    rule `sync.js` and the server use) into `added` (no local record),
    `newer` (the file's copy wins the LWW comparison, gets applied), or
    `unchanged` (local wins, kept as-is). Phase 2 commits: `applyRemote` for
    everything in the apply set, plus (`replace` mode only) `store.remove()`
    for every locally-known id the file doesn't mention at all. Returns
    `{ unchanged, added, newer }`.
  - **Design decision the brief left open, made explicitly and documented
    inline (`planImport`'s comment) in case a reviewer reads it differently**:
    both modes use the SAME `incomingWins` comparison for same-id conflicts --
    the only behavioral difference between `replace` and `merge` is the
    wipe-absent-records step. A `replace` restore can never silently regress
    an edit made locally after the backup was taken just because the owner
    picked the more destructive-sounding mode; "replace" means "the file
    becomes the whole truth, and anything not in it is gone," not "ignore
    recency." The brief's own pairing (`replace` wipes absent records;
    `merge` keeps a local record newer than the file's) names exactly one
    distinguishing behavior per mode, which is what this reading is built on.
  - `previewImport(store, parsed, { mode })` -- one addition beyond the
    brief's three named functions, sharing `planImport` with `importBackup`
    so the counts are guaranteed identical between the two. This is what
    makes rule 3's "report counts before committing" real rather than
    aspirational: the DOM layer calls this first (no write), shows the
    summary, and only a separate "Confirm" click calls `importBackup`.
  - `UNENCRYPTED_NOTICE` -- exported string constant, used both by the DOM
    section and asserted directly in the test. Spec 8 dropped end-to-end
    encryption; the copy says "This file is not encrypted" in those words.
- `buildBackupSection(store)` -- the DOM half, filling in the mount point
  Task 16 reserved (`dataset.section = "backup"`, moved here from
  `settings.js`). Export is a button that builds the JSON, wraps it in a
  `Blob`, and triggers a download via a detached `<a download>` (no runtime
  dependency). Import is a file input + replace/merge radios (merge default)
  + "Review import" (parses, previews, shows "N to add, N to update, N
  unchanged", enables Confirm) + "Confirm import" (disabled until a preview
  has run; commits, then re-disables). No `innerHTML`, no inline
  `style="..."` or `on*=""` attributes -- every handler via
  `addEventListener`, every label via `textContent`, same discipline as the
  rest of `client/ui/`. Not unit-tested: this codebase's established pattern
  (no jsdom, Task 13 onward) verifies DOM-heavy view code by screenshot/
  manual pass instead, which is how this file's UI half was actually
  verified (below).
- `client/ui/settings.js`: removed its own Task 16 placeholder
  `buildBackupSection()` (the "coming in a later update" stub) and the
  section it built; imports `buildBackupSection` from `./backup.js` and calls
  it with `store` in the body's section list. The `dataset.section =
  "backup"` mount point moved into backup.js's own version of the section.
- Tests (RED then GREEN): `tests/client/backup.test.js`, 10 cases -- the
  brief's nine plus one addition.
  - Round trip (1): export, wipe the store (`idb.clear`), import in
    `replace` mode, both a task and a project round-trip with identical
    bodies; asserts `{ unchanged: 0, added: 2, newer: 0 }`.
  - No encryption (1): a task with a distinctive title is asserted present
    verbatim in the exported JSON string, AND `UNENCRYPTED_NOTICE` is
    asserted to contain "not encrypted" (case-insensitive) -- both halves of
    the brief's single bullet.
  - Replace mode (1): a task created locally after the export (absent from
    the file) is gone after a replace import; the two records that were in
    the file are untouched.
  - Merge mode (3): keeps a local record edited after the export (LWW, same
    rule as sync) -- asserted both on body and that `updated_at` grew past
    the exported value; accurate `unchanged`/`added`/`newer` counts across a
    3-record hand-built file exercising all three buckets at once, with the
    resulting store state asserted for each; the addition -- `previewImport`
    reports counts identical to what `importBackup` then actually returns,
    and is proven to write nothing first (checked against the raw store
    before the commit call runs).
  - Malformed files, rejected atomically (3): a truncated file (the real
    exported JSON cut in half, landing inside the `records` array) throws
    from `parseBackup`, and the store -- three pre-seeded records across two
    types -- is asserted byte-for-byte untouched afterward; a `version: 2`
    file (this build only understands version 1) throws, store untouched; a
    `format: "some-other-app-backup"` file throws, store untouched.
  - Habit history (1): `habit` + two `habit_entry` rows + one `habit_pause`
    row survive a full wipe-and-restore with bodies asserted `toEqual` the
    originals, plus list-length checks on both `habit_entry` and
    `habit_pause` -- this is rule 4's namesake risk (the streak number
    surviving with its evidence gone).
  - `npx vitest run --project client backup` -- 10 passed. Confirmed RED
    first (`Cannot find module '../../client/ui/backup.js'`), then GREEN
    after implementation.
- Full suite: `npx vitest run` -- 275 passed (265 prior + 10 new; no
  regressions).
- Build: `npm run build` succeeds; `public/app.js` grew from 84.4kb (Task 16)
  to 94.9kb.
- Manual verification (Claude Browser, against `npx wrangler dev --port
  8787`, reusing an already-authenticated session from an earlier task):
  opened Settings, confirmed the Backup section renders with the exact
  notice text, correct button classes (`settings-submit`/`settings-action`/
  `settings-danger`), Confirm disabled at rest, merge radio checked by
  default, zero `[style]` attributes and zero `on*` attribute nodes anywhere
  in the section's subtree. Exercised the real flow end to end from the
  page's own script context (not a synthetic call into the module): clicked
  Export -- status turned "Backup downloaded." (success class), no console
  errors; built a one-record backup `File` via `DataTransfer`, assigned it to
  the file input, clicked Review -- summary read "1 to add, 0 to update, 0
  unchanged.", Confirm enabled, and the record was confirmed ABSENT from the
  live IndexedDB at that point (proving preview genuinely hadn't written
  anything); clicked Confirm -- status read "Import complete -- 1 to add, 0
  to update, 0 unchanged.", Confirm re-disabled, and the record now existed
  in IndexedDB with the exact body sent. No console errors at any point. The
  synthetic test record was deleted from the local dev database afterward so
  it doesn't linger as fake seed data.
- Process hygiene: `wrangler dev` was started via the Bash tool's background
  mode; stopped via `taskkill /F /T` on the top-level `npx` PID (the same
  Windows quirk Task 15A/16 documented -- a plain `Stop-Process` on
  `workerd`/`wrangler` leaves respawned `workerd.exe` behind), confirmed
  empty afterward with `Get-Process wrangler,workerd`.
- **Scope, deliberately left alone**: the fixed `BACKUP_TYPES` list (`task`,
  `project`, `habit`, `habit_entry`, `habit_pause`, `settings`) is the
  complete set of types any code in this build currently writes to the store
  (verified by grepping every `store.put(`/`store.list(` call site) -- see
  the note above about a future type needing a one-line addition. Not
  exercised: what happens if IndexedDB itself throws mid-`importBackup` (e.g.
  quota exceeded, the tab is killed). `parseBackup`'s whole-file validation
  guarantees nothing UNVALIDATED is ever written, but `importBackup`'s own
  multi-record apply loop is not wrapped in a single IndexedDB transaction --
  store.js's public interface doesn't expose one spanning multiple
  `put`/`remove` calls, and Task 9 already documents each call opening its
  own transaction -- so a browser crash between individual writes could in
  principle leave a partial commit. This is the same boundary every other
  multi-record write in this codebase already has (`applyRemote`'s own loop,
  `clearOutbox`'s own loop); Task 17 does not attempt to add cross-call
  atomicity nothing else in the app has either.
- Commit: `373907a` (backup export and replace/merge import)

### Review fix: `replace` must actually replace

- **The self-reported "design decision" in the original build was wrong**
  (Important, caught on review after I flagged it myself for a second look).
  `importBackup`'s `replace` branch applied every record through
  `store.applyRemote`, which is LWW-gated by `incomingWins` -- so a local
  record chronologically newer than the file's survived a `replace` import
  unchanged. Walk the primary use case the feature exists for: the owner
  exports a backup, later makes a bad edit, and imports with `replace` to
  get back to the known-good state. The mistaken record is newer than the
  file's, so under the old code it survived the restore -- the feature
  silently failed at the exact moment it was most needed, with no signal
  that it had (the pre-commit summary reported the record under whichever
  bucket meant "kept," which reads like information, not a warning). The two
  modes had collapsed into one apply step with two deletion policies, not
  two genuinely different operations.
- **Fix**: `replace` now writes through `store.put(type, id, body)` for
  every record in the file, unconditionally -- never through `applyRemote`.
  `applyRemote` stays exactly as LWW-gated as it already was; weakening it
  would have weakened every other caller (sync's own pull path), not just
  this one. `store.put` also stamps a fresh `updated_at`/this device's
  `device_id` and queues the record to the outbox, deliberately: a restore
  performed on one device should propagate to every other device the owner
  has, the same way any other local edit does -- a restored record silently
  losing a future sync to another device's stale copy would be this exact
  bug one layer out. A tombstone (`deleted: 1`) in the file goes through
  `store.remove()` instead of `store.put()`, so `replace` can't accidentally
  resurrect something the file says was deleted (`store.put` always writes a
  live record). `merge` mode is untouched -- still `applyRemote` +
  `incomingWins`, exactly as before.
- **Counts fixed to match**: `replace`'s pre-commit counts were still being
  computed via `incomingWins` (a recency comparison), which is meaningless
  now that replace ignores recency entirely -- a record about to be
  overwritten could have been reported as "unchanged." Split the single
  `planImport` into `planMerge` (unchanged, still `incomingWins`-based) and
  a new `planReplace`, which classifies by **content** instead
  (`contentEquals`, comparing `deleted` + deep-equal `body`, deliberately
  excluding `updated_at`/`device_id` since replace stamps fresh ones on
  everything it writes regardless). The UI's `summarize()` is now mode-aware
  too: replace's summary reads "N to add, N to overwrite with the file's
  copy, N already match -- recency is ignored in Replace mode," merge's
  keeps the original "N to add, N to update, N unchanged (yours is newer or
  the same)." The Replace radio's own label was also reworded to say it
  overwrites local changes "even newer ones," so the risk is visible before
  a file is even chosen, not just in the post-preview summary.
- Tests added (`tests/client/backup.test.js`, 15 total, up from 10):
  - `replace` overwrites a local record even when the local one is
    chronologically newer than the file's (the exact bug shape).
  - The identical scenario under `merge` keeps the local record -- paired
    directly with the test above so the two modes' divergence is pinned by
    the suite, not just asserted separately in isolation.
  - `replace` queues the restored record in the outbox, proving the
    "propagates to other devices" behavior is real (`applyRemote`
    deliberately does not queue; `store.put` does).
  - `replace` honors a tombstone in the file instead of resurrecting a
    locally-live record (defensive coverage for the `store.put`-always-live
    gap noted above; added while fixing this, not explicitly requested).
  - `replace`'s counts reflect content, not recency: a locally-newer record
    that differs from the file counts as "about to change" (`newer` bucket),
    never "unchanged," and `previewImport`'s count matches what
    `importBackup` then actually returns.
  - **Verified load-bearing, not tautological**: reverted `importBackup`'s
    `replace` branch to the old `store.applyRemote`-based code (a one-line
    swap, kept in the tool transcript, not committed), reran
    `npx vitest run --project client backup`, confirmed exactly the 4 new/
    changed replace-mode tests failed for the right reason (the "bad edit"
    body survived instead of being overwritten; the outbox was empty; the
    tombstone didn't take; the differing-but-newer record counted as
    `unchanged` instead of `newer`) while the other 11 -- including
    "wipes records absent from the file" and every merge-mode test --
    stayed green, then restored the fix and reconfirmed 15/15 green.
  - `npx vitest run --project client backup` -- 15 passed.
- Full suite: `npx vitest run` -- 280 passed (275 prior + 5 new; no
  regressions).
- Build: `npm run build` succeeds; `public/app.js` grew from 94.9kb to
  96.2kb.
- Manual verification (Claude Browser, against `npx wrangler dev --port
  8787`, fresh login this run): seeded a task record in live IndexedDB with
  a current timestamp (simulating "a bad edit made after the backup"), built
  a one-record restore file whose copy of the same id was chronologically
  older but content-different, selected Replace, clicked Review -- summary
  read "0 to add, 1 to overwrite with the file's copy, 0 already match --
  recency is ignored in Replace mode." (not "unchanged"). Clicked Confirm --
  the record's body became the file's version, `updated_at` was a fresh
  current timestamp (not the file's original `1`), `device_id` was this
  device's own real id (not the file's), and the record was present in the
  live outbox object store. Cleaned up the synthetic record and its outbox
  entry afterward. `wrangler dev` stopped the same way as before
  (`taskkill /F /T` on the top-level `npx` PID, confirmed empty with
  `Get-Process wrangler,workerd`).
- **Assessed, no action** (per explicit review ruling): the missing
  cross-store transaction around `importBackup`'s apply loop, and the
  file-picker/on-disk-bytes verification gap -- both already logged in the
  original Task 17 entry above, both accepted as-is, same boundary the rest
  of the codebase already lives with.
- Commit: `c080b3c` (fix: replace mode restores unconditionally, not
  LWW-gated)

## Task 18: Push, server side

- **`src/lib/webpush.js`** -- vendored verbatim from
  `Websites/Undercut/src/lib/webpush.js` (RFC 8291 aes128gcm encryption +
  RFC 8292 VAPID, proven against the owner's real iPhone). Verified
  byte-identical: `diff` reports no differences and both files' MD5
  (`4d21d5a1692b685bfcaf39f807bd0bc5`) match. Not touched, not "modernised".
- **`scripts/generate-vapid.mjs`** -- also vendored from Undercut (one-shot
  VAPID keypair generator), same verification (`diff` clean, MD5
  `6bfae1d36e982d0de757231abdee75b3` on both sides). `package.json` already
  had an `npm run vapid` script pointing at this exact path from earlier
  scaffolding.
- **`src/lib/hmac.js`** -- new, not vendored: `verifyTickSignature(secret,
  rawBody, signature, nowSec?)`. Defines the contract the Task 20 cron
  pinger (not built yet) must follow, since nothing upstream had pinned one:
  `POST /api/tick` with header `X-Tick-Signature: <hex HMAC-SHA256 of the
  raw body, keyed with TICK_SECRET>` and body `{"ts": <unix seconds>}`.
  Signing the body itself (not a bare header) means `ts` can't be forged
  independently of the signature that vouches for it; checking `ts` against
  the current time (+/-300s) means a captured request/signature pair stops
  working after five minutes instead of being replayable forever. Constant-
  time compare, same shape as `src/db/vault.js`'s but folds a length
  mismatch into the diff instead of short-circuiting on it (a signature's
  length isn't secret, but there's no reason to leak it via timing either).
- **`src/db/push.js`** -- pure data access for `push_subscriptions`:
  `addPushSubscription` (upserts on the `UNIQUE endpoint` column, so a
  resubscribe from the same browser updates in place rather than growing a
  second row), `listPushSubscriptions`, `removePushSubscription`.
- **`src/db/debrief.js`** -- pure data access for `debrief_state`:
  `getDebriefState` (camelCases the row, applies the same defaults as
  `src/api/settings.js`'s `DEFAULTS` when no row exists yet) and
  `recordTickResult(db, { lastSentAt?, lastResult })`, an upsert that
  touches only `last_sent_at`/`last_result` so it can never clobber a
  concurrent settings POST's columns. `lastSentAt` is optional by design:
  omitting it records an outcome without marking the civil day as handled,
  which is what lets the "nothing outstanding yet" case keep re-checking
  every minute rather than giving up for the rest of the day.
- **`src/api/push.js`** -- `handlePushSubscribe`: validates
  `{endpoint, keys: {p256dh, auth}}` (the shape `PushSubscription.toJSON()`
  produces), 400s anything malformed, otherwise stores it. Session-gated
  centrally by `src/index.js` (not in `OPEN_PATHS`, not the `/api/tick`
  branch) -- no `checkOrigin`/`requireSession` call in the handler itself,
  same reasoning as `src/api/settings.js`.
- **`src/api/tick.js`** -- `handleTick(request, env, ctx)`:
  1. Verifies the HMAC signature; 403s on bad or missing (`HttpError`,
     caught centrally by `src/index.js`'s `fetch()`).
  2. Reads `debrief_state`. If `debrief_enabled` is false, records
     `last_result: "disabled"` and 204s.
  3. Compares the wall-clock `"HH:MM"` in the configured timezone against
     `debrief_time` (string compare -- both are validated zero-padded, so
     this is a correct chronological comparison). Not yet arrived -> 204,
     **no `last_result` write** (see judgment call below).
  4. Checks whether `last_sent_at` falls on the same civil day as `now`
     (via `todayCivil`, imported from `client/core/civil.js` exactly as
     `src/debrief.js` already does -- not reimplemented). Already sent ->
     204, again no write (same reasoning).
  5. Calls `composeDebrief` (Task 11). `null` -> records
     `last_result: "empty"` and 204s -- **nothing is sent** (rule 3).
  6. Otherwise kicks off the actual delivery via `ctx.waitUntil` and
     returns `200 {ok:true}` immediately, so the response to the
     once-a-minute cron pinger isn't held up by network calls to Apple's/
     Google's push services.
  - `sendAndRecord` (the `waitUntil`ed function) iterates every stored
    subscription, calls `sendPush(env, sub, {title, body})` per
    subscription with an inner `try/catch` (so one corrupted subscription
    can't abort delivery to the others), prunes subscriptions the push
    service reports gone (404/410) best-effort, and computes a result
    string (`sent:N/M`, `partial:N/M`, `failed:0/M ...`, `no-subscriptions`).
    An outer `try/catch` around the whole thing also resolves to a
    `failed:<message>` string. **Both paths -- success and the catch --
    fall through to the same unconditional `recordTickResult` call at the
    end**: never a bare `try {} catch {}`, per rule 2.
  - `debrief_state` has no `dayBoundary` column (schema.sql), so the
    "already sent today" check and the `composeDebrief` call both use its
    implicit default (`"00:00"`) rather than a value that exists nowhere on
    this table -- documented inline since it's a real (if minor) source of
    disagreement with a client that's changed its own `dayBoundary`.
  - **Judgment call, flagged rather than guessed past**: rule 2 says write
    `last_result` in "every branch, including failure." Read completely
    literally, that would include the "not due yet" and "already sent
    today" branches, which fire on the large majority of the ~1440 ticks/
    day. I chose NOT to write there: those branches fire far more often
    than any real decision is made, and writing `last_result` on every one
    of them would erase the actual, informative last outcome (this
    morning's `sent:1/1`, or a failure) within a minute of it being set --
    the opposite of what rule 2 is protecting. I read "every branch" as
    every branch of the *send decision* (disabled / empty / sent / failed),
    which is where I did add writes, including ones the enumerated test
    list didn't explicitly ask for (`"disabled"`, `"empty"`) specifically
    so Settings can say *why* nothing arrived rather than just *that*
    nothing did. Both choices are documented inline in `src/api/tick.js`
    at the exact `return` statements they apply to. Flagging this because
    it's a plausible place to read the rule differently than I did.
- **`src/index.js`**: `/api/tick` branch now calls `handleTick` instead of
  throwing the Task 15B stub's 404. Still sits exactly where it did --
  before `checkOrigin` and before the `OPEN_PATHS`/session check -- and
  still matched exactly, not as a prefix. Added `/api/push/subscribe` as an
  ordinary gated route (after `checkOrigin`/`requireSession`, alongside the
  other authenticated routes).
- **`tests/server/gates.test.js` updated** (not just left alone): its
  "machine endpoints" stub-era test asserted a literal `404`, which was
  necessarily true only while `/api/tick` was a stub. Now that the branch
  has real HMAC auth, an unsigned request correctly 403s from the *handler
  itself* -- but that's the same status code the origin gate would also
  produce, so a naive `toBe(403)` can't tell "reached, rejected by its own
  auth" apart from "never reached, blocked by the gate." Rewrote the test
  to assert on the JSON error message instead (`"invalid signature"` vs.
  `"origin check failed"`), which disambiguates the two unambiguously.
  `tests/server/tick.test.js` separately proves full reachability with a
  valid signature (204, not 401/403).
- Tests, matching the brief's enumerated behaviours one-for-one:
  - `tests/server/tick.test.js` (11): reachable without a session or Origin
    header; 403s a bad HMAC signature; 403s a missing signature header;
    204s before the configured time; sends once it arrives; does not send
    twice on the same civil day; does not send when `debrief_enabled` is 0;
    does not send when `composeDebrief` returns `null`; records a failure
    in `last_result` rather than swallowing it; respects the configured
    timezone; puts the rendered title and body in the push payload.
    - The last one **decrypts the actual wire payload** rather than
      trusting `sendPush` to have encoded it correctly: an independent
      RFC 8291 *receiver* (HKDF/AES-128-GCM, hand-written in the test file,
      not imported from `src/lib/webpush.js`) generates its own ECDH
      keypair for the test subscription, captures the raw bytes handed to
      the mocked `fetch`, and decrypts them back to `{title, body}` using
      only the private key and auth secret the test itself generated.
      Reusing the vendored encryptor to "verify" its own output would have
      been circular; this proves the bytes actually on the wire, not just
      the object passed internally to `sendPush`.
    - Discovered along the way: `vitest.config.js`'s `VAPID_PRIVATE_KEY:
      "{}"` binding (bound ahead of this task, presumably as scaffolding)
      isn't real key material -- it's an empty JSON object, which
      `crypto.subtle.importKey` parses as a keyless "public" JWK and
      rejects for `"sign"` usage the moment a test actually reaches
      `sendPush`. Tests that need a real send generate a fresh VAPID
      keypair via the vendored `generateVapidKeys()` and install it onto
      the shared `env` binding in a `beforeAll`, rather than editing
      `vitest.config.js` (outside this task's file list) or hand-rolling a
      second ECDSA keygen.
    - Time control throughout via `vi.useFakeTimers()` /
      `vi.setSystemTime()` -- confirmed working inside the
      `@cloudflare/vitest-pool-workers` runtime with a throwaway probe test
      before committing to the design (not kept). Outbound `fetch` is
      intercepted the same way, via `vi.stubGlobal("fetch", ...)` -- also
      probed first, since this project's installed
      `@cloudflare/vitest-pool-workers` version has no `fetchMock` export
      from `cloudflare:test` (checked the package's own `.d.ts`; not
      present in this version, so the documented mock-agent approach
      wasn't available here).
  - `tests/server/push.test.js` (8): session-gated; stores
    `endpoint`/`p256dh`/`auth`; idempotent on a repeated endpoint (still
    exactly one row); 400s six distinct malformed-subscription shapes
    (missing endpoint, non-`https://` endpoint, missing `keys` entirely,
    missing `p256dh`, missing `auth`, empty `p256dh`).
  - `tests/server/gates.test.js`: existing suite, one test rewritten as
    described above; still 17 tests, all passing.
- TDD: wrote both new test files against nothing (no `src/lib/hmac.js`,
  `src/db/push.js`, `src/db/debrief.js`, `src/api/push.js`, `src/api/tick.js`
  yet, and `src/index.js`'s stub still throwing 404) --
  `npx vitest run --project server tick push` failed 19/20. The one
  accidental pass was `push subscribe > is session-gated`: that test only
  asserts a 401 without a cookie, and `src/index.js`'s session gate runs
  for any path outside `OPEN_PATHS` *before* route dispatch even looks for
  a handler -- so it already 401'd a request to a not-yet-existent
  `/api/push/subscribe` for the right structural reason, just not yet
  because of the handler this task was about to add. Confirmed by
  re-running the RED state in isolation (stashed the five new
  implementation files and `src/index.js`'s edit, reran with
  `--reporter=verbose`, restored afterward) rather than assuming. Every
  other test in both files failed as expected. Implemented everything,
  reran the same command: 20/20 passed.
- Full suite: `npx vitest run` -- 300 passed (280 prior + 20 new; the
  `gates.test.js` rewrite is a same-count edit, not an addition). No
  regressions.
- **Not verified**: an actual push delivery to the owner's phone. That
  requires the Task 19 service worker (to receive and display the push) and
  Task 20's cron pinger plus real VAPID secrets on the deployed Worker,
  neither of which exist yet. Everything in this task is verified against
  the local D1/Workers test harness only.
- Commit: `c3b56b0` (web push, HMAC tick endpoint and 9 AM debrief delivery)

### Review fix: three observability/retry gaps in `/api/tick`

Review confirmed the mechanics (gate placement, all eleven brief bullets
covered, the RFC 8291 receiver-side payload test, the rewritten gates test)
and endorsed the `last_result`-branch judgment call as correct, but the
instruction behind it ("write every branch") was too blunt and left three
related gaps -- all versions of the same failure shape: **this feature can
stop working with nothing to show for it.**

- **Heartbeat (`last_tick_at`)**: In the normal case, `last_result`/
  `last_sent_at` change at most once a civil day, so for ~23 hours a live
  pinger and a dead one look identical, and a `null` compose ("nothing to
  report") is indistinguishable from "the pinger never called at all."
  Soda City Cubing shipped exactly this gap -- an announcer whose cron
  Worker had never once actually fired -- and it took real debugging to
  find. Added `debrief_state.last_tick_at` (new column, `schema.sql`) and
  `recordTick(db, atMs)` (`src/db/debrief.js`), written **unconditionally**
  in `handleTick` immediately after signature verification succeeds, before
  the `debriefEnabled` branch or `getDebriefState` is even called -- so it
  lands independent of whatever the rest of the tick decides, and is
  provably absent from a request that fails auth (dedicated test: a bad
  signature does not move `last_tick_at`).
- **Pre-send exceptions wrote nothing**: `getDebriefState` and
  `composeDebrief` were called with no try/catch, so a D1 hiccup or a bug
  reached while composing propagated out of `handleTick` with **no**
  `last_result` write at all -- the exact failure rule 2 exists to prevent,
  just one step earlier than the send. Wrapped the whole read/decide/
  compose block in a single try/catch; the catch records
  `last_result: "failed:<message>"` and **re-throws the original error**
  (not a synthetic one) so `src/index.js`'s existing 500 handler still logs
  the real cause via `console.error`. Test forces this by replacing
  `env.DB.prepare` with a mock that throws specifically for `FROM records`
  queries (`vi.spyOn` + `mockImplementation`, restored via
  `vi.restoreAllMocks()` in `afterEach`) -- deliberately scoped to
  `composeDebrief`'s query rather than `debrief_state`'s, since breaking
  that would also break the heartbeat write that happens first and turn a
  focused test into a much murkier one. Also asserts the heartbeat from the
  SAME tick is still intact, proving the two fixes compose correctly rather
  than just each passing in isolation.
- **A single failed delivery blocked retry for the rest of the day**:
  `sendAndRecord` set `lastSentAt` unconditionally, including on total
  failure (every subscription rejected, or an exception before any send was
  attempted). Since the "already sent today" guard keys purely off
  `last_sent_at`, one transient push-service 500 suppressed every further
  attempt until the civil day rolled over -- combined with the heartbeat
  gap above, a bad morning produced zero pushes AND no visible signal.
  **Deliberate retry-semantics change, not a bug fix**: `last_sent_at` is
  now only set when at least one subscription actually received the push
  (tracked via a `sent` counter now declared outside the try block, so it
  survives into the post-catch write). A **partial** success (2
  subscriptions, 1 delivered) still marks the day -- the owner has been
  notified on at least one device, and a second push an hour later would be
  confusing, not helpful. A **total** failure leaves the day unmarked, so
  the next tick retries; this also means a tick with zero registered
  subscriptions (before the owner has ever enabled notifications) will keep
  retrying every minute past `debrief_time` rather than falsely marking the
  day "handled" the first time it finds nobody to send to.
- **Surfaced in Settings** (`src/api/settings.js`, `GET /api/debrief-settings`):
  added `lastResult`/`lastTickAt` to the response (SELECT + `rowToJson`),
  since a heartbeat nobody can see doesn't help debug a dead pinger. Two
  pre-existing tests (`tests/server/settings.test.js`, `.toEqual` against
  the exact 3-field shape) needed updating for the new fields; added a
  dedicated test that writes `last_result`/`last_tick_at` directly at the
  DB layer and confirms GET reflects them -- proving this route surfaces
  what `/api/tick` (a completely different route) leaves behind, not just
  re-testing `/api/tick`'s own logic.
- Tests added: `tests/server/tick.test.js` (6 -- heartbeat written even
  when disabled, heartbeat advances on repeated ticks, heartbeat NOT
  written on a bad signature, pre-send exception records failure without
  propagating silently, partial success marks the day, total failure does
  not and a later tick retries) and `tests/server/settings.test.js` (1 --
  surfaces `lastResult`/`lastTickAt`). The pre-existing "records a failure"
  test also gained one assertion (`last_sent_at` stays `null` after a total
  failure), directly connecting it to the new retry-semantics test next to
  it.
- TDD: added all 7 new tests against the ALREADY-FIXED implementation (the
  fixes were specified precisely enough by review to implement directly),
  then verified RED honestly rather than assuming it: `git stash push --
  schema.sql src/api/tick.js src/db/debrief.js src/api/settings.js` (the
  four implementation files, keeping the new tests), reran
  `npx vitest run --project server tick settings --reporter=verbose`.
  12 failed against the pre-fix code -- the 7 new tests plus 4 pre-existing
  `settings.test.js` tests and 1 `tick.test.js` test whose assertions now
  reference the new `last_tick_at` column (collateral failures: a `SELECT`
  naming a column that doesn't exist yet in the stashed schema errors, not
  a logic gap) -- while every test unrelated to this round's fixes
  (204-not-arrived, no-double-send, disabled, null-compose, timezone,
  payload content, etc.) stayed green. `git stash pop` restored the fixes;
  reran the same command (`tick`, `push`, `settings` projects together):
  35/35. Full command outputs are in the Task 18 fix report.
- Full suite: `npx vitest run` -- 307 passed (300 prior + 7 new). No
  regressions.
- Confirmed no stray `wrangler`/`workerd` processes (`Get-Process
  wrangler,workerd` empty; `ps aux | grep -i wrangler\|workerd` empty) and
  `git status` clean after committing.
- Commit: `bd1a260` (tick heartbeat, pre-send exception handling,
  retry-safe last_sent_at)

### Review fix: zero registered subscriptions is not a retryable failure

Follow-up review on the previous round: correctly noted that "only mark
`last_sent_at` on ≥1 delivery" was right for its target case (a push
service 500) but wrong for zero registered subscriptions -- that's the
app's **default state from the moment it deploys** until the owner installs
the PWA and enables notifications, not a transient hiccup. Retrying every
minute cannot produce a different result without an intervening subscribe,
so the previous fix meant every tick past `debrief_time` would run the full
`composeDebrief` sort/streak pass and discard the result, ~900 times a day,
indefinitely, on day one.

- **`src/api/tick.js`**: moved the subscriptions check into `handleTick`,
  **before** the `composeDebrief` call (previously `sendAndRecord` fetched
  subscriptions itself, after composing). Zero subscriptions now records
  `last_result: "no-subscriptions"`, **sets `last_sent_at`** (marks the day
  handled, no retry), and returns 204 -- `composeDebrief` is never reached.
  `sendAndRecord` no longer calls `listPushSubscriptions` at all; it takes
  `subs` as a parameter, guaranteed non-empty by the caller, and its own
  now-unreachable `subs.length === 0` branch was deleted rather than left
  as dead code.
- **Ordering: checked before composing, as asked.** The reviewer asked
  "if you can cheaply test for zero subscriptions before calling
  composeDebrief, do" -- yes, moved the `listPushSubscriptions` call ahead
  of `composeDebrief` in `handleTick`, so there is no wasted sort/streak
  pass when there is provably nowhere to send the result.
- **Table row 4, applied**: the reviewer's summary table also specified
  `composeDebrief` returning `null` as `last_sent_at: set, retries: no` --
  a change from the previous round, where it was deliberately left
  unmarked (to allow retry if something became due later the same day).
  Applied as specified: within a single civil day, `composeDebrief`'s
  answer cannot change without the underlying task/habit data actually
  changing (civil-day comparisons don't shift intra-day), so there is
  nothing a retry would buy here either -- the same reasoning as the
  zero-subscriptions case, just for a different empty result. Noted here
  explicitly since it's a real behavior change from what shipped in the
  previous round, not something the review message called out as a
  discrete line item -- it was only visible by reading the full table.
- **`last_result` text kept distinct**: `"no-subscriptions"` vs.
  `"failed:0/N delivered"` (genuine total failure, subscriptions exist) --
  already textually different before this round, and a dedicated
  assertion (`expect(row.last_result).not.toBe("failed:0/1 delivered")`)
  now pins that they stay that way.
- Tests added/changed in `tests/server/tick.test.js` (net +2, 17 -> 19):
  - `zero registered subscriptions marks the day handled and does NOT
    retry -- a stable state, not a transient failure` (new): confirms
    `last_sent_at` gets set, `last_result` is `"no-subscriptions"`, no
    `fetch` call, and a second tick the same day still doesn't call
    `fetch`.
  - `does not call composeDebrief at all when zero subscriptions are
    registered` (new): proves the ordering by absence of a failure, not by
    spying on an ES module import -- mocks `env.DB.prepare` so a query
    containing `"FROM records"` throws, then asserts a CLEAN
    `"no-subscriptions"` result. If `composeDebrief` ran despite zero
    subscriptions, this test would fail with a 500, not silently pass.
  - `a total failure (subscriptions exist, all rejected) does not mark the
    day, so a later tick retries` (renamed from the previous round's `a
    total failure...`, comment updated to explicitly frame it as a pair
    with the two tests above -- "what stops a future refactor from
    collapsing 'nothing was delivered' back into one undifferentiated
    case"), plus one added assertion pinning the exact `last_result` text
    (`"failed:0/1 delivered"`).
  - `does not send when composeDebrief returns null` -- now seeds a
    subscription (without one, the new zero-subscriptions branch would
    short-circuit before `composeDebrief` runs, and the test would stop
    testing what its name says) and gained assertions that `last_sent_at`
    is set and `last_result` is exactly `"empty"`.
  - `records a failure in last_result when reading/composing throws...`
    and `respects the configured timezone...` -- both now seed a
    subscription for the same structural reason (the reordering meant
    they'd otherwise hit the new zero-subscriptions 204 before ever
    reaching `composeDebrief`, silently testing something other than what
    they claim to).
- TDD: since only `src/api/tick.js` changed this round, stashed just that
  one file (`git stash push -- src/api/tick.js`), reran
  `npx vitest run --project server tick --reporter=verbose`: 3 failed (the
  two new zero-subscriptions tests, plus `does not send when
  composeDebrief returns null`'s new `last_sent_at`-is-set assertion), 16
  passed (everything else, including the "total failure retries" test,
  since that behavior was untouched this round). `git stash pop` restored
  the fix; reran: 19/19.
- Full suite: `npx vitest run` -- 309 passed (307 prior + 2 net new). No
  regressions.
- Confirmed no stray `wrangler`/`workerd` processes and `git status` clean
  after committing.
- Commit: `0e6fbfa` (zero registered subscriptions marks the day handled,
  not a retry)

## Task 19: Service worker and the PWA layer

- The last task before deploy: makes SamuelOS installable and gives it a
  worker that can display the push Task 18 already composes server-side.
  **The service worker does no computation and holds no state** -- it wires
  a pure, exported `handlePush(event, deps)` into `self.addEventListener
  ("push", ...)` and otherwise just caches the shell.
- `client/sw.js` (replacing Task 12's one-line stub) -- `handlePush` parses
  `event.data.text()` as JSON, shows `{title, body}` verbatim via
  `deps.showNotification`, and falls back to fixed `"SamuelOS"` /
  `"You have an update."` strings on a missing payload, invalid JSON, or a
  `showNotification` rejection -- two separate `try/catch` blocks (parse,
  then notify) so neither failure mode can propagate out of the function.
  Everything else in the file (`install`/`activate`/`fetch`/`push`/
  `notificationclick` listeners) is guarded by `if (typeof self !==
  "undefined")`, the same pattern `client/main.js` already uses for
  `document` -- `self` does not exist under the client test project's plain-
  node environment, and importing the file for `handlePush` alone would
  otherwise throw before a single test ran (confirmed: this is exactly what
  the RED run showed against the Task 12 stub).
  - Shell cache (`samuelos-shell-v1`): `install` pre-caches `/`, `/app.css`,
    `/app.js`, `/manifest.webmanifest`, `/fonts/display.woff2` via
    `caches.addAll`, wrapped in a `.catch(() => {})` so one unreachable
    asset (or a first install with no network yet) can't fail the install
    outright -- the fetch handler still populates the cache opportunistically
    on every later successful same-origin GET. `activate` deletes any cache
    not named `samuelos-shell-v1` and calls `self.clients.claim()`.
  - `fetch`: rule 2 first, unconditionally -- `if (url.origin !==
    self.location.origin) return;` before any other check, so a cross-origin
    request is never touched (blocked by CSP `connect-src` regardless, and
    proxying one is exactly what silently broke CubingClubs from the second
    visit onward, per the task brief). Then `method !== "GET"` returns, then
    `pathname.startsWith("/api/")` returns -- API responses are session-
    scoped and must never be served from Cache Storage, stale or otherwise.
    Everything left is **network-first, cache only as the offline
    fallback** -- rule 1: nothing here is cache-first, the HTML shell
    included, so a deploy always reaches an already-installed PWA on its
    next successful fetch instead of stranding it on install-time bytes
    with no update path. A successful response updates the cache; a failed
    one (offline) falls back to `caches.match`, and a total miss (never-
    visited resource while offline) resolves to `Response.error()`.
  - `push`: wraps `handlePush` in `event.waitUntil`, and supplies
    `showNotification` as a thin closure over
    `self.registration.showNotification` that merges in fixed `icon`/
    `badge` paths (`/icons/icon-192.png`) -- static strings, not derived
    from the payload, so this still isn't computation. `notificationclick`
    closes the notification and opens `/` -- also a fixed target, added
    beyond the brief's named interfaces as a small, obviously-safe UX
    completion (tapping a debrief notification should open the dashboard);
    not unit-tested, same class as `install`/`activate`/`fetch` (needs a
    real `clients`/`self` global).
  - esbuild's `build:sw` step bundles this file's `import`/`export` syntax
    into a classic IIFE at `public/sw.js`, the same pipeline `client/main.js`
    already goes through via `build:app` -- "module service workers need
    import" refers to registering the worker itself as `{ type: "module" }`
    (iOS 16.4+ only), not to whether the *source* uses ES import syntax
    before bundling; nothing here registers as a module worker.
- `client/main.js`: registers `/sw.js` via `navigator.serviceWorker.
  register(...)`, guarded by `typeof navigator !== "undefined" &&
  "serviceWorker" in navigator` (this module is imported by
  `tests/client/boot-sync.test.js` under plain node, where `navigator`
  doesn't exist either -- same guard shape as the existing `document` and
  `boot()` guards). A registration failure is logged, not surfaced --
  the app stays fully usable without a controlling worker; it only loses
  offline caching and push until a later successful registration.
- `public/manifest.webmanifest` (new): `name`/`short_name` "SamuelOS",
  `start_url: "/"`, `display: "standalone"`, `background_color` and
  `theme_color` both `#101312`, icons at 192 and 512. `public/index.html`
  already linked it (scaffolded ahead of this task); added `<link
  rel="apple-touch-icon" href="/icons/icon-192.png">` alongside it -- iOS
  home-screen installs read this tag, not the manifest's own icon list.
- `scripts/make-icons.mjs` (new): hand-rolled PNG encoder (CRC32 + `node:
  zlib`'s `deflateSync`, zero libraries, zero network) adapted from the
  proven `../Undercut/scripts/make-icons.mjs` pattern -- same chunk/CRC
  scaffolding, retargeted to SamuelOS's own Console tokens (`#101312`
  background, `#7fd4c1` accent) and a different mark: two accent-teal bars
  side by side, echoing the dashboard's actual two-card grid
  (`client/ui/shell.js`'s `--cards` layout, Task 12) rather than an
  arbitrary shape. Neither icon corner is hand-rounded -- iOS and Android
  both apply their own mask on top of whatever's drawn, so there's nothing
  to gain by rounding it here. Run once (`node scripts/make-icons.mjs`);
  output verified by magic bytes (`89 50 4e 47 0d 0a 1a 0a`, both files) and
  committed as real assets, not build output -- **`.gitignore`'s blanket
  `*.png` rule would have silently dropped `public/icons/*.png`**, the exact
  trap Task 12 already hit once for `docs/screenshots/*.png`; added a
  matching `!public/icons/*.png` exception line rather than rediscovering
  the same gotcha at deploy time.
- `client/ui/settings.js`: new "Notifications" section (seventh, after
  Morning debrief) -- one button, "Enable notifications". Click handler
  requests `Notification.requestPermission()`, awaits
  `navigator.serviceWorker.ready`, reuses an existing subscription via
  `getSubscription()` if present, otherwise fetches the VAPID public key
  and calls `pushManager.subscribe({ userVisibleOnly: true,
  applicationServerKey })`, then POSTs the subscription to
  `/api/push/subscribe` (Task 18) either way -- confirming the *server*
  actually has a copy, not just the browser. **Attached with
  `button.addEventListener("click", ...)`, never a bare `onclick =`
  assignment** -- the task brief's rule 4, named after the exact bug
  Undercut shipped (a bare assignment of an imported/bound handler throws
  at render time, not click time, and blanks the whole screen). Errors are
  caught and shown inline (`"not-supported"`, `"permission-denied"`, or a
  generic message) rather than propagating.
- **Judgment call, flagged rather than guessed past: added `GET
  /api/push/vapid-key`, outside this task's stated file list.**
  `pushManager.subscribe()` cannot construct a subscription without an
  `applicationServerKey` -- the VAPID PUBLIC key (RFC 8292) -- and nothing
  built before this task (including Task 18, which only ever *sent* pushes
  using `env.VAPID_PUBLIC_KEY` server-side) exposed that key to the browser
  at all. Without this route the "Enable notifications" control is
  structurally unable to work, not just untested, so this wasn't optional
  scope. Closed the gap with the smallest possible addition:
  `handleVapidPublicKey` (`src/api/push.js`) returns
  `{ vapidPublicKey: env.VAPID_PUBLIC_KEY }`; wired into `src/index.js` as
  an ordinary session-gated GET route, no special-casing -- the key is not
  secret by design (every push service and every subscriber already has it),
  but there's equally no reason for it to be reachable pre-auth, so it just
  inherits the same central gate as every other route. Two new tests in
  `tests/server/push.test.js` (`describe("vapid public key", ...)`):
  session-gated (401 without a cookie), and returns exactly
  `{ vapidPublicKey: env.VAPID_PUBLIC_KEY }` when authenticated. Confirmed
  RED first (`npx vitest run --project server push`: the session-gate case
  passed for the same "central gate reached before the handler exists"
  reason Task 18 documented; the 200 case correctly 404'd), then GREEN after
  implementing.
- Tests (RED then GREEN): `tests/client/sw-logic.test.js`, the brief's five
  cases verbatim.
  - RED confirmed honestly, not assumed: ran the new test file against the
    unmodified Task 12 stub before writing any implementation --
    `ReferenceError: self is not defined` at `client/sw.js:2` (the stub's
    own `self.addEventListener` line), 0 tests collected. This is what
    proved the `typeof self !== "undefined"` guard was structurally
    required, not a stylistic choice.
  - Shows title/body from a JSON payload; falls back to the fixed
    `"SamuelOS"` / `"You have an update."` pair when `event.data` is absent
    entirely (a distinct code path from the next case: `if (event &&
    event.data)` short-circuits before any parsing is attempted); falls back
    the same way when `event.data.text()` resolves to invalid JSON (the
    `JSON.parse` throw inside the same try/catch); never throws even when
    `showNotification` itself throws synchronously (`expect(...).resolves.
    toBeUndefined()`); does not call `fetch` at all (`vi.stubGlobal`,
    asserted `not.toHaveBeenCalled()` -- pins the brief's own stated
    invariant that the payload is self-contained, without needing to force
    a real E2E seam to exist first).
  - GREEN: `npx vitest run --project client sw-logic` -- 5/5.
- Full suite: `npx vitest run` -- 316 passed (309 prior + 5 sw-logic + 2
  vapid-key). No regressions.
- Build: `npm run build` succeeds -- `public/sw.js` 2.6kb (up from the
  stub's 95 bytes), `public/app.js` 99.4kb (up from Task 17's size with the
  Notifications section and SW-registration call bundled in),
  `public/_worker.js` 29.9kb (the new `/api/push/vapid-key` route).
- **`boot()`'s offline path (rule 3) was verified, not re-implemented.**
  `client/core/auth.js`'s `checkSession` already catches a thrown `fetch`
  (network down) and returns `"offline"`; `screenFor("offline")` already
  maps to `"shell-offline"`; `client/main.js`'s `boot()` already calls
  `enterShell(screen === "shell-offline")` on that path, which renders the
  shell from local IndexedDB with no sync started -- all built in Task 13,
  unchanged here. This task's actual contribution to "no blank page
  offline" is the shell cache above: without it, an offline *reload* never
  reaches `boot()` at all, because the browser has nothing to serve for
  `/`, `/app.js`, `/app.css` in the first place. The two halves (cached
  shell + `boot()`'s existing offline branch) are what together satisfy the
  rule; neither alone would.
- **Local dev environment gotchas hit and fixed while verifying, both
  pre-existing, neither caused by this task's code:**
  - The local `wrangler dev` D1 file predated Task 18's `last_tick_at`
    column (added in that task's review-fix round) -- `GET
    /api/debrief-settings` 500'd with `no such column: last_tick_at`,
    which blanked the whole Settings overlay (`"Couldn't load settings.
    Reload to try again."`) and would have produced a misleading
    screenshot. Same "Local D1 gotcha" Task 12's build log already
    documents; fixed the same documented way -- `rm -rf .wrangler/state`
    (gitignored, safe) then `npx wrangler d1 execute samuelos-db --local
    --file=schema.sql` against the fresh file.
  - No local `.dev.vars` exists in this environment at all, so
    `env.VAPID_PUBLIC_KEY` is `undefined` locally -- expected (Task 18's own
    "Not verified" note already flagged that real VAPID secrets don't exist
    until Task 20's deploy), but it meant the live click-through of "Enable
    notifications" failed at the `applicationServerKey` step with nothing
    to show for it. To verify the client code itself (not the missing
    config) was correct, generated a **throwaway** local keypair via the
    existing `npm run vapid` script, wrote it to a temporary `.dev.vars`
    (gitignored, never committed), and re-ran the click end-to-end: full
    success through every step -- permission granted, `navigator.
    serviceWorker.ready` resolved, the key round-tripped from `GET
    /api/push/vapid-key`, `pushManager.subscribe()` returned a real
    `fcm.googleapis.com` endpoint (Chrome's actual push service), and the
    resulting subscription round-tripped into the local `push_subscriptions`
    table via `POST /api/push/subscribe` with correctly-sized `p256dh`/
    `auth` values. The throwaway `.dev.vars` and every scratch verification
    script used for this (`scripts/_settings-scroll-tmp.mjs`, `scripts/
    _settings-click-tmp.mjs`, a temporary Puppeteer probe for the service-
    worker-registration question below) were deleted afterward, same
    "written, used, deleted, never committed" convention as Task 12's
    `_verify-tmp*.mjs` files. This confirms the subscribe flow is correct
    end to end in a real Chromium push stack -- it does **not** confirm
    delivery to a real push endpoint reaches a real device inbox; that
    needs Task 20's cron pinger, real deployed VAPID secrets, and the
    owner's actual iPhone.
  - Service worker registration failed with a generic "An unknown error
    occurred when fetching the script." **inside the Claude Browser tool's
    own CDP-mediated session specifically** -- a plain `fetch('/sw.js')` in
    that same session succeeded with a normal 200, and no CSP violation was
    logged, which pointed at the browser-automation session itself rather
    than the code. Confirmed by isolating the same registration call in a
    standalone headless Puppeteer instance (the same engine
    `scripts/shot.mjs` already uses successfully elsewhere in this
    project): `navigator.serviceWorker.register("/sw.js")` succeeded
    cleanly (`{ ok: true, scope: "http://localhost:8787/" }`). Documented
    here rather than silently ignored, since "the tool used to verify this
    disagreed with a second, independent tool" is exactly the kind of
    discrepancy worth writing down instead of picking whichever answer was
    more convenient.
- **Screenshot**: `docs/screenshots/settings.png`, recaptured via
  `MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/settings"
  docs/screenshots/settings.png` against `wrangler dev` with a freshly
  re-applied schema. Shows the Settings overlay rendering fully -- Change
  password, Morning debrief (server defaults: enabled, 09:00 AM,
  America/New_York), and the "NOTIFICATIONS" section heading visible at the
  panel's scroll boundary -- **not the blank-panel failure rule 4 exists to
  prevent**. A separate, non-committed scroll-verification screenshot
  (`docs/screenshots/_settings-notifications-tmp.png`, deleted after use)
  confirmed the full Notifications section renders below the fold: hint
  text, and the "Enable notifications" button styled identically to every
  other primary action in the panel (`Save schedule`, `Export backup`).
- **Not verified, per the task brief's own instruction to say so plainly**:
  an actual push delivered to the owner's real iPhone. That requires an
  installed (Add to Home Screen) PWA on real iOS 16.4+, Task 20's cron
  pinger, and real deployed VAPID secrets -- none of which exist yet.
  Everything in this task is verified against `wrangler dev`, the Vitest
  Workers-pool test harness, and (for the subscribe flow specifically) a
  throwaway local VAPID keypair, never a real device.
- Process hygiene: `wrangler dev` was stopped via the same `Get-CimInstance
  Win32_Process` parent-chain trace Task 16 documents (a plain
  `Stop-Process` on `workerd`/`wrangler` again left `workerd.exe` children
  behind) -- `taskkill /PID <top-level cmd.exe PID> /T /F`, confirmed empty
  afterward with `Get-Process workerd,wrangler,esbuild`.
- Commit: `8eedad7` (service worker and PWA layer)

### Review fixes

- **The committed screenshot didn't show the control it exists to prove**
  (the actual review-flagged bug). `docs/screenshots/settings.png` cut off
  at the "NOTIFICATIONS" heading -- the "Enable notifications" button itself
  was below the panel's internal scroll boundary and outside the frame.
  Root cause: `.settings-panel`'s `max-height: min(42rem, 90vh)`
  (`public/app.css`) is capped at a fixed 42rem regardless of viewport --
  passing a taller `--height` to `scripts/shot.mjs` cannot reveal more of
  the panel once the viewport clears ~747px, since 42rem stays the binding
  constraint. The only way to get a below-the-fold control into a fixed-size
  capture is to scroll the *panel*, not the page.
  - `client/ui/settings.js`: `buildNotificationsSection`'s wrapper now sets
    `wrap.dataset.section = "notifications"` -- the same convention
    `buildBackupSection` (`client/ui/backup.js`) already established for its
    own mount point, giving the section a stable selector rather than
    relying on text-matching.
  - `scripts/shot.mjs`: added an optional `--scroll-into=<CSS selector>`
    flag. When present, waits for the selector and calls
    `element.scrollIntoView({ block: "start" })` before the settle delay and
    capture; omitted entirely, behavior is byte-identical to before (every
    prior task's screenshot command still works unchanged). Documented the
    "why not just raise --height" reasoning inline so a future reader
    doesn't rediscover the max-height cap the hard way.
  - Recaptured: `MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/settings"
    docs/screenshots/settings.png
    "--scroll-into=[data-section=\"notifications\"]"`. The committed image
    now shows the Notifications heading, hint text, and the "Enable
    notifications" button fully inside the frame, along with Day boundary,
    Manage habit pauses, and the top of Backup below it.
- **`handleVapidPublicKey` failed silently on a missing binding** (Minor,
  but named as exactly the mistake Task 20's checklist could let happen
  once). It returned `{ vapidPublicKey: env.VAPID_PUBLIC_KEY }`
  unconditionally -- if that secret is ever unset at deploy,
  `JSON.stringify` drops the `undefined` value, the client receives `{}`,
  and the resulting failure surfaces two layers downstream as a generic
  "Could not enable notifications. Try again." with nothing naming the real
  cause. `src/api/push.js`: added `if (!env.VAPID_PUBLIC_KEY) throw new
  HttpError(500, "VAPID_PUBLIC_KEY is not configured on this deployment");`
  before the response -- the message lands in both the JSON error body
  (`src/index.js`'s existing catch-all) and the server's `console.error`
  log (same catch-all, since the thrown status is 500), so whoever's
  debugging a bad deploy sees the actual cause in either place.
- **Deferred, per explicit instruction, not changed**: the `install`
  handler not retrying a total `caches.addAll` failure. The page needed
  network to load and register the worker in the first place, so a total
  failure there is unlikely, and the fetch handler self-heals the cache
  opportunistically on the next successful same-origin GET regardless.
- Tests (RED then GREEN): one new case in `tests/server/push.test.js`
  ("errors clearly, not silently, when VAPID_PUBLIC_KEY is not configured")
  -- temporarily clears `env.VAPID_PUBLIC_KEY` (restored in a `finally`,
  same mutate-the-shared-binding pattern `tests/server/tick.test.js`
  already uses for VAPID keys), asserts a 500 whose JSON `error` field
  names `VAPID_PUBLIC_KEY` specifically. RED confirmed first: `npx vitest
  run --project server push` -- 1 failed (`expected 200 to be 500`, the
  unguarded handler answering `{}`), 11 passed. GREEN after the guard:
  12/12.
- Full suite: `npx vitest run` -- 317 passed (316 prior + 1 new). No
  regressions.
- Confirmed no stray `wrangler`/`workerd`/`esbuild` processes and `git
  status` clean after committing.
- Commit: `42d505f` (settings screenshot shows the notifications control,
  VAPID key guard)

## Task 20: Cron pinger, deploy runbook, and a critical routing bug found before it ever mattered

**The last task before go-live -- and this task does not deploy anything.**
Cloudflare commands (`wrangler pages deploy`, `wrangler d1 create`,
`wrangler secret put`, etc.) were never run by this task. Going live is
Samuel's call, and several required steps are structurally his alone: a
Pages-scoped deploy token cannot deploy Workers (the pinger) or touch DNS
(the custom domain), and Cloudflare Pages reads its production D1 binding
from the dashboard, not from `wrangler.toml`.

- **`cron-pinger/src/index.js`** (~30 lines): the dashboard-pasted Worker.
  On `scheduled`, builds `{"ts": <unix seconds>}`, HMAC-SHA256-signs the
  raw body with `TICK_SECRET`, and POSTs it to `${APP_ORIGIN}/api/tick`
  with an `X-Tick-Signature` header carrying the hex digest -- matching
  `src/lib/hmac.js`'s documented contract exactly (that module's header
  comment is the source of truth; this file does not invent its own
  scheme). `cron-pinger/wrangler.toml` is a reference copy only (the
  dashboard is the real source of truth for what's live), documenting the
  `* * * * *` cron trigger and the two dashboard variables it needs
  (`APP_ORIGIN` — plaintext, no trailing slash; `TICK_SECRET` — Secret,
  matching the Pages project's value exactly). Not covered by the Vitest
  suite: it's a second, standalone Worker outside `vitest.config.js`'s
  `tests/server` and `tests/client` project globs, the same as Soda City
  Cubing's equivalent file. Verified by manual trace against
  `src/lib/hmac.js`'s contract and against `tests/server/tick.test.js`'s
  own independent re-implementation of the same signing scheme, not by an
  automated test of this specific file.

- **`tests/server/deploy-readiness.test.js`** (new, 9 tests) -- the
  guarantees that are cheap to check now and expensive to discover live:
  `X-Robots-Tag` present on a static-asset response (proving it's set by
  the Worker wrapper, not a `public/_headers` file Pages would silently
  ignore for `env.ASSETS.fetch`); an unknown `/api/*` path 404s as JSON,
  never the HTML shell at 200; `/api/sync/` and `/api/sync` behave
  identically for both GET and POST; the open route set enumerated exactly
  and asserted against the router's own exported `OPEN_PATHS` (not a
  copy); a disallow-all `robots.txt` served unauthenticated; and the static
  shell itself reachable with no session cookie (see the bug below).

- **Found a genuine, undiscovered, deploy-blocking bug while writing that
  suite** -- not a hypothetical, a real one that would have made the first
  deploy unusable. `src/index.js`'s router (since Task 15B) applied
  `requireSession()` to *every* path not in `OPEN_PATHS`, not just
  `/api/*`. `OPEN_PATHS` has never included `/`, `/app.js`, `/app.css`, or
  any other static asset, so **`GET /` itself 401'd for anyone without a
  session cookie -- including a first-time visitor.** `client/main.js`'s
  `boot()` depends on the static shell loading *first*, unauthenticated,
  and only then calls `checkSession()` (`GET /api/sessions`, correctly
  session-gated) to decide whether to render "login" or "shell." With the
  shell itself behind the session gate, the browser could never load
  enough JS to show a login form or reach `/api/setup` from a real
  browser session at all -- first-run setup, and every login after it,
  would have been structurally impossible against a live deploy. No prior
  test caught this because every existing test, and `scripts/shot.mjs`,
  authenticates via a direct `fetch`/`POST` to `/api/setup` or `/api/login`
  *before* ever requesting `/` -- nothing in this codebase's history had
  ever exercised a cold, cookie-less `GET /`. Fixed with the minimal,
  structurally-correct change: the session gate now only applies to
  `path.startsWith("/api/")`; the static-asset fallthrough is unaffected,
  and every existing `/api/*` gating behavior (session gate, origin gate,
  `OPEN_PATHS` exact-match, the `/api/tick` machine-endpoint carve-out) is
  untouched. `tests/server/deploy-readiness.test.js` pins the fix directly
  (`GET /` with no cookie must not be 401), and the full suite (`npx
  vitest run`) confirms no other route's gating changed.

- **`public/robots.txt`** (new) -- the design doc (§2.1) commits to
  noindexing in three layers: `<meta>`, `robots.txt`, and `X-Robots-Tag`.
  `robots.txt` had never been built in any prior task; found missing while
  writing that exact "three-layer noindex" claim into `README.md`. Added
  (`User-agent: *` / `Disallow: /`) rather than left as a claim this repo
  didn't actually back up, plus a readiness test proving it's served.

- **`docs/DEPLOY.md`** (new) -- the one-sitting go-live runbook, in order:
  create + apply schema to the D1 database, deploy the Pages project,
  **claim the vault immediately** (flagged as the single most
  time-sensitive step -- the origin check makes a cross-origin claim
  impossible, but a human with the URL can still claim it and lock Samuel
  out permanently until the vault row is manually cleared), bind D1 in the
  dashboard, set the Pages project's secrets (with the exact
  `wrangler pages secret put` commands and the `printf` trick that avoids
  the trailing-newline trap), paste the pinger Worker into the dashboard
  (with why a cron-only Worker showing "No URLs enabled" is normal, and
  why `APP_ORIGIN` must have no trailing slash), attach the custom domain
  (dashboard-only, no DNS scope on the token) with a note on ~15-minute
  post-deploy propagation, install the PWA before enabling push (iOS
  silently never delivers otherwise), the exact `wrangler d1 execute`
  password-recovery command and why that escape hatch exists on purpose,
  the security posture stated plainly, and a verification checklist run
  against the live origin.

- **`README.md`** (new) -- what SamuelOS is, how to run it locally
  (`npm install`, `.dev.vars`, `npm run build`, `npm run dev`,
  `npx vitest run`), the repo layout, why `cron-pinger/` is a second
  dashboard-pasted Worker rather than part of the main deploy, the
  security posture in the same plain terms as `docs/DEPLOY.md`, and a
  short list of design decisions worth knowing before touching the router
  or the record schema (body-opaque-to-the-server, the central gate, LWW
  conflict resolution).

- **Not verified, per this task's own instruction to say so plainly**:
  anything against a real Cloudflare deployment. Everything here is
  checked against `npx vitest run` (the Workers-pool test harness) and
  manual reading of the code -- no live origin exists yet. `docs/DEPLOY.md`'s
  own verification checklist exists precisely because nothing in it can be
  confirmed from this repo alone.

- Full suite: `npx vitest run` -- 326 passed (317 prior + 9 new). No
  regressions; the router fix changed zero existing test outcomes.
- Commits: `5202a66` (cron pinger worker and deploy runbook), `badd11f`
  (fix: scope the session gate to `/api/*`, not the static shell; adds
  `tests/server/deploy-readiness.test.js`), `7508206` (README.md; adds the
  missing `public/robots.txt` noindex layer), `db0b4bb` (records this
  section in `docs/PROGRESS.md`), `c35dda7` (records these commit SHAs),
  `0082a86` (fix: `docs/DEPLOY.md` overstated what
  `scripts/generate-vapid.mjs` prints -- caught rereading the script
  against the runbook text before finalizing)

## Final fix wave: cross-cutting defects the per-task reviews couldn't see

All 20 tasks passed their own scoped reviews on a green, 326-test suite.
A final whole-branch review then found six defects that no single task's
review could have -- each one only visible by reading across files a
scoped review never puts side by side. Three were CRITICAL (deploy
runbook ordering, silent sync data loss, no way to fix a mistyped habit)
and three IMPORTANT. Full detail, including RED evidence for each new
test, is in `.superpowers/sdd/2026-08-10-samuelos-phase-1-implementation/
final-fix-report.md`; this entry is the short version for the build log.

1. **`docs/DEPLOY.md` reorder (CRITICAL)** -- §3 (claim the vault) ran
   before §4 (create the D1 binding). With no `DB` binding, `env.DB` is
   undefined, `getVault(env.DB)` throws, and both `GET /api/kdf` and
   `POST /api/setup` 500 -- the first-run screen would have reported
   "Could not reach the server," pointing at the wrong cause entirely.
   Reordered to 1 → 2 → 4 → 3; the urgency language about the
   unclaimed-vault race now sits right after the binding goes live, since
   that's the moment the race actually opens.

2. **Compound sync cursor (CRITICAL)** -- the pull cursor advanced to
   `rows[last].updated_at` while the server paged with `updated_at > ?`.
   Any rows sharing that last timestamp beyond the page `LIMIT` were
   permanently, silently skipped on that device -- reachable via an
   ordinary backup restore (every restored row gets the same `Date.now()`)
   or any first full sync past 100 records. Fixed with a compound
   `(updated_at, id)` cursor on both the client (`client/core/sync.js`,
   a new `cursorId` meta key) and the server (`since()`,
   `src/db/records.js`: `(updated_at > ?) OR (updated_at = ? AND id > ?)`
   when a `sinceId` is present, unchanged otherwise). Confirmed RED first
   in both `tests/client/sync.test.js` and `tests/server/sync.test.js`.

3. **Habit archive + rename (CRITICAL)** -- `createHabitsModel.archive()`
   had no call site anywhere, and there was no rename path either. Given
   the deliberately brittle overall-streak rule (spec §8.3: every
   non-archived habit must be complete), one mistyped or unwanted habit
   held the headline number hostage forever with no in-app remedy. Added
   an Edit/Archive action column to each habit row (`client/ui/habits.js`,
   `public/app.css`), following the Tasks card's own two-button
   interaction language, plus `createHabitsModel.rename()` (a same-id
   `store.put`, preserving `createdOn` and every `habit_entry`/
   `habit_pause` row).

4. **Undated repeating tasks (IMPORTANT)** -- with both `due` and
   `scheduled` null, `completeTask`'s reschedule ternaries discarded the
   real next-occurrence date they'd just computed, because each only
   rolls forward a field that was already populated. Ticking the checkbox
   left the task completely unchanged, forever, with no error. **Chose to
   block the save** (`assertRepeatHasAnchorDate`, mirroring the existing
   empty-weekdays guard) over seeding a date from today, since seeding
   would mean silently choosing for the owner between due (a hard
   deadline) and scheduled (never overdue) -- a save button making that
   call on his behalf is its own kind of surprise. Wired at both the model
   (structural backstop) and the view (synchronous, pre-side-effect,
   visible message).

5. **iOS notification copy + button hang (IMPORTANT)** -- spec §3.6's iOS
   Home-Screen requirement existed only in `docs/DEPLOY.md`, never in the
   app itself, so the owner (an iPhone user) would enable notifications,
   never receive one, and see nothing explaining why. Added
   `IOS_NOTIFICATIONS_HINT` to Settings' Notifications section. Also fixed
   `navigator.serviceWorker.ready` being awaited with no timeout -- it
   never resolves at all if registration failed, so the button hung
   disabled forever. Added `withTimeout()`, an exported, dependency-free
   helper, with a visible error message on timeout.

6. **Day boundary (IMPORTANT)** -- Settings persisted a `dayBoundary`
   value that nothing ever read back (three independent hardcoded
   `"00:00"` literals plus `src/debrief.js`'s default parameter). **Chose
   removal over wiring it through**: wiring is a genuinely cross-cutting
   change (every `todayCivil` call site on the client, plus a new way for
   the server to learn the value at all, since `debrief_state` has no
   column for it) -- exactly the kind of change liable to get half-done
   under time pressure, and a control that visibly saves and silently does
   nothing is worse than no control. Removed `buildDayBoundarySection`
   and its call site; deferred to Phase 2.

- **Also re-captured `docs/screenshots/shell-desktop.png` and
  `shell-mobile.png`**, still showing Task 12's placeholders -- the
  shipped shell, the sync-status line, and the entire mobile layout of the
  real Habits/Tasks cards had never once been captured. Seeded three
  habits and seven tasks directly via `POST /api/sync` against a local
  `wrangler dev` + D1, then captured both sizes. Found and fixed two local
  capture issues along the way, folded into `scripts/shot.mjs`: MSYS/Git
  Bash mangles a bare `"/"` route argument (not just a `"#"`-prefixed one,
  as the script previously claimed), and Habits/Tasks mount from
  IndexedDB exactly once at shell paint, before the first sync pull lands
  -- a new opt-in `--reload` flag waits for that pull, then reloads once.
  The mobile capture surfaces a real, out-of-scope layout rough edge: the
  new Edit/Archive action column narrows the habit row enough that the
  grid wraps awkwardly at 390px -- flagged for the touch/pointer-reorder
  design pass already planned for this card, not fixed here.

- Full suite: `npx vitest run` -- 341 passed (326 prior + 15 new: 1
  sync-cursor client test, 1 sync-cursor server test, 4 settings tests, 4
  habit archive/rename tests, 5 repeat-anchor-date tests). No regressions.
- `npm run build` clean after every commit in this wave.
- Commits: `87f7418` (DEPLOY.md reorder), `682c1a4` (iOS notification copy
  + service-worker-ready timeout), `b08129e` (compound sync cursor),
  `22c04a8` (habit archive + rename), `4c54026` (undated-repeat guard),
  `e5ae3e2` (day-boundary removal), `3181b53` (screenshot re-capture),
  `ba9e336` (records this section in `docs/PROGRESS.md`).

---

# Phase 3 — Calendar

Spec `a749da5`, plan `a0cb1a9` (17 tasks). Branch `build-v1`.
Own events plus one read-only subscribed `.ics` feed; month grid with an
agenda beneath; a dashboard card; deploy when green.

## Tasks 1-4 — the pure client core (451 tests)

- **T1 `832f711`.** `client/core/civil.js` moved to `shared/civil.js` with a
  one-line re-export left behind, because `src/lib/ics.js` expands recurrence
  server-side and needs the same arithmetic -- two implementations of "the
  second Tuesday of the month" is the drift `shared/merge.js` exists to
  prevent. 404 tests passed unchanged across the move, which is what proved
  it was a move and not a refactor.
  Added `zonedToUtc`/`utcToZoned`. **The test caught a real defect in the
  first implementation:** a plain two-pass re-basing converges on the WRONG
  side of a spring-forward gap, resolving a nonexistent 02:30 backwards to
  01:30 EST. Fixed by verifying each candidate -- rendering it back and
  checking it reads as the wall clock that was asked for -- so the ambiguous
  case takes the first occurrence and the nonexistent case resolves forward,
  matching moment-timezone, Luxon and Temporal's "compatible" mode.
- **T2 `bfbdee4`.** `calendar-grid.js`: six rows always, Monday first. Six rows
  even when five would do, so the agenda underneath does not jump as you page
  through the year.
- **T3 `654c297`.** `expand.js`. **Two caps, not one, and the difference
  matters:** `MAX_OCCURRENCES` (400) bounds what is collected;
  `MAX_STEPS` (5000) bounds how far the walk goes. An event started three
  years ago with a daily rule needs ~1,100 `nextOccurrence` steps just to
  reach today's window, so a single 400-cap on steps would have made it
  silently vanish from the calendar. Multi-day spans are found by widening
  the search window by the span length rather than by a second code path.
- **T4 `d720e8d`.** `events-model.js`. Guards block rather than normalise,
  the line Phase 1.1 settled on: an end before a start, an end with no start,
  an endDate before the date, a repeating multi-day event, and the empty
  `weekdays` array that made a repeating task stop repeating forever. Both at
  the model (structural) and, from T11, at the form (visible).

## Tasks 5-9 — the whole server side (552 tests)

- **T5 `7871182`.** `src/lib/ics.js`: unfold, line parsing, escapes,
  DURATION, and the date conversions. **The all-day `DTEND` is EXCLUSIVE** --
  a one-day event on the 22nd carries `DTEND 20260823`, and reading it
  literally makes every all-day event in the feed a day too long. That is the
  single most common `.ics` bug there is and it has its own test. Nested
  `VALARM`/`VTIMEZONE` blocks are skipped by depth tracking; one malformed
  event is skipped and counted, never fatal; a `TZID` Intl does not recognise
  degrades that one event to floating rather than losing the calendar.
- **T6 `bb3dde6`.** Recurrence. Bounded subset, and the reporting matters as
  much as the subset: an event whose rule is only partly understood is still
  shown, and its title is recorded so Settings can name it.
  **A single `BYMONTH` is deliberately NOT reported** -- it only restates
  `DTSTART`'s month and is honoured by expanding from there, so flagging it
  would be crying wolf. A multi-value `BYMONTH` IS reported, because that one
  genuinely is under-expanded. `RECURRENCE-ID` overrides suppress the parent
  series' occurrence on that date, without which moving one instance of a
  weekly meeting shows it twice.
- **T7 `354fc3c`.** `calendar_feeds`, with `last_attempt_at` and
  `last_success_at` tracked separately -- "no events this week" and "404ing
  since Tuesday" are otherwise indistinguishable, the same failure the
  debrief's `last_tick_at` heartbeat exists to prevent.
  **Also fixed a latent trap this task walked straight into:**
  `tests/server/setup.js` split `schema.sql` on `;` with no notion of
  comments, so an ordinary semicolon inside a prose comment became a fake
  statement boundary and failed EVERY server test at once with an error
  naming neither file nor line. Comments are stripped before splitting now.
- **T8 `0fb99c9`.** The feed API. **`/refresh` takes no `url` argument** --
  an endpoint that fetches a caller-supplied URL is SSRF, and a session gate
  in front of it is a mitigation, not a fix. The URL is registered once by
  `POST /api/calendar-feed`, validated there, and stored. The rejection table
  is enumerated rather than sampled (http, file, localhost, `.local`,
  `.internal`, literal IPv4, loopback, literal IPv6, decimal-encoded IP,
  embedded credentials, nonsense, empty) because a guard that catches four of
  five is not a guard. Body size is capped on bytes actually received, not on
  a `content-length` a hostile server can omit.
- **T9 `c127fad`.** The cron tick refreshes a stale feed, hung off
  `ctx.waitUntil` right after the heartbeat rather than at the end: every
  branch below can return 204 early, so hanging it off one of them would mean
  it almost never ran. A feed that throws cannot stop the 9 AM push.

## Tasks 10-14 — the client (584 tests)

- **T10 `540a501`.** `client/core/feed.js`. Feed events are **not records**:
  they are derived, they are not his, and putting them in `records` would
  push someone else's calendar through his sync, his backups and his export.
  Cached in `meta` rather than a new IndexedDB object store -- a version bump
  fires `blocked` while another tab of an installed PWA holds the database
  open, and a cache does not justify that.
- **T11 `b05d1b5`.** The event form. Repeat controls are imported from
  `task-form.js`, not copied. **It offers four repeat kinds, not six:**
  shipping "specific weekdays" without a weekday picker is exactly how you
  get the empty-weekdays rule that made a repeating task stop repeating
  forever in Phase 1.1.
- **T12/T13 `af86c33`.** The dock app and the dashboard card. `calendarOpen`
  is a **synchronous** flag rather than a check on `calendarUnmount`, which
  only lands once `getStore()` resolves -- two calls in one tick would
  otherwise mount two overlays and leak the first one's Escape listener.
  The agenda heading is a date a person says out loud ("Today, 20 August"),
  not the ISO string the code keys on.
- **T14 `43efd65`.** The Settings section. **Found while capturing it:** the
  local D1 store predated Phase 3, so `calendar_feeds` did not exist and
  `GET /api/calendar-feed` was 500ing behind a "can't reach the server"
  message -- the same shape as the production migration, caught early because
  the screenshot was actually looked at.

## Task 15 — the harness, and the bug only it could find

`scripts/verify-calendar.mjs`, 17 checks, **every one of which operates a
control**: the + button is pressed and the form filled and submitted, a day
is tapped and the agenda heading read back, delete is pressed twice, and the
phone pass repeats the ones that are about touch. Phase 1.1 shipped a drop
zone that rendered perfectly and could not be dropped into, and the assertion
covering it passed the whole time because it only checked the thing existed.

The subscribed feed is faked **at the transport only** -- `/api/calendar-feed`
answers with a fixture, everything else goes to the real server. Deliberately
not done by pointing a feed at a local fixture server: `normaliseFeedUrl`
rejects localhost on purpose, and a harness that needs that guard weakened is
a harness arguing for a hole in the product.

**It immediately found a real bug.** The Calendar app is the first surface in
this app that mutates data ANOTHER surface displays -- Habits and Tasks only
ever edit their own card. Renaming or deleting an event in the overlay left
the dashboard card showing the old list until the next sync pull happened to
fire. Neither surface is wrong in isolation, which is exactly why no unit
test covers it. Fixed by refreshing the calendar card when the overlay closes.

**And the harness lied once.** The card check waited for "any card row" before
reading titles -- but the card already HAS stale rows at that moment, so the
wait resolved instantly and read the list before the refresh landed. One run
failed, the next passed. Fixed to wait for the edit to actually appear.
A harness that can report a false failure will eventually report a false pass.

## Task 16 — the one bold element

Each past day in the month grid carries a 2px rule: `--ok` if the overall
habit run held that day, `--bad` if it broke, nothing if the day was paused
or predates his first habit. A month grid is the most conventional component
in the whole app; a month grid that shows the shape of his habit run is
something no off-the-shelf calendar does.

`streak.js`'s overall classifier was **extracted and exported** rather than
reimplemented -- a boolean copy of a three-way verdict would silently turn
every paused day into a miss, which is the entire reason that verdict has
three values. Built last, on purpose, so it could be deleted without
disturbing anything.

`box-shadow: inset`, not `border-bottom`: a border changes the cell's box and
would shift every day number by two pixels on tinted days only.

## 2026-11-27 -- To-do row Back button removed

Removed the per-row "Back" (send to Tasks) button from To-do rows in `client/ui/todo.js`; dragging a task to the Tasks card does the same job. The recurring-task sheet's "Back" (return to the list) is unchanged. 788/788 tests pass; deployed and the live bundle no longer contains `todo-back`.

## 2026-12-17 — app-wide usability pass, in review

Approved: preserve Home, check every app against a public-release standard, keep access private. Four tabs, Mail/temporary addresses, finance heart, app-specific settings, inline child tasks, milestone colors and group freezes are implemented. Added navigation checks and overlapping freeze regression. First review raised authentication expiry and discarded drafts; 52b5a4a and 4ddda55 address these. Verify the final preview, finish open reviews and recheck before production. Last live release 2e4dda05.

2026-12-18: b25a1ac aligns app entrances with the Home slide, restores the habit press without a motion preference gate, softens streak feedback, settles cancelled drags back into their original slots, and adds Select/Done to phone Mail. Focused Mail tests pass. Production still needs visual verification and the Tier B review.

2026-12-18: Motion and phone Mail polish deployed to production (1a85d7d9; rollback 98f9e184). Preview and production launch checks passed. Separate review is optional per Samuel.

2026-12-18: Phone Mail now selects on hold with one row of actions. Net worth waits for quote lookup before showing price warnings. Phone browser tests passed hold, scroll cancellation, selection, opening, and action layout. Net worth passed delayed success and failure checks. Full suite passed; preview launch sign-in hit HTTP 429 after the previous release’s rate-limit probe. Production untouched. Retry the unchanged ship after the login window expires.

2026-12-18: Retried after the preview login cooldown. Phone Mail and Net worth fixes shipped as 655ab9ee. Preview and production launch checks passed. Rollback: 1a85d7d9.

2026-12-18: 1a0fd44 compacts desktop habits, moves internal scrolling to the task list, and adds separate device settings for Gym and Bodyweight. Multiplayer is pending confirmation of Andrew's live hosting. The existing Apple Pay Shortcut accepts expense records only; Apple documents its tap trigger, not online purchases. No universal online feed has been verified.

2026-12-18: Compact Habits and separate workout switches shipped as e489b996 after preview and production launch checks passed. Laptop fixture verified all eight habits fit. Rollback: 655ab9ee. Preview login probes now reset preview counters after each run.

2026-12-19: 8d210b2 built a session-gated habit-sharing relay plus invite management and summary UI. Guest keys and invites only authorize a single pairing and only signed-in Samuel can make an invite. Andrew uses the existing Pages build bridge for private sync and a separate route for summaries.

2026-12-19: Settings > Manage habits > Habit day starts at shipped in 3ee1ab50 (rollback f4eade42). Synced local time defaults to midnight. Existing entries and task dates stay put. Suite, preview and production launch passed. Headless browser tested failed save, retry, late tick and rollover. Widget built; laptop offline, install pending.

2026-12-19: Laptop widgets updated to 0d493f5. Both share a cache that now keeps the habit day start and pulls once from the beginning to recover previously skipped settings. Verified installed bundles and isolated rollover and offline writes. No desktop restart.

## 2026-12-23 Gemini registration fixed

Real Gemini setup failed with "The Google redirect URL was rejected by the server". Cause: Gemini registers six callbacks (three relay hosts, `/r/` and `/a/`) and one refused address refuses the whole request. `trimRegistration` keeps only the production `/r/` one. Known open risk on Google's side: some setups end at "Cannot Complete Request" with no token call.

2027-01-01 Learn shipped from 51cf248 as 24b5c312, rollback d482981c. Five owner-only trails, Step 0, 474 stops, video chapters, synced bullet notes, credential links and achievements. 1,011 tests passed. Preview and live launch checks passed, signed-in preview verified note sync between two browsers. Tested 320/390/760/1280 widths. Real-device playback unverified.
