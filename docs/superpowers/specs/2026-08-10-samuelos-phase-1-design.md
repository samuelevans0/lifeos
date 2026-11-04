# SamuelOS — Phase 1 design

**Date:** 2026-08-10
**Status:** Approved (brainstorm complete, awaiting spec review)
**Scope of this document:** Phase 1 only. Later phases are sketched for context
but are not specified here.

---

## 1. What SamuelOS is

A private, single-user dashboard and personal OS webapp at **`os.374585.xyz`**.
Desktop first, mobile friendly, installed as a PWA on both. It has two parts: a
**dashboard** of always-visible cards, and a **dock** of openable apps.

It exists only for Samuel. There are no other users, no sharing, no signup.

### Full product surface (all phases)

| Dashboard cards | Dock apps |
|---|---|
| Habits, Tasks, Calendar, Email, Finances, Socials, CubingClubs.net club count | Notes, Calendar, Temp Mail, Cubing Timer, Settings |

### Phase map

| Phase | Contents |
|---|---|
| **1 (this spec)** | Shell, auth, sync, backup/export, Habits, Tasks, Settings, 9 AM debrief push |
| 2 | Finances (fiat, precious metals, crypto) + read-only widgets (CubingClubs count, Soda City countdown, socials) |
| 3 | Calendar app + dashboard card |
| 4 | Notes (Obsidian-lite) |
| 5 | Absorb My Email and Tempmail |
| 6 | CStimer-based cubing timer (not yet specified by Samuel) |

Each phase gets its own spec, plan and build cycle. Phase 1 is deliberately a
**spine**: later phases add record *types* and *cards*, not new architecture.

---

## 2. Architecture

### 2.1 Stack

Cloudflare Pages in **advanced mode** (`src/` → `public/_worker.js`) plus D1 —
the same build style as Freehold, My Email and Undercut. Zero runtime
dependencies in the browser. No external font, script, stylesheet or data
requests from the page, ever.

- Pages project: `samuelos`
- D1 database: `samuelos-db`, binding `DB`
- Cron pinger: a separate `cron-pinger/` Worker, dashboard-pasted
- Custom domain: `os.374585.xyz`

**This project is deployed.** It cannot deliver a morning push unless it is
live. It is private, password-gated, and noindexed in three layers (meta,
robots.txt, and `X-Robots-Tag` **set in the Worker** — Pages advanced mode
ignores `_headers` for assets served via `env.ASSETS.fetch`).

### 2.2 Local-first data flow

IndexedDB in the browser is the source of truth. Every mutation:

1. writes to IndexedDB immediately (UI updates with no network wait),
2. enqueues the record for upload in a durable outbox,
3. drains the outbox when online, with exponential backoff.

Pulls happen on load, on window focus, and on a 5-minute timer.

**Conflict resolution: last-write-wins per record**, comparing `updated_at`
(client clock, ms) and tiebreaking on `device_id` string comparison so the
outcome is deterministic on both devices. Deletes are **tombstones** — a row
with `deleted = 1` — because without them a delete on the phone would resurrect
from the desktop on the next pull.

This is correct-enough because there is exactly one user, who edits one device
at a time. It is not a CRDT and does not attempt to merge concurrent edits to
the same record; the later write wins wholesale.

### 2.3 Authentication

**Records are stored as plaintext JSON.** The app is protected by a password, a
90-day session cookie, three-layer noindex, and TLS — the same model as MAIL,
Tempmail and Undercut.

Password handling:

- The password travels over TLS and is hashed **server-side** with
  PBKDF2-HMAC-SHA256 at 600,000 iterations against a per-vault random salt.
  600k is the current OWASP figure; it is native to WebCrypto, which workerd
  provides, so there is no wasm blob and no dependency.
- Comparison is constant-time.
- **There is no recovery code, and none is needed.** Samuel owns the D1
  database, so a forgotten password is fixed by updating the vault row directly
  with wrangler. `docs/DEPLOY.md` documents the exact command. That escape
  hatch is the practical dividend of not encrypting end-to-end, and the README
  should say so plainly rather than leaving it to be discovered.

**Honest security posture.** The server can read everything. Anyone with the
password, or with access to the Cloudflare account, can read everything. This
protects against a stranger finding the URL; it does not protect against a
database leak. State it in the README in those words — an app that overclaims
its privacy is worse than one that is candid about it.

### 2.3a Keeping end-to-end encryption reversible

E2E was considered and rejected for Phase 1 (rationale in §8), but the decision
is deliberately **not** one-way. Two constraints preserve the option at
essentially zero cost today:

1. **The record `body` is opaque to the server.** Server code stores and returns
   whole records; it never queries inside a body — no `json_extract` in a
   `WHERE` clause, no server-side filtering or search on record contents. There
   is **exactly one documented exception**, the debrief composer (§3.6), and it
   is confined to a single module.
2. **All record-shaped logic lives in pure modules** under `client/core/`
   (`streak`, `sort-tasks`, `repeat`, `civil`) that both the browser bundle and
   the Worker bundle import. Nothing about them assumes which side is running.

Hold that line and adding E2E later is: change what `body` holds at two
serialization points (`src/db/records.js`, `client/core/store.js`), add key
management, move the debrief composer from the Worker to the service worker,
and run a one-time re-encryption pass. Let server code start reaching into
bodies and every such site becomes retrofit cost instead.

### 2.4 Schema

```sql
CREATE TABLE vault (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash   TEXT    NOT NULL,
  password_salt   TEXT    NOT NULL,
  kdf_iterations  INTEGER NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE TABLE records (
  id          TEXT    PRIMARY KEY,   -- client-generated UUIDv7
  type        TEXT    NOT NULL,      -- task | habit | habit_entry | habit_pause | project | settings
  updated_at  INTEGER NOT NULL,      -- ms epoch, client clock
  device_id   TEXT    NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  body        TEXT    NOT NULL       -- JSON. OPAQUE to the server: see 2.3a
);
-- Compound: the sync cursor is the pair (updated_at, id), so this index
-- satisfies both the seek and the sort. See schema.sql for the full rationale.
CREATE INDEX idx_records_updated_id ON records(updated_at, id);

CREATE TABLE sessions (
  token       TEXT    PRIMARY KEY,
  device_id   TEXT    NOT NULL,
  label       TEXT,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE push_subscriptions (
  id          TEXT    PRIMARY KEY,
  endpoint    TEXT    NOT NULL UNIQUE,
  p256dh      TEXT    NOT NULL,
  auth        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE debrief_state (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  debrief_time    TEXT    NOT NULL DEFAULT '09:00',
  debrief_enabled INTEGER NOT NULL DEFAULT 1,
  timezone        TEXT    NOT NULL DEFAULT 'America/New_York',
  last_sent_at    INTEGER,
  last_result     TEXT
);
```

`debrief_state` holds the push schedule the cron tick reads. It duplicates
`debriefTime` from the `settings` record deliberately: the tick must answer
"is it time?" on every minute-firing without deserialising a record, and the
settings record remains the UI's source of truth. The client writes both on
change; if they ever disagree, **`debrief_state` is what actually fires** and
the UI should surface that value.

Only `records` grows. Phases 2–5 add values to `type`, not tables.

### 2.5 Record payloads (the JSON stored in `body`)

```jsonc
// type: task
{ "title": "", "notes": "", "due": "2026-08-12" | null,
  "scheduled": "2026-08-12" | null, "project": "<project-id>" | null,
  "repeat": <RepeatRule> | null, "completedAt": <ms> | null, "createdAt": <ms> }

// RepeatRule
{ "kind": "days" | "weekdays" | "weeks" | "monthlyDate" | "monthlyNth" | "yearly",
  "n": 3, "weekdays": [1,3,5], "nth": 2, "anchor": "date" | "completion" }

// type: habit
{ "name": "", "kind": "check" | "quantity", "target": 8, "unit": "glasses",
  "order": 0, "createdOn": "2026-08-10", "archived": false }

// type: habit_entry   (one per habit per day)
{ "habitId": "", "date": "2026-08-10", "value": 1 }

// type: habit_pause
{ "habitId": "<id>" | "ALL", "reason": "", "from": "2026-08-10", "to": null }

// type: project
{ "name": "", "order": 0 }

// type: settings      (singleton)
{ "debriefTime": "09:00", "debriefEnabled": true, "dayBoundary": "00:00",
  "timezone": "America/New_York" }
```

There is no `debrief` record type. The server composes the notification
directly from `task`, `habit`, `habit_entry` and `habit_pause` rows at send
time (§3.6) — the projection blob only existed to feed a service worker that
could decrypt, and nothing needs decrypting now.

### 2.6 API

| Route | Purpose |
|---|---|
| `POST /api/setup` | First run only. Sets the password, creates the vault row. 409 once claimed. |
| `POST /api/login` | Body carries the password. Sets the session cookie. |
| `POST /api/logout` | Revokes this session. |
| `GET  /api/sessions` | Lists active sessions. |
| `POST /api/sessions/revoke-all` | Signs out every device. |
| `POST /api/password` | Changes the password. Requires the current one. |
| `GET  /api/sync?since=<ms>` | Rows with `updated_at > since`, paginated. |
| `POST /api/sync` | Batch upsert. LWW applied server-side; returns winners. |
| `GET/POST /api/debrief-settings` | Reads and writes the plaintext push schedule. |
| `POST /api/push/subscribe` | Stores a push subscription. |
| `POST /api/tick` | HMAC-signed, called by the cron pinger. Not session-gated. |

There is no `GET /api/debrief`: the service worker no longer fetches and
decrypts a blob, because the push payload now carries the rendered text.

**D1 has a 100-bound-parameter limit per statement** — My Email hit this in
production where local SQLite could not reproduce it. All batch operations in
`/api/sync` must chunk.

`/api/tick` sits outside the session gate by necessity. Undercut's review found
that if this is accidentally caught by the origin check or session middleware,
the product silently stops working with nothing visibly broken. It needs its own
explicit test proving it is reachable unauthenticated but rejects a bad HMAC.

---

## 3. Features

### 3.1 Shell

**Header:** a large, bold, time-aware greeting — "GM, Samuel" — switching
GM / GA / GE / GN by local hour. This is the one loud element in the interface;
everything else is deliberately quiet.

**Desktop:** a content-driven column grid. Phase 1 ships only Habits and Tasks,
so they fill the width; later phases add columns until the layout reaches the
sketched four tall columns plus a narrow stacked fifth. **Cards are viewport
height and scroll internally — the page itself never scrolls.**

**Mobile:** a single scrolling column, cards full-width, dock pinned to the
bottom. Card order matches the sketch: Habits, Tasks, then later phases.

**Dock:** a thick rule, then five square tiles — Notes, Calendar, Temp Mail,
Timer, Settings. **The dock is built in Phase 1** with only Settings live; the
other four render as visibly inert placeholders. Building the chrome once means
later phases fill a slot rather than renegotiating the shell.

**Habits sits above Tasks**, per the sketch. This reverses the order in the
original written brief; the sketch is authoritative.

### 3.2 Habits

Ordered list, drag to reorder, order persisted. Each habit is either a
**checkbox** or a **quantity** with a target and unit. Quantity habits accept a
quick increment and a direct entry.

Card headline is the **overall streak**; each habit shows its own streak
beneath. A compact 30-day grid at the bottom of the card shows the actual
record, so the history stays visible rather than collapsed into one number.

**Streak rules:**

- A habit's day is complete when a checkbox is ticked, or when a quantity habit
  reaches its target. Partial quantities are recorded but do not complete the
  day.
- **The overall streak requires every non-paused, non-archived habit to be
  complete that day.** No exceptions, no threshold. This was chosen deliberately
  over a core-habits variant.
- A **newly added habit counts only from its `createdOn` date.** It cannot
  retroactively break an existing run.
- **A paused habit leaves the "all habits" requirement while paused** —
  otherwise a pause would be indistinguishable from a miss.
- During a pause, a miss does not break the habit's own streak, and a completion
  still increments it.
- Pauses are per-habit or `ALL`, require a reason, and take an optional end
  date. An open-ended pause runs until cleared.
- Day boundary is configurable, default midnight local.
- There is **no streak restore or repair** — an explicit requirement.

### 3.3 Tasks

Add button pinned to the top of the card. The editor takes title, due date,
scheduled date, repeat rule, project, and notes.

**Semantics:** a *due date* is a hard deadline that can go overdue. A *scheduled
date* is the day the work is intended, and never goes overdue — it rolls
forward. A task may carry both.

**Sections, in this order:**

1. Overdue
2. Due today
3. Scheduled today
4. Scheduled (future)
5. Projects

One-time and repeating tasks both disappear from the list when checked off.
A repeating task reappears at its next computed occurrence.

**Repeat anchoring** is a first-class choice in the editor, because the two
behaviours are genuinely different and guessing wrong is quietly infuriating:

- `anchor: "date"` — the next occurrence is computed from the previous *due
  date* (rent on the 1st is still the 1st, even if paid late).
- `anchor: "completion"` — computed from the *completion timestamp* (water the
  plants three days after you last did).

Vocabulary: every N days, specific weekdays, every N weeks, monthly on a date,
monthly on the nth weekday, yearly. All expansion happens **in the browser** —
the server cannot read a repeat rule.

**Projects are labels**, not containers. They have no completion state and no
dedicated page. Undated tasks group under their project name in the Projects
block; any task carrying a date climbs into the sections above and displays its
project as a chip.

### 3.4 Settings

Change password (requires the current one) · backup export and import ·
debrief time and on/off · day boundary · manage habit pauses · list active
sessions and sign out everywhere.

### 3.5 Backup and restore

**Export:** a single JSON file containing settings, every record, and full habit
history, as plain JSON. The file is **not encrypted** and the export UI says so
in those words — it is a readable copy of everything, so where it gets stored
matters.

**Import:** offers *replace* or *merge*, and shows a count summary
("412 records: 380 unchanged, 20 new, 12 newer in file") before committing.
Merge uses the same LWW rule as sync.

**Backup has no API route.** Both directions run in the browser against
IndexedDB, which already holds the complete local-first dataset — adding a
server route would duplicate the sync endpoint for no gain.

### 3.6 Morning debrief push

Pages Functions cannot run cron, so a separate `cron-pinger/` Worker is
**dashboard-pasted**, exactly as Soda City Cubing's is. It calls
`POST /api/tick` with an HMAC signature every minute; the app decides whether
the debrief is due for the configured time and 204s if not.

Delivery path:

1. `/api/tick` fires, reads `debrief_state`, and sees the configured local time
   has arrived and nothing was sent yet on this civil day.
2. **The server composes the notification itself**, reading `task`, `habit`,
   `habit_entry` and `habit_pause` rows and running them through the same pure
   `sort-tasks` and `streak` modules the UI uses. This is the single documented
   exception to the "`body` is opaque to the server" rule in §2.3a, and it lives
   in one module (`src/debrief.js`) so a later E2E retrofit has exactly one
   place to move.
3. It sends a web push whose payload carries the rendered title and body.
4. The service worker displays it. It does no computation and holds no state.

The date arithmetic happens at **send** time against the current civil day in
the configured timezone, so the text is always correct for the moment it
arrives — "3 overdue · 2 due today · 4 habits left".

**iOS constraint:** web push requires the PWA be installed to the home screen.
Surface that in onboarding, because notifications silently never arrive
otherwise.

Default 9:00 AM, `America/New_York`.

---

## 4. Design language

**Console tokens, new spatial language.** The palette and type come from the
existing `console.css` chassis so the family holds together and the Phase 5 MAIL
absorption stays cheap; the layout system is genuinely different — a dashboard
grid, not Console's tool-panel arrangement.

- Ground `#101312`, panel `#181c1a`, line `#2a302c`, ink `#d6dbd2`, dim `#7d857c`
- Status: ok `#8fd460`, bad `#ff6b57`, warn `#ffb454`
- One accent for SamuelOS, driving interactive chrome only
- Mono for all data, system sans for prose
- Dark only

Samuel's Canva sketches are black-on-white; that is **placeholder art**, confirmed,
not a light-mode decision.

**Typography.** The greeting uses **Space Grotesk Bold**, self-hosted at
`public/fonts/display.woff2` — chosen by Samuel on 2026-08-10 over Bricolage
Grotesque and Instrument Sans. It is the proportional sibling of Space Mono, so
it sits naturally beside the mono used for all data, and it avoids the
convergent geometric defaults (Poppins, Inter, Montserrat and company) that his
preferences rule out as an AI tell. Everything else uses Console's system sans
and mono. **No external font requests, ever.**

---

## 5. Error handling

| Condition | Behaviour |
|---|---|
| Wrong password | 401 with a generic message; no distinction between "no vault" and "wrong password" in the response. |
| One record fails to parse | **Do not blank the app.** Render that row as damaged, log it, continue. One malformed `body` must never brick the dashboard. |
| Offline | Outbox persists in IndexedDB; retries with exponential backoff. UI shows a quiet sync indicator, never a blocking error. |
| Sync conflict | Resolved by LWW silently. Not surfaced. |
| Push send failure | Logged to `debrief_state.last_result`, surfaced in Settings if the last run failed. Never silently swallowed inside `ctx.waitUntil`. |
| Session expired mid-use | Local data still readable; sync pauses and prompts re-login. |
| Corrupt import file | Validated fully before any write; rejected atomically with a reason. |

---

## 6. Testing strategy

`vitest` with `@cloudflare/vitest-pool-workers`, following house convention.

**Pure modules, tested in isolation** — each is independently understandable and
independently testable:

- `streak` — overall and per-habit streak computation
- `repeat` — next-occurrence expansion for all six repeat kinds and both anchors
- `sort-tasks` — the five-section ordering
- `merge` — LWW resolution including tombstones
- `debrief` — composing the notification text from records

**Known hazard, called out deliberately:** plan-authored tests share the plan's
blind spots. Undercut's build found seven bugs in plan-supplied code, six of them
in regexes, *none* caught by the tests written alongside them. The `streak` and
`repeat` modules are where that risk concentrates here, so their test suites must
include hostile cases written independently of the implementation:

- DST transitions in both directions
- a non-midnight day boundary crossing local midnight
- a pause that starts and ends mid-streak
- a habit created partway through an existing run
- travel across timezones between two completions
- monthly-on-the-31st in February
- monthly-on-the-5th-Tuesday in a month that has four

**API routes** get their own tests, including the explicit proof that
`/api/tick` is reachable without a session but rejects a bad HMAC.

**UI is verified by screenshot, not tests**, via a project-local
`scripts/shot.mjs` that logs in and carries the session cookie — the shared
`Websites/screenshot.js` cannot authenticate and would only ever capture the
login form. Every screen gets captured, not just the first: Console's build
shipped a nav regression because only the login page was screenshotted.

---

## 7. Out of scope for Phase 1

Finances, Calendar, Email, Notes, Temp Mail, Socials, the CubingClubs counter,
and the cubing timer. Their dock tiles and dashboard slots exist as inert
placeholders; their record types do not.

Also explicitly not built: streak restore, multi-user anything, sharing, and any
server-side search.

---

## 8. Consequences accepted

These follow from decisions Samuel made knowingly and are recorded so they are
not relitigated mid-build:

1. **No end-to-end encryption.** Decided 2026-08-11, reversing the 2026-08-10
   choice, after the tradeoff was laid out concretely. The reasoning that
   settled it:
   - The permanent cost was **no server-side email search, ever** — inbound SMTP
     arrives as plaintext, so Phase 5 would have to envelope-encrypt at ingest
     and could never index. For a daily-driver mail client that is a limitation
     felt every day.
   - The security gain was **narrower than it appears**. E2E in a web app you
     serve yourself protects against a database leak, but not against account
     compromise: whoever controls the Cloudflare account serves the JavaScript
     that does the encryption, and can simply capture the password on the next
     login. That is why Signal ships a native app rather than a website.
   - The realistic threat — a stranger reaching the URL — is gated identically
     by the password either way.
   - Secondary costs avoided: background polling of balances and prices keeps
     working, backups stay readable, debugging stays possible, and every future
     phase avoids a "what can the server see?" negotiation.

   **What is accepted in exchange:** the server can read everything, and so can
   anyone with the password or the Cloudflare account. A D1 leak is a real data
   leak. The README states this plainly rather than overclaiming.

2. **The decision is deliberately reversible** — see §2.3a. The `body`-is-opaque
   rule and the pure-module discipline keep a later retrofit to two
   serialization points, key management, moving one debrief module, and a
   one-time re-encryption pass. The two places a retrofit would still hurt are
   email search and background polling, because by then they are capabilities
   in use rather than features not yet built.

3. **The all-habits streak is brittle by design.** One missed habit on a
   ten-habit list ends the run. Mitigated only by the new-habit and pause rules
   above.

4. **A forgotten password is recoverable** by editing the vault row directly
   with wrangler — documented in `docs/DEPLOY.md`. This is a genuine dividend of
   not encrypting end-to-end and did not exist under the previous design.
