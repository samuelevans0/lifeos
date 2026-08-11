# Build log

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

## Task 6: The crypto layer

- `client/core/crypto.js`: The E2E key hierarchy root. Every task, habit and
  note downstream is encrypted with the key this module derives. Zero
  runtime dependencies — native WebCrypto (`crypto.subtle`) only.
- **The password is not the encryption key.** A random 256-bit data key
  (DEK) is generated once via `generateDek()` and encrypts every record.
  The DEK is stored *wrapped* (AES-GCM) under a key derived from the
  password (`kekFrom`). Changing the password re-wraps the DEK — it never
  re-encrypts a single record. (Sibling project Crossposter has the
  opposite, broken construction; this module deliberately avoids it.)
- Key hierarchy: `deriveMasterKey(password, saltKdf, iterations)` (PBKDF2-
  SHA256, iteration count supplied by the caller — 600,000 in production,
  not hardcoded here) → `deriveSubkey(masterKeyBytes, info)` (HKDF-SHA256)
  splits the master key into two **independent** subkeys via distinct
  `info` strings: `"samuelos:auth"` (sent to the server at login, via
  `authTokenFrom`) and `"samuelos:wrap"` (used locally only, via
  `kekFrom`, never leaves the client). The server can never derive the
  wrapping key from what it's handed at login.
- `wrapDek`/`unwrapDek` (AES-GCM around the KEK) and `encryptRecord`/
  `decryptRecord` (AES-GCM around the DEK, JSON in/out) both go through a
  private `seal`/`open` pair that generates a **fresh random IV per call**
  — GCM IV reuse is catastrophic, so this is not exposed for callers to
  get wrong.
- `importDek(dekBytes, extractable=false)` defaults to non-extractable:
  Task 19's service worker holds this key in IndexedDB to decrypt the
  morning debrief, and non-extractable means injected script can use the
  key but can never read its raw bytes back out.
- `makeVerifier`/`checkVerifier`: encrypts a fixed constant under the DEK;
  checking with the wrong key fails the GCM auth tag (caught, returns
  `false`) rather than throwing, distinguishing "wrong password" from
  "corrupted data" at the unlock screen.
- `generateRecoveryCode()`: 24 chars of Crockford base32 (32-char alphabet,
  excludes I, L, O, U — characters people mistranscribe from a printed
  code), grouped `XXXX-XXXX-XXXX-XXXX-XXXX-XXXX`. 256 mod 32 = 0, so the
  byte-to-alphabet mapping introduces no bias.
- `toHex`/`fromHex`/`toB64`/`fromB64`: byte/string encoding helpers used
  throughout.
- Tests: `npx vitest run --project client crypto` — 21 passed.
  - Encoding (2): hex and base64 round-trip.
  - Key derivation (5): deterministic for same password+salt, differs for
    different password, differs for different salt, auth/wrap subkeys are
    provably distinct, auth token is 64 hex chars.
  - Data key wrapping (4): round-trips through the password path, fails to
    unwrap with the wrong key, **password change re-wraps the same DEK
    unchanged** (the core design property), recovery-code path wraps too.
  - Record encryption (4): round-trips an object, fresh IV per call
    (different ciphertext for identical plaintext), rejects tampered
    ciphertext, survives unicode.
  - Non-extractable import (1): `crypto.subtle.exportKey("raw", key)`
    rejects.
  - Verifier (2): accepts right key, rejects wrong key without throwing.
  - Recovery code (3): 24 chars / six groups of four, excludes I/L/O/U
    over 50 draws, differs every call.
- Full suite: `npx vitest run` — 109 passed (84 prior + 21 + 4 server
  already counted above — no regressions).
