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
  - `"monthlyNth"`: Find the nth occurrence of a weekday in the next month.
    SKIPS months lacking that nth occurrence (e.g., 5th Tuesday searching
    forward 48 months until found). Returns null for empty weekday list.
    Implemented via `nthWeekdayOfMonth` helper.
  - `"yearly"`: Add a year, clamping 29 Feb in leap years to 28 Feb in
    common years (same clamping logic as `monthlyDate`).
- Private helpers:
  - `pad(n)`: Zero-pad to 2 digits.
  - `build(y, m, d)`: Construct ISO date string from parts.
  - `shiftMonths(iso, count)`: Month arithmetic with clamping.
  - `nthWeekdayOfMonth(year, month, weekday, nth)`: Returns the ISO date
    of the nth occurrence of weekday in a month, or null if it doesn't exist.
- Defensive: unrecognised `kind`, null rule, and empty `weekdays` arrays
  all return null (no throwing).
- Tests: `npx vitest run --project client repeat` — 20 passed (days with
  month crossing, weekdays with wrapping and single weekday, weeks, monthlyDate
  with clamping and leap year, monthlyNth with skipping, yearly with clamping,
  unknown kind). Full client suite: 41 passed (both civil and repeat).
- Commit: `694e6a6` "feat: repeat engine with month clamping and nth-weekday skipping"
