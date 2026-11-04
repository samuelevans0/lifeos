# SamuelOS Phase 3 — Calendar

Status: design, 2026-08-20. Follows Phase 1 (spine, 22 tasks) and Phase 1.1
(task/habit UI rework, 13 tasks), both deployed and in daily use.

Phase 3 fills two of the shell's empty slots at once: the **Calendar dock
tile** (currently an inert placeholder reading "Calendar — Phase 3") and a
**Calendar dashboard card** (the shell currently mounts two cards of the
sketched five).

---

## 1. Scope

**In:**

- A new record type, `event`, owned and edited inside SamuelOS.
- A read-only **subscribed feed**: one `.ics` URL (Apple or Google "public
  calendar" style) whose events appear alongside his own but cannot be edited
  here.
- A **dock app** at `#/calendar`: month grid with an agenda beneath it.
- A **dashboard card**: agenda-style, today plus what is next.
- A **Settings section** to paste, test, and remove the feed URL.
- Tasks that carry a `due` or `scheduled` date surfacing on the calendar,
  read-only.

**Out, deliberately:**

- Writing back to Apple or Google. Chosen by Samuel on 2026-08-20 over both
  two-way options; iCloud CalDAV in particular is undocumented and breaks
  without notice.
- Invitations, attendees, free/busy, RSVP.
- More than one subscribed feed (the storage is keyed for N; the API refuses
  the second one for now).
- Alarms/VALARM. Push already exists for the 9 AM debrief; hanging a second
  notification pathway off feed events is its own phase.

---

## 2. Decisions Samuel made

| Decision | Value |
|---|---|
| Event source | Own events **plus** a read-only subscribed `.ics` feed |
| Dock app main view | Month grid, agenda list beneath, tap a day to filter |
| Ship | Deploy to `samuelos.pages.dev` once green |

## 3. Decisions I made on his behalf

He handed over the wheel mid-brainstorm ("just let me walk away from my
computer and let you build"). These are mine, and every one is cheap to
reverse:

1. **The calendar is an overlay at `#/calendar`, not a screen swap.** Same
   mechanism Settings uses, for the same documented reason: re-rendering the
   shell tears down the exact DOM node `wireSync()`'s closures hold, and the
   sync-status line silently stops updating.
2. **Feed events are never stored as `records`.** They are derived, not his,
   and re-derivable. Putting them in `records` would push someone else's data
   through his sync, his backups and his export.
3. **A month is always six rows.** The grid never changes height between
   months, so `‹ ›` does not make the agenda jump around underneath.
4. **Due/scheduled tasks appear on the calendar** as read-only markers.
   Cheap — they are already in the store — and it is most of what makes an
   in-app calendar better than the one already on his phone.
5. **Habit-day tinting** (§9.4) — the one non-obvious visual element. Flagged
   here because it is the piece most likely to be wrong, and it is built last
   so it can be cut without disturbing anything.

---

## 4. Why the feed has to be fetched by the Worker

`public/index.html` sets `connect-src 'self'`. A browser `fetch()` to
`https://p12-caldav.icloud.com/published/...` is blocked outright, and the
failure is quiet in exactly the way the vault already records for fonts and
CDN scripts.

Loosening the CSP to allow one calendar host is not an option worth taking:
it would have to name a host that varies by provider, and it widens the policy
of a private app permanently to save a proxy endpoint.

**So the Worker fetches it.** That is a constraint, not a preference, and it
settles three other questions at once:

- The URL is effectively a **bearer secret** — anyone holding it can read the
  calendar. Server-side means it is never in a client bundle or a URL bar.
- The feed can be refreshed **when no browser is open**, off the existing
  `/api/tick` cron.
- The parse happens once, on one machine, rather than on every device.

### 4.1 This must not become an open proxy

An endpoint that fetches an arbitrary caller-supplied URL is server-side
request forgery, and the fact that a session gate stands in front of it is a
mitigation, not a fix. So the URL is **registered, not passed**: it is stored
server-side and `POST /api/calendar-feed/refresh` takes **no URL argument at
all**. The Worker can only ever fetch a URL that a previously authenticated
request deliberately saved.

On registration the URL is validated: `https:` only (`webcal:` is rewritten to
`https:`, which is all `webcal:` ever means), no credentials in the userinfo
component, and the host must not resolve to a literal address — literal IPs,
`localhost`, and `.local` are rejected by pattern before any fetch happens.

### 4.2 Which means it cannot live in a record body

The Phase 1 spec's standing discipline is that `records.body` is **opaque to
the server** outside `src/debrief.js`, and the build's verification checklist
greps for violations. The Worker needs this URL, so it cannot go there.

There is already a precedent for exactly this shape: `debrief_state` holds
`debrief_time` in plaintext columns *because the cron tick has to read it
without deserialising a record*. Phase 3 follows it.

```sql
CREATE TABLE calendar_feeds (
  id               TEXT    PRIMARY KEY,
  url              TEXT    NOT NULL,
  label            TEXT    NOT NULL DEFAULT 'Subscribed',
  etag             TEXT,
  last_modified    TEXT,
  events_json      TEXT    NOT NULL DEFAULT '[]',
  expanded_from    TEXT,     -- civil date, inclusive
  expanded_to      TEXT,     -- civil date, inclusive
  event_count      INTEGER NOT NULL DEFAULT 0,
  unsupported_json TEXT    NOT NULL DEFAULT '[]',
  last_attempt_at  INTEGER,  -- heartbeat: written on EVERY attempt
  last_success_at  INTEGER,  -- written only on a 2xx/304
  last_error       TEXT,
  created_at       INTEGER NOT NULL
);
```

`last_attempt_at` and `last_success_at` are separate on purpose, and the
vault note [[A cron-driven feature needs a heartbeat separate from its
outcome]] is why. "The feed has no events this week" and "the feed has been
404ing since Tuesday" look identical from the dashboard otherwise.

---

## 5. Data model

### 5.1 The `event` record

```jsonc
// type: event
{
  "title": "",
  "notes": "",
  "date":    "2026-08-22",            // civil date, first day
  "endDate": "2026-08-22" | null,     // null means same day
  "start":   "14:00" | null,          // null means all-day
  "end":     "15:30" | null,
  "location": "",
  "repeat": <RepeatRule> | null,      // the Phase 1 shape, unchanged
  "createdAt": <ms>
}
```

`RepeatRule` is reused verbatim from tasks. That is the single biggest saving
in this phase: six repeat kinds, their clamping and skipping behaviour, the
empty-`weekdays` guard and the undated-anchor guard are all already built,
already tested, and already had their bugs found.

**Times are wall-clock in his timezone.** There is no per-event timezone
field. He is one person in one place; the setting already exists in `settings`
and `debrief_state`, and a per-event zone would be a field he never sets that
every consumer has to handle.

### 5.2 Validation, at the model and at the form

Mirroring the shape Phase 1.1 settled on for repeat rules — block the save,
do not silently normalise:

- `end` before `start` on the same day → rejected.
- `endDate` before `date` → rejected.
- `start` present but `end` absent → allowed, renders as a start time only.
- `end` present but `start` absent → rejected (an end with no beginning).
- `repeat` present on a multi-day event → rejected for v1. Expanding an
  overlapping multi-day recurrence is a genuinely different algorithm and
  nothing he has described needs it.

Both layers, same as `assertRepeatHasAnchorDate`: the view catches it
synchronously before any side effect and shows a message without clearing what
he typed; the model makes the shape unpersistable regardless of caller.

### 5.3 Expanding his own repeating events

`nextOccurrence(rule, fromIso)` already returns the next date strictly after a
given one, or null. Expansion over a window is therefore a seed and a loop —
no second repeat engine, and no risk of the two disagreeing.

```
expandOwn(event, fromIso, toIso) -> [civil dates]
```

Capped at 400 occurrences per event per window. A daily rule over a year is
365; anything above the cap means a rule shape nobody intended, and returning
a truncated list is better than a hang.

---

## 6. The `.ics` parser (`src/lib/ics.js`)

Pure, dependency-free, no network, no clock. Text in, events out. Every
sharp edge below is a real property of RFC 5545 that a naive `split("\n")`
gets wrong.

1. **Unfold first.** A line beginning with a space or tab is a continuation of
   the previous one. Fold points land mid-word and mid-escape-sequence.
   Unfolding must happen before any parsing, including before `\r\n`
   normalisation is used to find line ends.
2. **Property parameters.** `DTSTART;TZID=America/New_York:20260822T140000` —
   the name, the parameters and the value are three separate things, and a
   parameter value may itself be double-quoted and contain a colon.
3. **Value escaping.** `\\`, `\,`, `\;`, `\n` and `\N` unescape, in that
   precedence. `SUMMARY:Coffee\, then gym` is one event, not two fields.
4. **`VALUE=DATE` means all-day.** `DTEND` on an all-day event is
   **exclusive** — a one-day event ends the following day. Off-by-one here is
   the single most common `.ics` bug and every all-day event in the feed
   would render a day long.
5. Blocks other than `VEVENT` (`VTIMEZONE`, `VTODO`, `VALARM`) are skipped
   wholesale, including nested ones.
6. `STATUS:CANCELLED` events are dropped.

### 6.1 Timezones

Three forms appear in real feeds and all three are handled:

- `...T140000Z` → UTC, converted to his timezone.
- `...;TZID=America/New_York:...T140000` → wall-clock in that zone, converted.
- `...T140000` floating → taken as wall-clock in his timezone as-is.

Conversion needs the inverse of what `civil.js` already does: given a
wall-clock time in zone A, find the UTC instant. That is the standard two-pass
`Intl.DateTimeFormat` offset technique, and it goes in `civil.js` as
`zonedToUtc(dateIso, time, timezone)` because **that module's whole rule is
that nothing outside it does calendar arithmetic**. It gets tested against
both DST transitions, including the spring-forward hour that does not exist
and the autumn hour that happens twice.

### 6.2 RRULE — a bounded subset, honestly labelled

Supported: `FREQ` of `DAILY`/`WEEKLY`/`MONTHLY`/`YEARLY`, `INTERVAL`, `COUNT`,
`UNTIL`, `BYDAY` (a day list for weekly, an ordinal like `2TU` for monthly),
a single `BYMONTHDAY`. Plus `EXDATE`.

Not supported: `BYSETPOS`, `BYWEEKNO`, `BYYEARDAY`, `BYHOUR`/`BYMINUTE`,
multi-valued `BYMONTHDAY`, and `WKST` other than Monday.

`RECURRENCE-ID` **is** handled, because ignoring it is visibly wrong: a
`VEVENT` carrying one is an override of a single occurrence of its parent
`UID`, so it becomes an implicit `EXDATE` on the parent plus a standalone
event. Without this, moving one instance of a weekly meeting shows it twice.

**When a rule uses something unsupported, the event is still expanded with the
parts that are understood, and its title is recorded in
`unsupported_json`.** Settings then shows "2 events use recurrence rules I
don't fully understand" and names them. A calendar that is quietly wrong about
when something happens is worse than one that says which two events to
double-check.

### 6.3 Expansion window and caps

The server expands **one year back to one year forward** from the day it
fetches, hard-capped at 5,000 occurrences across the whole feed. An
unterminated `FREQ=DAILY` with no `COUNT` or `UNTIL` is legal `.ics` and would
otherwise expand forever.

---

## 7. Feed lifecycle

| Route | Purpose |
|---|---|
| `GET /api/calendar-feed` | Metadata + the expanded events. Session-gated. |
| `POST /api/calendar-feed` | Register/replace the URL. Validates per §4.1, then refreshes once immediately so the save either proves itself or reports why not. |
| `DELETE /api/calendar-feed` | Forget it. |
| `POST /api/calendar-feed/refresh` | Re-fetch. **No URL argument.** |

- Conditional requests: `If-None-Match` / `If-Modified-Since` from the stored
  `etag`/`last_modified`. A `304` keeps the cache and still stamps
  `last_success_at`.
- Rate limit: a refresh inside 15 minutes of the last attempt returns the
  cache untouched unless `force: true`.
- Response cap: 5 MB, streamed-length-checked, to keep a hostile or broken
  feed from exhausting the Worker.
- `/api/tick` refreshes the feed when it is more than 30 minutes stale. The
  pinger is not pasted yet, so this does nothing today — the client-side
  refresh on app open is what actually keeps it warm, and the tick path is
  there so it improves for free the day he pastes it.

**Client caching.** The client stores the last good `GET /api/calendar-feed`
response in a dedicated IndexedDB store, `feed_cache`, refreshed wholesale.
Not in `records`, so it never enters sync, backup or export. Offline, the
calendar renders his own events live and the feed from that cache.

---

## 8. Failure behaviour

A calendar that renders an empty month when the feed is broken is the
[[A local-first card that mounts once is empty on a new device]] mistake with
a different cause. So:

- Feed errors never blank the view. His own events always render.
- A stale feed (last success more than 24h ago, or an error on the last
  attempt) shows a single quiet line in the calendar app and in the Settings
  section, naming the last error and when it last worked.
- A `.ics` that parses to zero events is reported as **"fetched, parsed, 0
  events"** — distinct from "never fetched" and from "fetch failed".
- One malformed `VEVENT` is skipped, not fatal, and counts into a
  "skipped: n" figure shown in Settings.

---

## 9. Interface

Console tokens throughout (`--bg`, `--panel`, `--line`, `--ink`, `--dim`,
`--accent`), mono for anything that is data, the sans face for prose. Dark
only, no external requests.

### 9.1 The dock app (`#/calendar`)

```
┌──────────────────────────────────────────┐
│  AUGUST 2026            ‹   TODAY   ›    │
├──────┬──────┬──────┬──────┬──────┬───┬───┤
│  MO  │  TU  │  WE  │  TH  │  FR  │SA │SU │
├──────┼──────┼──────┼──────┼──────┼───┼───┤
│  27  │  28  │  29  │  30  │  31  │ 1 │ 2 │
│      │  ▬   │      │  ▬▬  │      │   │   │
├──────┼──────┼──────┼──────┼──────┼───┼───┤
│   3  │   4  │   5  │   6  │   7  │ 8 │ 9 │
                    ... always six rows ...
├──────────────────────────────────────────┤
│  THU 20 AUG                          + │
│  ── 09:00  Standup              SUB      │
│  ── 14:30  Dentist                       │
│  ── all-day  Rent due            TASK    │
└──────────────────────────────────────────┘
```

- Day numbers in mono with `tabular-nums`, so the columns do not shimmer as
  the month changes.
- Event markers are **thin bars, not dots**: `--accent` for his own, `--dim`
  for feed, `--warn` for a due task. Up to three, then `+n`.
- Today carries an outline; the selected day is filled. Days outside the month
  are dimmed but still selectable.
- The agenda beneath lists the selected day in full. Feed rows carry a `SUB`
  tag and no edit affordance; task rows carry `TASK` and link into the Tasks
  card rather than opening an event form.
- `+` opens the event form for the selected day, pre-dated.

### 9.2 The dashboard card

Agenda only — no grid in a column that narrow. Today's remaining events first,
then the next seven days, capped at 12 rows with a "+n more" line rather than
an unbounded scroll. Empty state is "Nothing scheduled", not a blank body.
Header shows the same staleness line as §8 when it applies.

The card is a third column, so the shell's `--cards` goes from 2 to 3 and the
existing `repeat(var(--cards), minmax(0, 1fr))` handles it without a layout
change. Order on desktop is Habits, Tasks, Calendar.

### 9.3 Mobile

At 390px the grid gets seven ~50px columns: day number plus up to three bars,
no text. This is the width the phone-first lesson was learned on, so it is
verified by screenshot at 390 as part of the build rather than after it. Card
order becomes Habits, Tasks, Calendar.

### 9.4 Habit tinting — my call, cut it if it is wrong

Each past day cell carries a 2px bottom rule: `--ok` if the overall habit
streak held that day, `--bad` if it broke, nothing if the day was paused or
predates his first habit. `streak.js` already computes exactly this verdict
per day, including the three-way paused case.

The reason it is here rather than in a list of nice ideas: a month grid is the
most conventional component in this entire app, and the Preferences rule is to
spend boldness on **one** element grounded in the project's real world. A
calendar that shows the shape of his habits is that element, and it is
something no off-the-shelf calendar does. It is also the easiest thing in this
spec to delete — one CSS class and one lookup, built last.

---

## 10. Files

**New:**

```
client/core/calendar-grid.js   month -> six weeks of civil dates (pure)
client/core/events-model.js    CRUD over type "event"
client/core/expand.js          expandOwn(), agenda assembly (pure)
client/ui/calendar.js          the dock app overlay
client/ui/calendar-card.js     the dashboard card
client/ui/event-form.js        add/edit, mirroring task-form.js
src/lib/ics.js                 the parser (pure)
src/db/calendar.js             calendar_feeds access
src/api/calendar.js            the four routes
```

**Changed:**

```
client/core/civil.js      + zonedToUtc()
client/core/idb.js        + the feed_cache store, schema version bump
client/main.js            DOCK calendar tile enabled, CARDS + calendarCard(),
                          #/calendar routing beside #/settings
client/ui/settings.js     + the Calendar feed section
src/index.js              + four routes
src/api/tick.js           + the stale-feed refresh
public/app.css            grid, agenda, form, settings section
schema.sql                + calendar_feeds
docs/DEPLOY.md            + the migration, run against the LIVE database
```

---

## 11. Testing

The project convention holds: no jsdom, no DOM test environment. Pure
functions are tested directly; DOM code is verified by driving the real thing.

- `calendar-grid.js` — month starts, six-row padding, leap February, a month
  that starts on a Sunday and one that ends on a Monday.
- `expand.js` — every repeat kind over a window, the 400 cap, an event whose
  rule yields nothing in range.
- `civil.js zonedToUtc` — both DST transitions in `America/New_York`, the
  nonexistent hour, the doubled hour, and a zone with a half-hour offset.
- `ics.js` — folded lines, escaped commas, `VALUE=DATE` exclusive `DTEND`,
  each supported `RRULE` shape, `EXDATE`, `RECURRENCE-ID` override,
  `CANCELLED`, a malformed `VEVENT` between two good ones, and a **hostile
  fixture**: an `.ics` whose `SUMMARY` carries `<script>` and a
  `javascript:` URL. The vault already records that a hostile fixture finds
  this class of bug in seconds, and every value here reaches the DOM.
- `src/api/calendar.js` — the SSRF rejections by name (literal IP,
  `localhost`, credentials in the URL, non-https), the 15-minute rate limit,
  the 304 path, the 5 MB cap, and that every route is session-gated.
- Live verification via `scripts/shot.mjs` at desktop **and 390px**.

**One contradiction this spec had to resolve.** §4.1 rejects `localhost`, so
a test cannot point the feed at a local fixture server and a screenshot cannot
either. Rather than punch a dev-only hole in the SSRF guard — the kind of hole
that outlives the reason for it — the fetch is **injected**: `refreshFeed()`
takes a `fetchImpl`, defaulting to global `fetch`. Tests pass a stub and never
touch the network; the URL guard is tested directly, against its own table of
rejected inputs, on the path that actually runs in production. For the
screenshots, `calendar_feeds.events_json` is seeded straight into local D1
with `wrangler d1 execute --local`, the same way the Phase 1 screenshot wave
seeded habits and tasks.

**Rendering is not working.** The Phase 1.1 harness passed an assertion that
an empty project rendered for the entire time dropping into it was broken.
Anything in this phase whose purpose is to *receive* something — the day cell
you tap, the `+` that opens the form — gets a test that sends something to it,
not one that checks it exists.

---

## 12. Migration

`calendar_feeds` has to be created on the **live** D1 database; editing
`schema.sql` does nothing to production. `docs/DEPLOY.md` gains the command,
and it runs against `--remote` explicitly. Note the trap already recorded in
the vault: `d1 execute` resolving the database by name against a
`wrangler.toml` whose `database_id` is a placeholder fails with
`Invalid uuid [code: 7400]`.

The migration is additive — a new table, no change to `records`, no change to
any existing column. Rolling back means dropping one table, and every existing
record type is untouched, so a bad deploy cannot cost him data.

---

## 13. Assumptions Samuel can overrule

1. Times are wall-clock in one timezone; there is no per-event zone (§5.1).
2. One feed, not many (§1).
3. Habit tinting exists and defaults on (§9.4).
4. Due tasks appear on the calendar and default on (§3.4).
5. A repeating event cannot also be multi-day (§5.2).
6. The week starts Monday.
