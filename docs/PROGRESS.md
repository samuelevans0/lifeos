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
    Search bound scales with n (`Math.ceil(48 / n)` iterations to maintain
    ~4-year search window regardless of month increment).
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
- Tests: `npx vitest run --project client repeat` — 24 passed.
  - Original 20: days (month crossing, default n), weekdays (wrapping, single,
    empty), weeks, monthlyDate (clamping, leap year, year boundary), monthlyNth
    (next month, skipping), yearly (clamping), unknown kind.
  - Review fixes (4 new): monthlyDate with n:2 (year boundary), monthlyNth
    with current-month check and n:2 (bi-monthly), yearly with n:3. monthlyNth
    now correctly returns same-month occurrences if strictly after fromIso.
  - Full client suite: 45 passed (21 civil + 24 repeat). Full project: 49 passed.
- Commits: `694e6a6` (initial); `3b3f409` (docs); `[fix-sha]` (fixes for
  monthlyNth current-month check, n-parameter testing, and search-bound scaling)
