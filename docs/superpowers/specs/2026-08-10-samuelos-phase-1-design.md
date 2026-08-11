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
| **1 (this spec)** | Shell, auth, E2E crypto, sync, backup/export, Habits, Tasks, Settings, 9 AM debrief push |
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
2. enqueues an encrypted upload in a durable outbox,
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

### 2.3 Crypto

**The password is not the encryption key.** This is the single most important
property in the design. Crossposter has the opposite construction — its
`ADMIN_PASSWORD` doubles as the AES key for stored credentials — which means
changing that password silently makes every stored secret undecryptable. That
mistake is not repeated here.

Key hierarchy, all client-side:

```
password
  └─ PBKDF2-SHA256(password, salt_kdf, 600_000)          → masterKey
       ├─ HKDF(masterKey, info="auth")                    → authToken  (sent to server)
       └─ HKDF(masterKey, info="wrap")                    → KEK        (never leaves browser)

DEK = crypto.getRandomValues(32 bytes)                    -- generated once at setup, never changes
  ├─ AES-GCM-wrapped by KEK                               → stored server-side
  └─ AES-GCM-wrapped by recoveryKey                       → stored server-side

recoveryCode (24 printable chars, generated at setup)
  └─ PBKDF2-SHA256(recoveryCode, salt_recovery, 600_000)  → recoveryKey
```

- 600k PBKDF2 iterations is the current OWASP figure for PBKDF2-HMAC-SHA256.
  It is native to WebCrypto, so there is no wasm blob and no external request.
  Cost is roughly one second on a phone, paid only at unlock.
- The server stores a slow hash of `authToken` (PBKDF2, separate salt) — it
  never sees the password, `masterKey`, `KEK` or `DEK`.
- **Changing the password re-wraps the DEK.** It does not re-encrypt any data.
- The recovery code is the only way back in after a forgotten password. Setup
  must display it, require an explicit "I have saved this" acknowledgement, and
  offer a print view. Settings can re-display it (behind a password re-prompt).
- A **verifier** — a known constant encrypted under the DEK — lets the client
  distinguish "wrong password" from "corrupted vault".

**Per-record encryption.** Every record is its own AES-256-GCM ciphertext with a
random 12-byte IV. One large encrypted blob would be simpler but would make
two-device sync impossible: two devices editing different records would clobber
each other wholesale.

**Honest leak profile.** The server learns: how many records exist, of what
type, when each was last touched, and roughly how large each is. It never learns
their contents. This should be stated plainly in the README rather than claiming
the server "knows nothing".

**Auth and decryption are separate gates.** The session cookie proves to the API
that it may hand out ciphertext; the password unlocks the DEK in the browser.
Neither alone is sufficient.

### 2.4 Schema

```sql
CREATE TABLE vault (
  id                        INTEGER PRIMARY KEY CHECK (id = 1),
  kdf_salt                  BLOB    NOT NULL,
  kdf_iterations            INTEGER NOT NULL,
  auth_hash                 BLOB    NOT NULL,
  auth_salt                 BLOB    NOT NULL,
  recovery_auth_hash        BLOB    NOT NULL,
  wrapped_dek_pw            BLOB    NOT NULL,
  wrapped_dek_pw_iv         BLOB    NOT NULL,
  recovery_salt             BLOB    NOT NULL,
  wrapped_dek_recovery      BLOB    NOT NULL,
  wrapped_dek_recovery_iv   BLOB    NOT NULL,
  verifier                  BLOB    NOT NULL,
  verifier_iv               BLOB    NOT NULL,
  created_at                INTEGER NOT NULL
);

CREATE TABLE records (
  id          TEXT    PRIMARY KEY,   -- client-generated UUIDv7
  type        TEXT    NOT NULL,      -- task | habit | habit_entry | habit_pause | project | settings | debrief
  updated_at  INTEGER NOT NULL,      -- ms epoch, client clock
  device_id   TEXT    NOT NULL,
  deleted     INTEGER NOT NULL DEFAULT 0,
  iv          BLOB    NOT NULL,
  ciphertext  BLOB    NOT NULL
);
CREATE INDEX idx_records_updated ON records(updated_at);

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
  debrief_time    TEXT    NOT NULL DEFAULT '09:00',   -- PLAINTEXT, see note
  debrief_enabled INTEGER NOT NULL DEFAULT 1,          -- PLAINTEXT, see note
  timezone        TEXT    NOT NULL DEFAULT 'America/New_York',
  last_sent_at    INTEGER,
  last_result     TEXT
);
```

**`debrief_time` must be plaintext, and this is a deliberate exception.** The
server is what fires the push, and it cannot read the encrypted `settings`
record to learn when. Storing the schedule in ciphertext would make the feature
impossible. A wake-up time is not sensitive in the way task contents are, so it
is stored in the clear; the client writes it here whenever the setting changes
and keeps a copy inside the encrypted `settings` record for UI. **This is the
only user setting that lives in plaintext**, and the README must say so rather
than let it be discovered later.

Only `records` grows. Phases 2–5 add values to `type`, not tables.

### 2.5 Record payloads (plaintext, inside the ciphertext)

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

// type: debrief       (singleton; see 3.6)
{ "tasks": [{ "title": "", "due": "", "scheduled": "" }],
  "habits": [{ "name": "", "lastDone": "", "paused": false }],
  "generatedAt": <ms> }
```

### 2.6 API

| Route | Purpose |
|---|---|
| `POST /api/setup` | First run only. Creates the vault row. 409 once claimed. |
| `POST /api/login` | Body carries `authToken`. Sets session cookie, returns wrapped DEK + salts. |
| | **The recovery code is simply a second password.** Setup derives a second auth token from it, stored as `recovery_auth_hash`; login accepts either and reports `unlockedVia`. This avoids a separate unauthenticated recovery endpoint, and means the recovery path reuses the login path that is already tested. |
| `POST /api/logout` | Revokes this session. |
| `POST /api/password` | Re-wraps the DEK. Body carries new `authToken` + new wrapped DEK. |
| `GET  /api/sync?since=<ms>` | Rows with `updated_at > since`, paginated. |
| `POST /api/sync` | Batch upsert. LWW applied server-side; returns winners. |
| `GET  /api/debrief` | Returns the encrypted `debrief` record. Called by the service worker. |
| `POST /api/push/subscribe` | Stores a push subscription. |
| `POST /api/tick` | HMAC-signed, called by the cron pinger. Not session-gated. |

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

Change password (re-wraps the DEK, no data re-encryption) · re-display and print
the recovery code, behind a password re-prompt · backup export and import ·
debrief time and on/off · day boundary · manage habit pauses · list active
sessions and sign out everywhere.

### 3.5 Backup and restore

**Export:** a single JSON file containing settings, every record, and full habit
history. **Encrypted by default** — restorable with the recovery code, therefore
safe to store anywhere — with an explicit "export decrypted" option for
portability, which warns clearly that the resulting file is plaintext.

**Import:** offers *replace* or *merge*, and shows a count summary
("412 records: 380 unchanged, 20 new, 12 newer in file") before committing.
Merge uses the same LWW rule as sync.

**Backup has no API route, deliberately.** Both directions run entirely in the
browser against IndexedDB, because that is the only place plaintext exists. The
server is never involved in an export and never sees a decrypted one.

### 3.6 Morning debrief push

Pages Functions cannot run cron, so a separate `cron-pinger/` Worker is
**dashboard-pasted**, exactly as Soda City Cubing's is. It calls
`POST /api/tick` with an HMAC signature every minute; the app decides whether
the debrief is due for the configured time and 204s if not.

Delivery path, preserving E2E end to end:

1. The browser maintains an encrypted **`debrief` record** — a compact
   projection of incomplete tasks (with their dates) and habits (with last
   completion). Refreshed on every mutation.
2. `/api/tick` fires, sees the configured time has arrived, and **the server**
   sends a web push with an **opaque payload** — it carries no content, because
   the server has none to give. (The app cannot send this itself: it is closed.)
3. The service worker wakes, opens IndexedDB, retrieves the DEK stored as a
   **non-extractable `CryptoKey`**, fetches `/api/debrief`, decrypts it, and
   does the date arithmetic *at push time*.
4. It renders a real notification: "3 overdue · 2 due today · 4 habits left".

Because step 3 computes against `Date.now()` rather than reading a pre-rendered
string, **a stale snapshot still produces a correct notification** — a task due
tomorrow correctly becomes "due today" without the app being opened.

If the DEK is absent (signed out) or the session has expired, it degrades to a
bare "Debrief ready" nudge.

**iOS constraints:** web push requires the PWA be installed to the home screen.
Installed PWAs are exempt from the 7-day storage eviction that would otherwise
destroy the stored key. Both facts must be surfaced in onboarding.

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
| Wrong password | Distinguished from a corrupt vault by the verifier; distinct messages. |
| One record fails to decrypt | **Do not blank the app.** Render that row as damaged, log it, continue. One bad row must never brick the dashboard. |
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
- `crypto` — key derivation, wrap/unwrap, record encrypt/decrypt
- `merge` — LWW resolution including tombstones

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

1. **Losing both the password and the recovery code is total, permanent data
   loss.** There is no reset path and cannot be one.
2. **The all-habits streak is brittle by design.** One missed habit on a
   ten-habit list ends the run. Mitigated only by the new-habit and pause rules
   above.
3. **Phase 5 will never have server-side email search**, because inbound SMTP is
   plaintext at the server and must be envelope-encrypted at ingest.
4. **Balances, spot prices and follower counts can only refresh while the app is
   open**, except where a value is public enough to poll server-side in
   plaintext (follower counts qualify; wallet balances do not).
