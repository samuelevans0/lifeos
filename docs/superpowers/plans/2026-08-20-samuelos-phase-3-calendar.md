# SamuelOS Phase 3 — Calendar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Calendar dock app and dashboard card — own events plus one read-only subscribed `.ics` feed — filling two of the shell's empty slots.

**Architecture:** A new `event` record type rides the existing generic `records` table, so it inherits sync, last-write-wins, tombstones, backup and export for free. The subscribed feed is fetched, parsed and expanded **server-side** (CSP `connect-src 'self'` forbids the browser from reaching a third-party host) into a new plaintext `calendar_feeds` table, following the `debrief_state` precedent that exists because the server cannot read record bodies. All calendar arithmetic stays inside `client/core/civil.js`. The UI is an overlay at `#/calendar`, the same mechanism Settings uses.

**Tech Stack:** Cloudflare Pages advanced mode (`src/` → `public/_worker.js`) + D1, vanilla ES modules, esbuild, vitest with two projects (`server` on `@cloudflare/vitest-pool-workers`, `client` on plain node with `fake-indexeddb/auto`). Zero runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-08-20-samuelos-phase-3-calendar-design.md` (committed `a749da5`)

## Global Constraints

Every task's requirements implicitly include this section.

- **Branch:** `build-v1`. Local git, no remote. Commit after every task.
- **Never add an AI co-author trailer to a commit.** No `Co-Authored-By:` line, ever.
- **CSP is `default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`.** No external font, script, stylesheet or XHR host. Ever.
- **No `innerHTML` in client code.** Build DOM with `createElement` + `textContent`. Every value in this phase originates in a third-party feed.
- **No `style="..."` attributes.** CSSOM assignment only (`el.style.setProperty(...)`, `el.style.transform = ...`), which is what the existing code does.
- **No jsdom.** The `client` vitest project runs on plain node. Test pure functions directly; verify DOM code by driving the real app with `scripts/shot.mjs` and puppeteer.
- **`records.body` is OPAQUE to the server** outside `src/debrief.js`. Nothing in `src/` may parse a record body. This is why `calendar_feeds` is a table and not a record.
- **Design tokens only:** `--bg #101312`, `--panel #181c1a`, `--line #2a302c`, `--ink #d6dbd2`, `--dim #7d857c`, `--ok #8fd460`, `--bad #ff6b57`, `--warn #ffb454`, `--accent #7fd4c1`. `var(--mono)` for anything that is data, `var(--sans)` (Space Grotesk) for prose. Dark only.
- **Nothing may look AI-generated.** No centred-hero clichés, no generic three-column filler. Boldness is spent on exactly one element (Task 16).
- **Node `>=22`.** `npm run test` must stay green: **404 tests** at the start of this phase; the count only goes up.
- **`npm run build` must be clean after every commit** (`build:worker`, `build:app`, `build:sw`).
- **Times are wall-clock in one timezone.** There is no per-event timezone field.
- **The week starts Monday.**

---

## File Structure

**Create:**

| File | Responsibility |
|---|---|
| `client/core/calendar-grid.js` | `monthGrid(year, month)` → six weeks of civil dates. Pure. |
| `client/core/expand.js` | Expand repeating own events over a window; build the day→rows index the grid and agenda both read. Pure. |
| `client/core/events-model.js` | CRUD over `type: "event"`, plus the validation guards. |
| `client/core/feed.js` | Fetch `/api/calendar-feed`, cache it, read it back offline. |
| `client/ui/event-form.js` | Add/edit form, mirroring `client/ui/task-form.js`. |
| `client/ui/calendar.js` | The dock app overlay: grid + agenda. |
| `client/ui/calendar-card.js` | The dashboard card: agenda only. |
| `src/lib/ics.js` | The `.ics` parser and recurrence expander. Pure, no network, no clock. |
| `src/db/calendar.js` | `calendar_feeds` access. |
| `src/api/calendar.js` | The four feed routes, URL validation, refresh. |
| `tests/client/calendar-grid.test.js` | |
| `tests/client/expand.test.js` | |
| `tests/client/events-model.test.js` | |
| `tests/client/civil-zoned.test.js` | |
| `tests/server/ics-parse.test.js` | |
| `tests/server/ics-recur.test.js` | |
| `tests/server/calendar-api.test.js` | |

**Modify:**

| File | Change |
|---|---|
| `shared/civil.js` | **Moved** here from `client/core/`, `+ zonedToUtc()`, `+ utcToZoned()` |
| `client/core/civil.js` | Becomes a one-line re-export of `shared/civil.js` |
| `client/main.js` | Enable the `calendar` dock tile, add `calendarCard()` to `CARDS`, route `#/calendar` |
| `client/ui/settings.js` | `+` the Calendar feed section |
| `src/index.js` | `+` four routes |
| `src/api/tick.js` | `+` stale-feed refresh |
| `schema.sql` | `+ calendar_feeds` |
| `public/app.css` | Grid, agenda, event form, settings section |
| `docs/DEPLOY.md` | `+` the live migration |
| `docs/PROGRESS.md` | Updated after every task |

**Three deliberate departures from the spec, all found while planning:**

0. **`civil.js` moves to `shared/`.** The spec assumed the parser could do its own date arithmetic. It cannot without duplicating `addDays`, `weekdayOf` and `daysInMonth` server-side, and a second implementation of "the second Tuesday of the month" is exactly the drift `shared/merge.js` exists to prevent. `client/core/civil.js` becomes a re-export, so no existing import changes. Detail in Task 1.

1. **The feed cache is a `meta` key, not a new IndexedDB object store.** `client/core/idb.js` opens the database at `version 1`. Adding a store means bumping to 2, and an upgrade fires `blocked` when another tab of an installed PWA still holds the database open — a real hazard on a device where he has the app installed and a browser tab open. `meta` is already a generic key/value store and already carries the sync cursor. A cache does not justify a version bump.

2. **`expandOwn` needs two limits, not one.** The spec says "capped at 400 occurrences". A single cap is wrong: an event created three years ago with a daily rule needs thousands of `nextOccurrence` steps just to *reach* the visible window, and a 400-step cap would make it silently vanish from the calendar. The cap on **collected occurrences** (400) and the cap on **iteration steps** (5,000) are different numbers guarding different failures.

---

## Task Order and Why

Tasks 1–4 are pure client logic with no dependencies on anything new. Tasks 5–9 are the whole server side, ending with a feed that fetches and stores. Task 10 bridges them. Tasks 11–14 are UI. Task 15 is the phone. Task 16 is the one cuttable flourish. Task 17 ships it.

Nothing in Tasks 1–10 is visible in the app, which is deliberate: every hard correctness question in this phase (DST, `DTEND` exclusivity, recurrence, SSRF) is settled in a pure function with a test before any pixel depends on it.

---

### Task 1: Move `civil.js` to `shared/`, and add the inverse conversion

Two things, one task, because the second needs the first.

**The move.** `src/lib/ics.js` (Task 5) needs `addDays`, `weekdayOf`, `daysInMonth` and `compare` to expand recurrence rules server-side. Today they live in `client/core/civil.js`. The repo already has the right home for this: `shared/merge.js` sits there precisely so the client's and the server's last-write-wins cannot drift, and calendar arithmetic has exactly the same property — two implementations of "what is the second Tuesday of the month" would be a bug waiting to happen.

So `civil.js` moves to `shared/civil.js` and `client/core/civil.js` becomes a one-line re-export. **No existing import changes**, which is the point: this is a move, not a refactor, and it must not touch `streak.js`, `repeat.js`, `sort-tasks.js` or anything else that already depends on it.

**The addition.** The parser cannot convert `DTSTART;TZID=America/New_York:20260822T140000` without answering "what UTC instant is 2:00 PM in New York that day". `civil.js` already goes UTC → wall clock; this is the other direction, and it belongs in the same module because that module's whole rule is that nothing outside it does calendar arithmetic.

**Files:**
- Create: `shared/civil.js` (the current `client/core/civil.js`, moved verbatim, plus the two new functions)
- Modify: `client/core/civil.js` → becomes `export * from "../../shared/civil.js";`
- Test: `tests/client/civil-zoned.test.js`

**Interfaces:**
- Consumes: nothing new.
- Produces:
  - Everything `client/core/civil.js` exports today, unchanged, from both paths.
  - `zonedToUtc(dateIso: string, time: string, timezone: string) -> number` (ms epoch)
  - `utcToZoned(ms: number, timezone: string) -> { date: string, time: string }`

- [ ] **Step 1: Write the failing test**

`tests/client/civil-zoned.test.js`:

```js
import { describe, it, expect } from "vitest";
import { zonedToUtc, utcToZoned } from "../../client/core/civil.js";

const NY = "America/New_York";

describe("zonedToUtc", () => {
  it("converts a plain winter time (EST, UTC-5)", () => {
    expect(zonedToUtc("2026-01-15", "14:00", NY)).toBe(Date.UTC(2026, 0, 15, 19, 0));
  });

  it("converts a plain summer time (EDT, UTC-4)", () => {
    expect(zonedToUtc("2026-08-20", "14:00", NY)).toBe(Date.UTC(2026, 7, 20, 18, 0));
  });

  it("handles a half-hour offset zone", () => {
    expect(zonedToUtc("2026-08-20", "14:00", "Asia/Kolkata")).toBe(Date.UTC(2026, 7, 20, 8, 30));
  });

  // 2026-03-08 is the US spring-forward date: 02:30 local never happens.
  // Every real calendar library resolves it forward rather than throwing,
  // because a feed CAN legally contain it and blowing up would lose the
  // whole calendar over one event.
  it("resolves a nonexistent local time forward instead of throwing", () => {
    expect(zonedToUtc("2026-03-08", "02:30", NY)).toBe(Date.UTC(2026, 2, 8, 7, 30));
  });

  // 2026-11-01 is the US fall-back date: 01:30 local happens twice.
  // We take the FIRST (still-EDT) occurrence.
  it("resolves an ambiguous local time to the first occurrence", () => {
    expect(zonedToUtc("2026-11-01", "01:30", NY)).toBe(Date.UTC(2026, 10, 1, 5, 30));
  });

  it("round-trips through utcToZoned", () => {
    const ms = zonedToUtc("2026-08-20", "09:15", NY);
    expect(utcToZoned(ms, NY)).toEqual({ date: "2026-08-20", time: "09:15" });
  });

  it("crosses a date boundary correctly", () => {
    const ms = zonedToUtc("2026-08-20", "23:30", NY);
    expect(utcToZoned(ms, "UTC")).toEqual({ date: "2026-08-21", time: "03:30" });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project client tests/client/civil-zoned.test.js`
Expected: FAIL — `zonedToUtc is not a function`.

- [ ] **Step 3: Move the module, leaving a re-export behind**

```bash
git mv client/core/civil.js shared/civil.js
printf '%s\n' '// Moved to shared/civil.js in Phase 3: src/lib/ics.js expands recurrence' \
  '// rules server-side and needs the same arithmetic. Re-exported rather than' \
  '// relocated at every call site, so no existing import changed -- and so the' \
  '// rule that ALL calendar arithmetic lives in one module still holds, from' \
  '// both sides. Same reason shared/merge.js is shared.' \
  'export * from "../../shared/civil.js";' > client/core/civil.js
```

- [ ] **Step 4: Prove the move changed nothing**

Run: `npx vitest run`
Expected: 404 passed, exactly as before. If anything fails here, the move is
wrong — fix it before adding a single new function. The test written in Step 1
still fails; that is expected and is the only failure permitted at this point.

- [ ] **Step 5: Implement the two new functions**

Append to `shared/civil.js`:

```js
// The offset of `timezone` from UTC at instant `ms`, in minutes.
// Intl can tell us the wall clock at an instant; formatting that wall clock
// back AS IF it were UTC and subtracting gives the offset. `ms` must be a
// whole number of seconds, which every caller below guarantees.
function offsetAt(ms, timezone) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const p = {};
  for (const part of fmt.formatToParts(ms)) p[part.type] = part.value;
  const hour = p.hour === "24" ? 0 : Number(p.hour);
  const asUtc = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    hour, Number(p.minute), Number(p.second),
  );
  return (asUtc - ms) / 60000;
}

// The UTC instant at which the wall clock in `timezone` reads
// `dateIso` `time`.
//
// Two passes, and both are necessary. The naive instant is treated as if it
// were UTC, so the first offset lookup can land on the wrong side of a DST
// transition; re-reading the offset at the corrected instant fixes it. A
// third pass would change nothing -- the second lookup is already within an
// hour of the answer, and offsets do not change twice inside an hour.
//
// The two pathological cases resolve, rather than throw:
//   - A time that does not exist (spring forward) lands after the gap.
//   - A time that happens twice (fall back) resolves to the first.
// A feed can legally contain either, and losing the whole calendar over one
// event would be a much worse failure than picking a defensible instant.
export function zonedToUtc(dateIso, time, timezone) {
  const y = Number(dateIso.slice(0, 4));
  const m = Number(dateIso.slice(5, 7));
  const d = Number(dateIso.slice(8, 10));
  const hh = Number(time.slice(0, 2));
  const mm = Number(time.slice(3, 5));
  const naive = Date.UTC(y, m - 1, d, hh, mm);
  const firstGuess = naive - offsetAt(naive, timezone) * 60000;
  return naive - offsetAt(firstGuess, timezone) * 60000;
}

// The wall clock in `timezone` at instant `ms`, split the way the rest of
// this app stores time: a civil date and a "HH:MM" string.
export function utcToZoned(ms, timezone) {
  const { date, minutes } = wallClock(ms, timezone);
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return { date, time: `${hh}:${mm}` };
}
```

- [ ] **Step 6: Run and confirm it passes**

Run: `npx vitest run --project client tests/client/civil-zoned.test.js`
Expected: PASS, 7 tests. Note the test imports from `client/core/civil.js`,
not from `shared/` — so a green run also proves the re-export shim works.

- [ ] **Step 7: Run the whole suite and build**

Run: `npx vitest run && npm run build`
Expected: 411 passed (404 + 7), clean build. The build matters here
specifically: `esbuild` resolves `../../shared/civil.js` from
`client/core/`, and a path that is wrong by one level fails at bundle time
rather than at test time.

- [ ] **Step 8: Commit**

```bash
git add shared/civil.js client/core/civil.js tests/client/civil-zoned.test.js
git commit -m "refactor: civil.js moves to shared/, gains zonedToUtc

The .ics parser expands recurrence server-side and needs the same date
arithmetic the client uses. Two implementations of 'the second Tuesday of
the month' is a drift bug waiting to happen, which is the same reason
shared/merge.js is shared. client/core/civil.js re-exports, so no existing
import changed."
```

---

### Task 2: The month grid

**Files:**
- Create: `client/core/calendar-grid.js`
- Test: `tests/client/calendar-grid.test.js`

**Interfaces:**
- Consumes: `addDays`, `weekdayOf` from `client/core/civil.js`.
- Produces: `monthGrid(year: number, month: number) -> string[6][7]` (civil dates, Monday-first, always six rows).

- [ ] **Step 1: Write the failing test**

`tests/client/calendar-grid.test.js`:

```js
import { describe, it, expect } from "vitest";
import { monthGrid } from "../../client/core/calendar-grid.js";

describe("monthGrid", () => {
  // 2026-08-01 is a Saturday, so the grid opens on Monday 27 July.
  it("pads back to the Monday before the first of the month", () => {
    const g = monthGrid(2026, 8);
    expect(g[0][0]).toBe("2026-07-27");
    expect(g[0][5]).toBe("2026-08-01");
  });

  it("is always six rows of seven, whatever the month", () => {
    for (const [y, m] of [[2026, 2], [2026, 8], [2024, 2], [2026, 6]]) {
      const g = monthGrid(y, m);
      expect(g).toHaveLength(6);
      for (const week of g) expect(week).toHaveLength(7);
    }
  });

  // 2026-06-01 IS a Monday: no leading padding at all. The six-row rule
  // still holds, so the grid runs well past the end of June.
  it("adds no leading padding when the month starts on a Monday", () => {
    const g = monthGrid(2026, 6);
    expect(g[0][0]).toBe("2026-06-01");
    expect(g[5][6]).toBe("2026-07-12");
  });

  it("runs contiguously with no gaps or repeats", () => {
    const flat = monthGrid(2026, 2).flat();
    expect(flat).toHaveLength(42);
    expect(new Set(flat).size).toBe(42);
    expect(flat[0]).toBe("2026-01-26");
    expect(flat[41]).toBe("2026-03-08");
  });

  it("handles a leap February", () => {
    const flat = monthGrid(2024, 2).flat();
    expect(flat).toContain("2024-02-29");
  });

  it("crosses a year boundary", () => {
    const g = monthGrid(2026, 12);
    expect(g.flat()).toContain("2027-01-01");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project client tests/client/calendar-grid.test.js`
Expected: FAIL — cannot resolve `client/core/calendar-grid.js`.

- [ ] **Step 3: Implement**

`client/core/calendar-grid.js`:

```js
// The month grid, and nothing else. Six rows always: a month that fits in
// five would make the agenda underneath jump up and down as you page through
// the year, and a calendar whose furniture moves while you read it is worse
// than one with a blank row.
//
// No Date objects here either -- civil.js does the arithmetic, this file
// only decides the shape.

import { addDays, weekdayOf } from "./civil.js";

// civil.js returns 0 = Sunday. The week starts Monday everywhere in this app.
function mondayIndex(iso) {
  return (weekdayOf(iso) + 6) % 7;
}

export function monthGrid(year, month) {
  const first = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
  const start = addDays(first, -mondayIndex(first));
  const weeks = [];
  for (let w = 0; w < 6; w += 1) {
    const week = [];
    for (let d = 0; d < 7; d += 1) week.push(addDays(start, w * 7 + d));
    weeks.push(week);
  }
  return weeks;
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project client tests/client/calendar-grid.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add client/core/calendar-grid.js tests/client/calendar-grid.test.js
git commit -m "feat: a six-row Monday-first month grid"
```

---

### Task 3: Expansion and the day index

The one pure function the grid and the agenda both read. Building it once, for the whole visible window, is what keeps the UI from recomputing 42 days of recurrence on every repaint.

**Files:**
- Create: `client/core/expand.js`
- Test: `tests/client/expand.test.js`

**Interfaces:**
- Consumes: `addDays`, `compare` from `civil.js`; `nextOccurrence` from `repeat.js`.
- Produces:
  - `expandOwn(event: EventBody & {id}, fromIso, toIso) -> string[]`
  - `buildAgendaIndex({ from, to, events, feedEvents, tasks }) -> Map<string, Row[]>`
  - `MAX_OCCURRENCES: 400`
  - `Row = { kind: "event"|"feed"|"task", id, title, allDay, start, end, location, spanStart, spanEnd }`

- [ ] **Step 1: Write the failing test**

`tests/client/expand.test.js`:

```js
import { describe, it, expect } from "vitest";
import { expandOwn, buildAgendaIndex, MAX_OCCURRENCES } from "../../client/core/expand.js";

const ev = (over = {}) => ({
  id: "e1", title: "Thing", date: "2026-08-10",
  endDate: null, start: null, end: null, location: "", repeat: null, ...over,
});

describe("expandOwn", () => {
  it("returns a one-off inside the window", () => {
    expect(expandOwn(ev(), "2026-08-01", "2026-08-31")).toEqual(["2026-08-10"]);
  });

  it("returns nothing for a one-off outside the window", () => {
    expect(expandOwn(ev(), "2026-09-01", "2026-09-30")).toEqual([]);
  });

  it("expands a daily rule across the window only", () => {
    const got = expandOwn(ev({ repeat: { kind: "days", n: 1 } }), "2026-08-12", "2026-08-15");
    expect(got).toEqual(["2026-08-12", "2026-08-13", "2026-08-14", "2026-08-15"]);
  });

  it("expands a weekly rule", () => {
    const got = expandOwn(ev({ repeat: { kind: "weeks", n: 1 } }), "2026-08-01", "2026-08-31");
    expect(got).toEqual(["2026-08-10", "2026-08-17", "2026-08-24", "2026-08-31"]);
  });

  it("expands specific weekdays", () => {
    // 2026-08-10 is a Monday. Mondays and Fridays only.
    const got = expandOwn(ev({ repeat: { kind: "weekdays", weekdays: [1, 5] } }), "2026-08-10", "2026-08-21");
    expect(got).toEqual(["2026-08-10", "2026-08-14", "2026-08-17", "2026-08-21"]);
  });

  // The reason expandOwn has TWO limits. A daily event started three years
  // ago needs ~1,100 nextOccurrence steps just to REACH this window. A
  // single 400-cap on steps would return an empty list and the event would
  // silently vanish from the calendar.
  it("reaches a window far in the future from an old start date", () => {
    const old = ev({ date: "2023-08-10", repeat: { kind: "days", n: 1 } });
    const got = expandOwn(old, "2026-08-10", "2026-08-12");
    expect(got).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
  });

  it("caps collected occurrences rather than running forever", () => {
    const daily = ev({ repeat: { kind: "days", n: 1 } });
    const got = expandOwn(daily, "2026-08-10", "2036-08-10");
    expect(got).toHaveLength(MAX_OCCURRENCES);
  });

  it("returns nothing for an event with no date", () => {
    expect(expandOwn(ev({ date: null }), "2026-08-01", "2026-08-31")).toEqual([]);
  });
});

describe("buildAgendaIndex", () => {
  const window = { from: "2026-08-10", to: "2026-08-16" };

  it("places an own event on its day", () => {
    const idx = buildAgendaIndex({ ...window, events: [ev({ start: "09:00" })] });
    expect(idx.get("2026-08-10").map((r) => r.kind)).toEqual(["event"]);
    expect(idx.get("2026-08-10")[0].title).toBe("Thing");
  });

  it("spreads a multi-day event across every day it covers", () => {
    const idx = buildAgendaIndex({
      ...window,
      events: [ev({ date: "2026-08-11", endDate: "2026-08-13" })],
    });
    expect(idx.has("2026-08-10")).toBe(false);
    expect(idx.get("2026-08-11")).toHaveLength(1);
    expect(idx.get("2026-08-12")).toHaveLength(1);
    expect(idx.get("2026-08-13")).toHaveLength(1);
    expect(idx.has("2026-08-14")).toBe(false);
  });

  it("clips a multi-day event to the window", () => {
    const idx = buildAgendaIndex({
      ...window,
      events: [ev({ date: "2026-08-01", endDate: "2026-08-11" })],
    });
    expect(idx.get("2026-08-10")).toHaveLength(1);
    expect(idx.get("2026-08-11")).toHaveLength(1);
  });

  it("marks feed events as kind feed", () => {
    const idx = buildAgendaIndex({
      ...window,
      feedEvents: [{ uid: "u1", title: "Standup", date: "2026-08-10", start: "09:30", allDay: false }],
    });
    expect(idx.get("2026-08-10")[0]).toMatchObject({ kind: "feed", title: "Standup" });
  });

  it("places a task on its due date, and prefers due over scheduled", () => {
    const idx = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t1", title: "Rent", due: "2026-08-12", scheduled: "2026-08-15" }],
    });
    expect(idx.get("2026-08-12")[0]).toMatchObject({ kind: "task", title: "Rent" });
    expect(idx.has("2026-08-15")).toBe(false);
  });

  it("falls back to a task's scheduled date when there is no due date", () => {
    const idx = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t1", title: "Plants", due: null, scheduled: "2026-08-15" }],
    });
    expect(idx.get("2026-08-15")[0].kind).toBe("task");
  });

  it("leaves completed tasks out", () => {
    const idx = buildAgendaIndex({
      ...window,
      tasks: [{ id: "t1", title: "Done", due: "2026-08-12", completedAt: 1 }],
    });
    expect(idx.has("2026-08-12")).toBe(false);
  });

  it("sorts all-day first, then by start time, then by title", () => {
    const idx = buildAgendaIndex({
      ...window,
      events: [
        ev({ id: "a", title: "Late", start: "17:00" }),
        ev({ id: "b", title: "Early", start: "08:00" }),
        ev({ id: "c", title: "Zulu allday" }),
        ev({ id: "d", title: "Alpha allday" }),
      ],
    });
    expect(idx.get("2026-08-10").map((r) => r.title))
      .toEqual(["Alpha allday", "Zulu allday", "Early", "Late"]);
  });

  it("returns an empty map for an empty window", () => {
    expect(buildAgendaIndex({ from: "2026-08-10", to: "2026-08-16" }).size).toBe(0);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project client tests/client/expand.test.js`
Expected: FAIL — cannot resolve `client/core/expand.js`.

- [ ] **Step 3: Implement**

`client/core/expand.js`:

```js
// The single pure function the month grid and the agenda both read. One
// index, built once for the visible window, keyed by civil date -- so
// paging a month does 42 map lookups rather than 42 recurrence expansions.
//
// Nothing here touches the DOM, the clock, or the network.

import { addDays, compare } from "./civil.js";
import { nextOccurrence } from "./repeat.js";

// Two limits, guarding two different failures. MAX_OCCURRENCES bounds what
// we COLLECT (a decade of a daily rule is not a useful agenda). MAX_STEPS
// bounds how far we WALK, because an event that started years before the
// window needs many steps just to reach it -- capping the walk at 400 would
// make an old daily event silently disappear from today's calendar.
export const MAX_OCCURRENCES = 400;
const MAX_STEPS = 5000;

// A multi-day span is clipped to the window anyway; this only stops a typo
// like endDate 2226-01-01 from allocating a million rows first.
const MAX_SPAN_DAYS = 366;

export function expandOwn(event, fromIso, toIso) {
  const out = [];
  const first = event.date;
  if (!first) return out;

  const inWindow = (d) => compare(d, fromIso) >= 0 && compare(d, toIso) <= 0;

  if (!event.repeat) {
    if (inWindow(first)) out.push(first);
    return out;
  }

  let cursor = first;
  if (inWindow(cursor)) out.push(cursor);

  for (let step = 0; step < MAX_STEPS && out.length < MAX_OCCURRENCES; step += 1) {
    const next = nextOccurrence(event.repeat, cursor);
    // null means the rule yields nothing further -- an exhausted or
    // unrecognised rule. Stop rather than spin.
    if (!next) break;
    cursor = next;
    if (compare(cursor, toIso) > 0) break;
    if (compare(cursor, fromIso) >= 0) out.push(cursor);
  }

  return out;
}

// Inclusive list of civil dates from `startIso` to `endIso`, clipped to the
// window. Returns [] if the span misses the window entirely.
function spanWithin(startIso, endIso, fromIso, toIso) {
  const begin = compare(startIso, fromIso) > 0 ? startIso : fromIso;
  const finish = compare(endIso, toIso) < 0 ? endIso : toIso;
  if (compare(begin, finish) > 0) return [];
  const days = [];
  let cursor = begin;
  for (let i = 0; i < MAX_SPAN_DAYS; i += 1) {
    days.push(cursor);
    if (cursor === finish) break;
    cursor = addDays(cursor, 1);
  }
  return days;
}

function pushRow(index, date, row) {
  const rows = index.get(date);
  if (rows) rows.push(row);
  else index.set(date, [row]);
}

// All-day first, then by start time, then by title. `localeCompare` is
// deliberately not used: it is locale-sensitive and this only needs to be
// stable and predictable.
function sortRows(rows) {
  rows.sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    if (!a.allDay && a.start !== b.start) return a.start < b.start ? -1 : 1;
    if (a.title === b.title) return 0;
    return a.title < b.title ? -1 : 1;
  });
}

export function buildAgendaIndex({ from, to, events = [], feedEvents = [], tasks = [] }) {
  const index = new Map();

  for (const event of events) {
    const spanLength = event.endDate ? 1 : 0;
    for (const date of expandOwn(event, from, to)) {
      const end = spanLength ? event.endDate : date;
      const days = event.endDate
        ? spanWithin(date, end, from, to)
        : [date];
      for (const day of days) {
        pushRow(index, day, {
          kind: "event",
          id: event.id,
          title: event.title,
          allDay: !event.start,
          start: event.start,
          end: event.end,
          location: event.location || "",
          spanStart: date,
          spanEnd: end,
        });
      }
    }
    // A multi-day event whose own start day falls OUTSIDE the window still
    // covers days inside it. expandOwn returns nothing in that case, so
    // handle the overhang explicitly.
    if (event.endDate && !event.repeat && compare(event.date, from) < 0) {
      for (const day of spanWithin(event.date, event.endDate, from, to)) {
        if (index.get(day)?.some((r) => r.kind === "event" && r.id === event.id)) continue;
        pushRow(index, day, {
          kind: "event",
          id: event.id,
          title: event.title,
          allDay: !event.start,
          start: event.start,
          end: event.end,
          location: event.location || "",
          spanStart: event.date,
          spanEnd: event.endDate,
        });
      }
    }
  }

  for (const fe of feedEvents) {
    const days = fe.endDate && fe.endDate !== fe.date
      ? spanWithin(fe.date, fe.endDate, from, to)
      : (compare(fe.date, from) >= 0 && compare(fe.date, to) <= 0 ? [fe.date] : []);
    for (const day of days) {
      pushRow(index, day, {
        kind: "feed",
        id: fe.uid,
        title: fe.title,
        allDay: Boolean(fe.allDay),
        start: fe.start || null,
        end: fe.end || null,
        location: fe.location || "",
        spanStart: fe.date,
        spanEnd: fe.endDate || fe.date,
      });
    }
  }

  for (const task of tasks) {
    if (task.completedAt) continue;
    // Due beats scheduled: a deadline is the date that matters, and showing
    // the same task twice would be worse than showing it on one of them.
    const date = task.due || task.scheduled;
    if (!date) continue;
    if (compare(date, from) < 0 || compare(date, to) > 0) continue;
    pushRow(index, date, {
      kind: "task",
      id: task.id,
      title: task.title,
      allDay: true,
      start: null,
      end: null,
      location: "",
      spanStart: date,
      spanEnd: date,
    });
  }

  for (const rows of index.values()) sortRows(rows);
  return index;
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project client tests/client/expand.test.js`
Expected: PASS, 18 tests.

- [ ] **Step 5: Commit**

```bash
git add client/core/expand.js tests/client/expand.test.js
git commit -m "feat: expand repeating events and build the day index the grid and agenda share"
```

---

### Task 4: The events model

**Files:**
- Create: `client/core/events-model.js`
- Test: `tests/client/events-model.test.js`

**Interfaces:**
- Consumes: `createStore` from `client/core/store.js`.
- Produces:
  - `createEventsModel(store)` → `{ list(), get(id), add(fields), update(id, fields), remove(id) }`
  - `EventValidationError` (exported class)
  - `assertValidEvent(body)` (exported, pure)
  - `add`/`update` resolve to the record id.

- [ ] **Step 1: Write the failing test**

`tests/client/events-model.test.js`:

```js
// Same freshStore-per-test pattern as tests/client/tasks-model.test.js, so
// fake-indexeddb state from one test can never leak into another.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createEventsModel, EventValidationError } from "../../client/core/events-model.js";

let dbCounter = 0;
async function freshModel(deviceId = "dev-a") {
  const db = await openDb(`test-events-${dbCounter++}`);
  const store = createStore({ db, deviceId });
  return { model: createEventsModel(store), store };
}

describe("add / list / update / remove", () => {
  it("round-trips an event", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Dentist", date: "2026-08-20", start: "14:30", end: "15:15" });

    const all = await model.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id, title: "Dentist", date: "2026-08-20", start: "14:30" });
  });

  it("defaults the optional fields rather than storing undefined", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "All day", date: "2026-08-20" });
    const got = await model.get(id);
    expect(got).toMatchObject({ notes: "", location: "", start: null, end: null, endDate: null, repeat: null });
  });

  it("updates in place without losing untouched fields", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Dentist", date: "2026-08-20", location: "Main St" });
    await model.update(id, { title: "Dentist (moved)" });
    const got = await model.get(id);
    expect(got.title).toBe("Dentist (moved)");
    expect(got.location).toBe("Main St");
  });

  it("removes an event", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Gone", date: "2026-08-20" });
    await model.remove(id);
    expect(await model.list()).toEqual([]);
  });

  it("writes only records of type event", async () => {
    const { model, store } = await freshModel();
    await model.add({ title: "X", date: "2026-08-20" });
    expect(await store.list("event")).toHaveLength(1);
    expect(await store.list("task")).toHaveLength(0);
  });

  it("queues the write to the outbox so it syncs", async () => {
    const { model, store } = await freshModel();
    await model.add({ title: "X", date: "2026-08-20" });
    const outbox = await store.outbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].type).toBe("event");
  });
});

describe("validation", () => {
  const bad = async (fields) => {
    const { model } = await freshModel();
    await expect(model.add(fields)).rejects.toBeInstanceOf(EventValidationError);
  };

  it("rejects a missing title", () => bad({ title: "  ", date: "2026-08-20" }));
  it("rejects a missing date", () => bad({ title: "X", date: null }));
  it("rejects a malformed date", () => bad({ title: "X", date: "20/08/2026" }));
  it("rejects an end before a start on the same day", () =>
    bad({ title: "X", date: "2026-08-20", start: "15:00", end: "14:00" }));
  it("rejects an endDate before the date", () =>
    bad({ title: "X", date: "2026-08-20", endDate: "2026-08-19" }));
  it("rejects an end time with no start time", () =>
    bad({ title: "X", date: "2026-08-20", end: "14:00" }));
  it("rejects a repeating multi-day event", () =>
    bad({ title: "X", date: "2026-08-20", endDate: "2026-08-22", repeat: { kind: "days", n: 1 } }));
  it("rejects a weekdays rule with no days, the Phase 1.1 shape", () =>
    bad({ title: "X", date: "2026-08-20", repeat: { kind: "weekdays", weekdays: [] } }));

  it("allows a start with no end", async () => {
    const { model } = await freshModel();
    await expect(model.add({ title: "X", date: "2026-08-20", start: "14:00" })).resolves.toBeTruthy();
  });

  it("allows an event that ends on the day it starts", async () => {
    const { model } = await freshModel();
    await expect(
      model.add({ title: "X", date: "2026-08-20", endDate: "2026-08-20" }),
    ).resolves.toBeTruthy();
  });

  it("guards update as well as add", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "X", date: "2026-08-20", start: "09:00", end: "10:00" });
    await expect(model.update(id, { end: "08:00" })).rejects.toBeInstanceOf(EventValidationError);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project client tests/client/events-model.test.js`
Expected: FAIL — cannot resolve `client/core/events-model.js`.

- [ ] **Step 3: Implement**

`client/core/events-model.js`:

```js
// The model behind the Calendar card and the Calendar app -- store-backed
// but DOM-free, the same split habits.js and tasks.js use, so this file is
// directly testable and the views hold no business logic.
//
// The validation below deliberately BLOCKS rather than normalises, which is
// the line Phase 1.1 settled on for repeat rules: a save button that quietly
// decides what you meant is its own kind of surprise. Every guard lives here
// AND in the form (client/ui/event-form.js), for the reason
// assertValidRepeat gives in tasks-model.js -- the view's guard is what the
// owner sees, the model's is what makes the bad shape unpersistable by any
// caller, including a future import path.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

function toRecord(row) {
  return { id: row.id, ...row.body };
}

export class EventValidationError extends Error {}

export function assertValidEvent(body) {
  if (!body.title || !String(body.title).trim()) {
    throw new EventValidationError("An event needs a title.");
  }
  if (!body.date || !DATE_RE.test(body.date)) {
    throw new EventValidationError("An event needs a date.");
  }
  if (body.endDate) {
    if (!DATE_RE.test(body.endDate)) {
      throw new EventValidationError("That end date isn't a date.");
    }
    if (body.endDate < body.date) {
      throw new EventValidationError("An event can't end before it starts.");
    }
  }
  if (body.start && !TIME_RE.test(body.start)) {
    throw new EventValidationError("That start time isn't a time.");
  }
  if (body.end && !TIME_RE.test(body.end)) {
    throw new EventValidationError("That end time isn't a time.");
  }
  // An end with no beginning. Rejected rather than defaulted: there is no
  // defensible start time to invent, and rendering "until 3pm" with no
  // start is a row that reads as broken.
  if (body.end && !body.start) {
    throw new EventValidationError("Set a start time before an end time.");
  }
  const singleDay = !body.endDate || body.endDate === body.date;
  if (singleDay && body.start && body.end && body.end < body.start) {
    throw new EventValidationError("An event can't end before it starts.");
  }
  if (body.repeat) {
    // Deliberately out of scope for v1: expanding a recurrence whose
    // occurrences can overlap each other is a genuinely different algorithm,
    // and nothing the owner described needs it.
    if (body.endDate && body.endDate !== body.date) {
      throw new EventValidationError("A repeating event can't also span several days.");
    }
    // The Phase 1.1 shape that made a repeating task stop repeating forever.
    // nextOccurrence returns null for it, which expandOwn reads as
    // "exhausted" -- so the event would appear exactly once and never again,
    // with nothing to indicate why.
    if (body.repeat.kind === "weekdays"
      && (!Array.isArray(body.repeat.weekdays) || body.repeat.weekdays.length === 0)) {
      throw new EventValidationError("Pick at least one day for a weekdays repeat.");
    }
  }
}

function normalise(fields) {
  return {
    title: String(fields.title ?? "").trim(),
    notes: String(fields.notes ?? ""),
    date: fields.date ?? null,
    endDate: fields.endDate || null,
    start: fields.start || null,
    end: fields.end || null,
    location: String(fields.location ?? ""),
    repeat: fields.repeat ?? null,
    createdAt: fields.createdAt ?? Date.now(),
  };
}

export function createEventsModel(store) {
  return {
    async list() {
      return (await store.list("event")).map(toRecord);
    },

    async get(id) {
      const row = await store.get(id);
      return row && row.type === "event" ? toRecord(row) : undefined;
    },

    async add(fields) {
      const body = normalise(fields);
      assertValidEvent(body);
      const id = crypto.randomUUID();
      await store.put("event", id, body);
      return id;
    },

    async update(id, fields) {
      const existing = await store.get(id);
      if (!existing || existing.type !== "event") return undefined;
      const body = normalise({ ...existing.body, ...fields });
      assertValidEvent(body);
      await store.put("event", id, body);
      return id;
    },

    remove: (id) => store.remove(id),
  };
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project client tests/client/events-model.test.js`
Expected: PASS, 17 tests.

- [ ] **Step 5: Run the whole suite and build**

Run: `npx vitest run && npm run build`
Expected: 452 passed, clean build.

- [ ] **Step 6: Update `docs/PROGRESS.md`** with a Phase 3 section covering Tasks 1–4, then commit.

```bash
git add client/core/events-model.js tests/client/events-model.test.js docs/PROGRESS.md
git commit -m "feat: the events model, with guards that block rather than guess"
```

---

### Task 5: The `.ics` lexer and `VEVENT` extraction

No recurrence yet — that is Task 6. This task ends with a function that turns real calendar text into base events with correct dates, correct times in his timezone, and correct handling of the exclusive `DTEND` that trips up almost every naive implementation.

**Files:**
- Create: `src/lib/ics.js`
- Test: `tests/server/ics-parse.test.js`

**Interfaces:**
- Consumes: `zonedToUtc`, `utcToZoned` from `shared/civil.js`.
- Produces:
  - `unfold(text) -> string[]`
  - `parseLine(line) -> { name, params, value }`
  - `unescapeText(v) -> string`
  - `parseDuration(v) -> number | null` (minutes)
  - `parseIcsDate(value, params, timezone) -> { date, time, allDay } | null`
  - `parseVevents(text, { timezone }) -> { events: RawEvent[], skipped: number }`
  - `RawEvent = { uid, title, location, notes, date, endDate, start, end, allDay, rrule, exdates, recurrenceId }`

- [ ] **Step 1: Write the failing test**

`tests/server/ics-parse.test.js`:

```js
import { describe, it, expect } from "vitest";
import {
  unfold, parseLine, unescapeText, parseDuration, parseIcsDate, parseVevents,
} from "../../src/lib/ics.js";

const NY = "America/New_York";

const wrap = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${body}\r\nEND:VCALENDAR\r\n`;

describe("unfold", () => {
  it("joins a continuation line to the one before it", () => {
    expect(unfold("SUMMARY:Hello\r\n  world\r\n")).toEqual(["SUMMARY:Hello world"]);
  });

  it("joins a tab continuation too", () => {
    expect(unfold("SUMMARY:Hel\r\n\tlo")).toEqual(["SUMMARY:Hello"]);
  });

  // Folds land wherever byte 75 falls, including mid-word and mid-escape.
  // Unfolding therefore has to happen before ANY other parsing.
  it("reassembles a word split across a fold", () => {
    expect(unfold("SUMMARY:Appoint\r\n ment")).toEqual(["SUMMARY:Appointment"]);
  });

  it("handles bare LF and bare CR line endings", () => {
    expect(unfold("A:1\nB:2")).toEqual(["A:1", "B:2"]);
    expect(unfold("A:1\rB:2")).toEqual(["A:1", "B:2"]);
  });
});

describe("parseLine", () => {
  it("splits name, params and value", () => {
    expect(parseLine("DTSTART;TZID=America/New_York:20260822T140000")).toEqual({
      name: "DTSTART",
      params: { TZID: "America/New_York" },
      value: "20260822T140000",
    });
  });

  it("does not split on a colon inside a quoted parameter", () => {
    const got = parseLine('ATTENDEE;CN="Smith:Jones":mailto:x@y.z');
    expect(got.name).toBe("ATTENDEE");
    expect(got.params.CN).toBe("Smith:Jones");
    expect(got.value).toBe("mailto:x@y.z");
  });

  it("uppercases the property name and the parameter name", () => {
    expect(parseLine("dtstart;value=DATE:20260822").name).toBe("DTSTART");
    expect(parseLine("dtstart;value=DATE:20260822").params.VALUE).toBe("DATE");
  });

  it("keeps a value that itself contains colons", () => {
    expect(parseLine("URL:https://example.com/a:b").value).toBe("https://example.com/a:b");
  });
});

describe("unescapeText", () => {
  it("unescapes the four sequences RFC 5545 defines", () => {
    expect(unescapeText("Coffee\\, then gym")).toBe("Coffee, then gym");
    expect(unescapeText("a\\;b")).toBe("a;b");
    expect(unescapeText("a\\\\b")).toBe("a\\b");
    expect(unescapeText("line1\\nline2")).toBe("line1\nline2");
    expect(unescapeText("line1\\Nline2")).toBe("line1\nline2");
  });

  it("leaves an unknown escape as the literal character", () => {
    expect(unescapeText("a\\qb")).toBe("aqb");
  });

  it("does not choke on a trailing backslash", () => {
    expect(unescapeText("abc\\")).toBe("abc\\");
  });
});

describe("parseDuration", () => {
  it("reads days, hours and minutes", () => {
    expect(parseDuration("PT1H")).toBe(60);
    expect(parseDuration("PT30M")).toBe(30);
    expect(parseDuration("PT1H30M")).toBe(90);
    expect(parseDuration("P1D")).toBe(1440);
    expect(parseDuration("P1DT2H")).toBe(1560);
    expect(parseDuration("P1W")).toBe(10080);
  });

  it("returns null for something it cannot read", () => {
    expect(parseDuration("banana")).toBeNull();
  });
});

describe("parseIcsDate", () => {
  it("reads an all-day date", () => {
    expect(parseIcsDate("20260822", { VALUE: "DATE" }, NY))
      .toEqual({ date: "2026-08-22", time: null, allDay: true });
  });

  it("converts a UTC timestamp into his timezone", () => {
    expect(parseIcsDate("20260822T180000Z", {}, NY))
      .toEqual({ date: "2026-08-22", time: "14:00", allDay: false });
  });

  it("converts a TZID timestamp from another zone", () => {
    expect(parseIcsDate("20260822T140000", { TZID: "Europe/London" }, NY))
      .toEqual({ date: "2026-08-22", time: "09:00", allDay: false });
  });

  it("leaves a floating timestamp as wall clock", () => {
    expect(parseIcsDate("20260822T140000", {}, NY))
      .toEqual({ date: "2026-08-22", time: "14:00", allDay: false });
  });

  // A bad TZID makes Intl throw a RangeError. One unparseable zone must not
  // take the whole calendar down, so it degrades to floating.
  it("falls back to floating when the TZID is not a real zone", () => {
    expect(parseIcsDate("20260822T140000", { TZID: "Mars/Olympus" }, NY))
      .toEqual({ date: "2026-08-22", time: "14:00", allDay: false });
  });

  it("returns null for a value it cannot read", () => {
    expect(parseIcsDate("not-a-date", {}, NY)).toBeNull();
  });
});

describe("parseVevents", () => {
  it("reads a plain timed event", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:a@x", "SUMMARY:Dentist", "LOCATION:Main St",
      "DTSTART:20260822T180000Z", "DTEND:20260822T190000Z", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      uid: "a@x", title: "Dentist", location: "Main St",
      date: "2026-08-22", start: "14:00", end: "15:00", allDay: false,
    });
  });

  // THE off-by-one that every naive .ics reader ships. DTEND on an all-day
  // event is EXCLUSIVE: a one-day event on the 22nd ends on the 23rd. Read
  // it literally and every all-day event in the feed renders a day too long.
  it("treats an all-day DTEND as exclusive", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:b@x", "SUMMARY:Holiday",
      "DTSTART;VALUE=DATE:20260822", "DTEND;VALUE=DATE:20260823", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events[0]).toMatchObject({ date: "2026-08-22", endDate: "2026-08-22", allDay: true });
  });

  it("keeps a genuinely multi-day all-day event multi-day", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:c@x", "SUMMARY:Trip",
      "DTSTART;VALUE=DATE:20260822", "DTEND;VALUE=DATE:20260825", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events[0]).toMatchObject({ date: "2026-08-22", endDate: "2026-08-24" });
  });

  it("defaults endDate to the start day when DTEND is absent", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:d@x", "SUMMARY:Point",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events[0].endDate).toBe("2026-08-22");
  });

  it("computes the end from DURATION when there is no DTEND", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:e@x", "SUMMARY:Standup",
      "DTSTART:20260822T130000Z", "DURATION:PT45M", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events[0]).toMatchObject({
      start: "09:00", end: "09:45",
    });
  });

  it("unescapes text properties", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:f@x", "SUMMARY:Coffee\\, then gym",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events[0].title).toBe("Coffee, then gym");
  });

  it("drops a cancelled event", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:g@x", "SUMMARY:Off", "STATUS:CANCELLED",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    expect(parseVevents(ics, { timezone: NY }).events).toHaveLength(0);
  });

  it("skips nested VALARM and standalone VTIMEZONE blocks wholesale", () => {
    const ics = wrap([
      "BEGIN:VTIMEZONE", "TZID:America/New_York",
      "BEGIN:DAYLIGHT", "DTSTART:20260308T020000", "END:DAYLIGHT", "END:VTIMEZONE",
      "BEGIN:VEVENT", "UID:h@x", "SUMMARY:Real", "DTSTART;VALUE=DATE:20260822",
      "BEGIN:VALARM", "TRIGGER:-PT15M", "SUMMARY:Not this one", "END:VALARM",
      "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseVevents(ics, { timezone: NY });
    expect(events).toHaveLength(1);
    expect(events[0].title).toBe("Real");
  });

  it("skips one malformed event and keeps the good ones either side", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:i@x", "SUMMARY:Before", "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
      "BEGIN:VEVENT", "UID:j@x", "SUMMARY:No start at all", "END:VEVENT",
      "BEGIN:VEVENT", "UID:k@x", "SUMMARY:After", "DTSTART;VALUE=DATE:20260824", "END:VEVENT",
    ].join("\r\n"));
    const { events, skipped } = parseVevents(ics, { timezone: NY });
    expect(events.map((e) => e.title)).toEqual(["Before", "After"]);
    expect(skipped).toBe(1);
  });

  it("carries RRULE, EXDATE and RECURRENCE-ID through untouched for Task 6", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:l@x", "SUMMARY:Weekly",
      "DTSTART;VALUE=DATE:20260822", "RRULE:FREQ=WEEKLY;COUNT=3",
      "EXDATE;VALUE=DATE:20260829", "END:VEVENT",
    ].join("\r\n"));
    const e = parseVevents(ics, { timezone: NY }).events[0];
    expect(e.rrule).toBe("FREQ=WEEKLY;COUNT=3");
    expect(e.exdates).toEqual(["2026-08-29"]);
    expect(e.recurrenceId).toBeNull();
  });

  // A hostile feed is the realistic threat model here: the URL is his, but
  // the CONTENT is written by whoever creates events in that calendar. The
  // parser's job is to pass the text through unchanged; keeping it out of
  // the DOM is the view's job, via textContent. Asserting the literal here
  // is what makes that contract explicit.
  it("passes hostile text through as literal text, neither executing nor mangling it", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:m@x",
      "SUMMARY:<script>alert(1)</script>",
      "LOCATION:javascript:alert(2)",
      "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
    ].join("\r\n"));
    const e = parseVevents(ics, { timezone: NY }).events[0];
    expect(e.title).toBe("<script>alert(1)</script>");
    expect(e.location).toBe("javascript:alert(2)");
  });

  it("returns nothing for empty or non-calendar input", () => {
    expect(parseVevents("", { timezone: NY }).events).toEqual([]);
    expect(parseVevents("hello world", { timezone: NY }).events).toEqual([]);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project server tests/server/ics-parse.test.js`
Expected: FAIL — cannot resolve `src/lib/ics.js`.

- [ ] **Step 3: Implement**

`src/lib/ics.js`:

```js
// An RFC 5545 reader, scoped to what a subscribed calendar actually
// contains. Pure: no network, no clock, no DOM. Text in, events out.
//
// Task 6 adds recurrence on top of this file; this half stops at extracting
// base events and carries RRULE/EXDATE/RECURRENCE-ID through untouched.
//
// It does NOT sanitise text. Every string here comes from whoever writes
// events in the subscribed calendar, and the defence against that is the
// view using textContent -- not this file guessing at what is dangerous.

import { addDays, zonedToUtc, utcToZoned } from "../../shared/civil.js";

// Unfolding must happen before anything else. A fold point lands wherever
// octet 75 falls, which is routinely mid-word and can be mid-escape-
// sequence, so any parse that runs before this sees corrupted values.
export function unfold(text) {
  const lines = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out = [];
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}

// The name/params half and the value half are separated by the first colon
// that is NOT inside a quoted parameter value. `ATTENDEE;CN="Smith:Jones":
// mailto:...` is the case that breaks a naive indexOf(":").
export function parseLine(line) {
  let split = line.length;
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ":" && !quoted) { split = i; break; }
  }

  const head = line.slice(0, split);
  const value = split < line.length ? line.slice(split + 1) : "";

  const segments = [];
  let buf = "";
  quoted = false;
  for (const c of head) {
    if (c === '"') { quoted = !quoted; continue; }
    if (c === ";" && !quoted) { segments.push(buf); buf = ""; continue; }
    buf += c;
  }
  segments.push(buf);

  const params = {};
  for (const seg of segments.slice(1)) {
    const eq = seg.indexOf("=");
    if (eq === -1) continue;
    params[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1);
  }

  return { name: segments[0].toUpperCase(), params, value };
}

export function unescapeText(value) {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] !== "\\") { out += value[i]; continue; }
    const next = value[i + 1];
    if (next === undefined) { out += "\\"; break; }
    i += 1;
    if (next === "n" || next === "N") out += "\n";
    else out += next;
  }
  return out;
}

// P[nW][nD][T[nH][nM][nS]] -> minutes. Google emits DURATION instead of
// DTEND often enough that ignoring it would silently zero-length those
// events.
export function parseDuration(value) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    String(value).trim(),
  );
  if (!m) return null;
  const [, sign, w, d, h, min, s] = m;
  if (!w && !d && !h && !min && !s) return null;
  const total =
    Number(w || 0) * 10080 +
    Number(d || 0) * 1440 +
    Number(h || 0) * 60 +
    Number(min || 0) +
    Math.floor(Number(s || 0) / 60);
  return sign === "-" ? -total : total;
}

export function parseIcsDate(value, params, timezone) {
  const v = String(value).trim();

  if (params.VALUE === "DATE" || /^\d{8}$/.test(v)) {
    if (!/^\d{8}$/.test(v)) return null;
    return { date: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`, time: null, allDay: true };
  }

  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, hh, mm, , zulu] = m;
  const date = `${y}-${mo}-${d}`;
  const time = `${hh}:${mm}`;

  if (zulu) {
    const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm));
    return { ...utcToZoned(ms, timezone), allDay: false };
  }

  if (params.TZID && params.TZID !== timezone) {
    try {
      return { ...utcToZoned(zonedToUtc(date, time, params.TZID), timezone), allDay: false };
    } catch {
      // An unrecognised TZID makes Intl throw. Degrade this ONE event to a
      // floating time rather than lose the whole calendar.
      return { date, time, allDay: false };
    }
  }

  return { date, time, allDay: false };
}

function addMinutes(date, time, minutes) {
  const total = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + minutes;
  const dayShift = Math.floor(total / 1440);
  const within = ((total % 1440) + 1440) % 1440;
  return {
    date: dayShift ? addDays(date, dayShift) : date,
    time: `${String(Math.floor(within / 60)).padStart(2, "0")}:${String(within % 60).padStart(2, "0")}`,
  };
}

function finishEvent(props, timezone) {
  const dtstart = props.DTSTART;
  if (!dtstart) return null;

  const start = parseIcsDate(dtstart.value, dtstart.params, timezone);
  if (!start) return null;

  let endDate = start.date;
  let end = null;

  if (props.DTEND) {
    const parsed = parseIcsDate(props.DTEND.value, props.DTEND.params, timezone);
    if (parsed) {
      if (start.allDay) {
        // EXCLUSIVE. A one-day all-day event on the 22nd carries
        // DTEND 20260823. Reading it literally makes every all-day event in
        // the feed one day too long, which is the single most common .ics
        // bug there is.
        endDate = addDays(parsed.date, -1);
        if (endDate < start.date) endDate = start.date;
      } else {
        endDate = parsed.date;
        end = parsed.time;
      }
    }
  } else if (props.DURATION) {
    const minutes = parseDuration(props.DURATION.value);
    if (minutes !== null && minutes > 0) {
      if (start.allDay) {
        endDate = addDays(start.date, Math.max(0, Math.round(minutes / 1440) - 1));
      } else {
        const finish = addMinutes(start.date, start.time, minutes);
        endDate = finish.date;
        end = finish.time;
      }
    }
  }

  const exdates = [];
  for (const raw of props.EXDATE_LIST || []) {
    for (const piece of raw.value.split(",")) {
      const parsed = parseIcsDate(piece, raw.params, timezone);
      if (parsed) exdates.push(parsed.date);
    }
  }

  let recurrenceId = null;
  if (props["RECURRENCE-ID"]) {
    const parsed = parseIcsDate(
      props["RECURRENCE-ID"].value, props["RECURRENCE-ID"].params, timezone,
    );
    if (parsed) recurrenceId = parsed.date;
  }

  return {
    uid: props.UID ? props.UID.value : "",
    title: props.SUMMARY ? unescapeText(props.SUMMARY.value) : "(untitled)",
    location: props.LOCATION ? unescapeText(props.LOCATION.value) : "",
    notes: props.DESCRIPTION ? unescapeText(props.DESCRIPTION.value) : "",
    date: start.date,
    endDate,
    start: start.allDay ? null : start.time,
    end,
    allDay: start.allDay,
    rrule: props.RRULE ? props.RRULE.value : null,
    exdates,
    recurrenceId,
  };
}

export function parseVevents(text, { timezone }) {
  const events = [];
  let skipped = 0;

  // depth tracks nesting so a VALARM inside a VEVENT, or a DAYLIGHT inside
  // a VTIMEZONE, is skipped along with everything in it.
  let current = null;
  let depth = 0;

  for (const line of unfold(text)) {
    const { name, params, value } = parseLine(line);

    if (name === "BEGIN") {
      if (value.toUpperCase() === "VEVENT" && !current) {
        current = { EXDATE_LIST: [] };
        depth = 0;
      } else if (current) {
        depth += 1;
      }
      continue;
    }

    if (name === "END") {
      if (value.toUpperCase() === "VEVENT" && current && depth === 0) {
        const built = finishEvent(current, timezone);
        // STATUS:CANCELLED is dropped, not skipped -- it is a well-formed
        // event that says "this is not happening", which is different from
        // one we failed to read.
        const cancelled = current.STATUS && current.STATUS.value.toUpperCase() === "CANCELLED";
        if (built && !cancelled) events.push(built);
        else if (!built) skipped += 1;
        current = null;
      } else if (current && depth > 0) {
        depth -= 1;
      }
      continue;
    }

    if (!current || depth > 0) continue;

    if (name === "EXDATE") current.EXDATE_LIST.push({ params, value });
    else current[name] = { params, value };
  }

  return { events, skipped };
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project server tests/server/ics-parse.test.js`
Expected: PASS, 30 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/ics.js tests/server/ics-parse.test.js
git commit -m "feat: an .ics lexer that gets the exclusive all-day DTEND right"
```

---

### Task 6: `RRULE` expansion, and saying so when a rule is beyond us

The subset is bounded on purpose (spec §6.2). What matters as much as the subset is the reporting: an event whose rule we only partly understand is still shown, and its title is recorded so Settings can name it. A calendar that is quietly wrong about when something happens is worse than one that says which two events to double-check.

**Files:**
- Modify: `src/lib/ics.js`
- Test: `tests/server/ics-recur.test.js`

**Interfaces:**
- Consumes: `parseVevents` (Task 5), `addDays`, `compare`, `weekdayOf`, `daysInMonth`, `diffDays` from `shared/civil.js`.
- Produces:
  - `parseRrule(value) -> { freq, interval, count, until, byday, bymonthday, unsupported: string[] }`
  - `expandRrule(rule, startDate, { from, to, max }) -> string[]`
  - `parseIcs(text, { timezone, from, to, maxTotal }) -> { events: FeedEvent[], unsupported: [{uid,title,parts}], skipped: number }`
  - `FeedEvent = { uid, title, location, notes, date, endDate, start, end, allDay }`

- [ ] **Step 1: Write the failing test**

`tests/server/ics-recur.test.js`:

```js
import { describe, it, expect } from "vitest";
import { parseRrule, expandRrule, parseIcs } from "../../src/lib/ics.js";

const NY = "America/New_York";
const wrap = (body) => `BEGIN:VCALENDAR\r\n${body}\r\nEND:VCALENDAR\r\n`;
const WINDOW = { from: "2026-01-01", to: "2026-12-31" };
const expand = (rule, start, over = {}) =>
  expandRrule(parseRrule(rule), start, { ...WINDOW, max: 500, ...over });

describe("parseRrule", () => {
  it("reads the common parts", () => {
    expect(parseRrule("FREQ=WEEKLY;INTERVAL=2;COUNT=5;BYDAY=MO,WE")).toMatchObject({
      freq: "WEEKLY", interval: 2, count: 5, byday: ["MO", "WE"], unsupported: [],
    });
  });

  it("defaults INTERVAL to 1", () => {
    expect(parseRrule("FREQ=DAILY").interval).toBe(1);
  });

  it("reads UNTIL in both date and date-time form", () => {
    expect(parseRrule("FREQ=DAILY;UNTIL=20260310").until).toBe("2026-03-10");
    expect(parseRrule("FREQ=DAILY;UNTIL=20260310T235959Z").until).toBe("2026-03-10");
  });

  it("names the parts it does not support", () => {
    expect(parseRrule("FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO").unsupported).toContain("BYSETPOS");
    expect(parseRrule("FREQ=YEARLY;BYWEEKNO=3").unsupported).toContain("BYWEEKNO");
  });

  // Crying wolf is its own failure. A YEARLY rule whose BYMONTH just repeats
  // the start date's month is redundant, not unsupported, and reporting it
  // would train him to ignore the warning that matters.
  it("does not report a redundant BYMONTH on a yearly rule", () => {
    expect(parseRrule("FREQ=YEARLY;BYMONTH=8").unsupported).toEqual([]);
  });
});

describe("expandRrule", () => {
  it("expands daily with an interval", () => {
    expect(expand("FREQ=DAILY;INTERVAL=3;COUNT=4", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-13", "2026-08-16", "2026-08-19"]);
  });

  it("stops at UNTIL", () => {
    expect(expand("FREQ=DAILY;UNTIL=20260812", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
  });

  it("expands weekly on named days", () => {
    // 2026-08-10 is a Monday.
    expect(expand("FREQ=WEEKLY;BYDAY=MO,FR;COUNT=4", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-14", "2026-08-17", "2026-08-21"]);
  });

  it("expands every other week on named days", () => {
    expect(expand("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=3", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-24", "2026-09-07"]);
  });

  it("expands weekly with no BYDAY from the start date's weekday", () => {
    expect(expand("FREQ=WEEKLY;COUNT=3", "2026-08-10"))
      .toEqual(["2026-08-10", "2026-08-17", "2026-08-24"]);
  });

  it("expands monthly on the same day number", () => {
    expect(expand("FREQ=MONTHLY;COUNT=3", "2026-01-15"))
      .toEqual(["2026-01-15", "2026-02-15", "2026-03-15"]);
  });

  // A 31st does not exist in February. RFC 5545 says skip, not clamp --
  // clamping would silently move rent to the 28th.
  it("skips months that have no such day number", () => {
    expect(expand("FREQ=MONTHLY;COUNT=3", "2026-01-31"))
      .toEqual(["2026-01-31", "2026-03-31", "2026-05-31"]);
  });

  it("expands monthly on an ordinal weekday", () => {
    // Second Tuesday of each month.
    expect(expand("FREQ=MONTHLY;BYDAY=2TU;COUNT=3", "2026-01-13"))
      .toEqual(["2026-01-13", "2026-02-10", "2026-03-10"]);
  });

  it("expands monthly on the last weekday of the month", () => {
    expect(expand("FREQ=MONTHLY;BYDAY=-1FR;COUNT=3", "2026-01-30"))
      .toEqual(["2026-01-30", "2026-02-27", "2026-03-27"]);
  });

  it("expands monthly on BYMONTHDAY", () => {
    expect(expand("FREQ=MONTHLY;BYMONTHDAY=1;COUNT=3", "2026-01-01"))
      .toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
  });

  it("expands yearly", () => {
    expect(expand("FREQ=YEARLY;COUNT=3", "2026-08-22", { to: "2029-12-31" }))
      .toEqual(["2026-08-22", "2027-08-22", "2028-08-22"]);
  });

  it("skips non-leap years for a 29 February yearly rule", () => {
    expect(expand("FREQ=YEARLY;COUNT=2", "2024-02-29", { from: "2024-01-01", to: "2033-12-31" }))
      .toEqual(["2024-02-29", "2028-02-29"]);
  });

  it("returns only what falls inside the window", () => {
    const got = expand("FREQ=DAILY", "2020-01-01", { from: "2026-08-10", to: "2026-08-12" });
    expect(got).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
  });

  it("respects the max cap on an unterminated rule", () => {
    expect(expand("FREQ=DAILY", "2026-01-01", { max: 10 })).toHaveLength(10);
  });

  it("returns nothing for a rule with no FREQ", () => {
    expect(expand("COUNT=3", "2026-08-10")).toEqual([]);
  });
});

describe("parseIcs", () => {
  const withEvent = (lines) => wrap(["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n"));

  it("expands a recurring event into one entry per occurrence", () => {
    const ics = withEvent([
      "UID:a@x", "SUMMARY:Standup", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=DAILY;COUNT=3",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events.map((e) => e.date)).toEqual(["2026-08-10", "2026-08-11", "2026-08-12"]);
    expect(events.every((e) => e.title === "Standup")).toBe(true);
  });

  it("drops occurrences named by EXDATE", () => {
    const ics = withEvent([
      "UID:b@x", "SUMMARY:Weekly", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=DAILY;COUNT=3", "EXDATE;VALUE=DATE:20260811",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events.map((e) => e.date)).toEqual(["2026-08-10", "2026-08-12"]);
  });

  // Without this, moving one instance of a weekly meeting shows it TWICE --
  // once at the old time from the parent series, once at the new time.
  it("lets a RECURRENCE-ID override replace the occurrence it moves", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:c@x", "SUMMARY:Weekly", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=DAILY;COUNT=3", "END:VEVENT",
      "BEGIN:VEVENT", "UID:c@x", "SUMMARY:Weekly (moved)",
      "RECURRENCE-ID;VALUE=DATE:20260811", "DTSTART;VALUE=DATE:20260815", "END:VEVENT",
    ].join("\r\n"));
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    const byDate = Object.fromEntries(events.map((e) => [e.date, e.title]));
    expect(byDate["2026-08-11"]).toBeUndefined();
    expect(byDate["2026-08-15"]).toBe("Weekly (moved)");
    expect(events).toHaveLength(3);
  });

  it("carries the multi-day span onto every occurrence", () => {
    const ics = withEvent([
      "UID:d@x", "SUMMARY:Long", "DTSTART;VALUE=DATE:20260810",
      "DTEND;VALUE=DATE:20260812", "RRULE:FREQ=WEEKLY;COUNT=2",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events[0]).toMatchObject({ date: "2026-08-10", endDate: "2026-08-11" });
    expect(events[1]).toMatchObject({ date: "2026-08-17", endDate: "2026-08-18" });
  });

  it("still shows an event whose rule it only partly understands, and names it", () => {
    const ics = withEvent([
      "UID:e@x", "SUMMARY:Odd one", "DTSTART;VALUE=DATE:20260810",
      "RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO;COUNT=2",
    ]);
    const { events, unsupported } = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(events.length).toBeGreaterThan(0);
    expect(unsupported).toEqual([{ uid: "e@x", title: "Odd one", parts: ["BYSETPOS"] }]);
  });

  it("leaves a one-off outside the window out of the results", () => {
    const ics = withEvent(["UID:f@x", "SUMMARY:Old", "DTSTART;VALUE=DATE:20200101"]);
    expect(parseIcs(ics, { timezone: NY, ...WINDOW }).events).toEqual([]);
  });

  // FREQ=DAILY with neither COUNT nor UNTIL is legal .ics and expands
  // forever. The cap is what stops one such event from filling the response.
  it("caps the total across the whole feed", () => {
    const ics = withEvent([
      "UID:g@x", "SUMMARY:Forever", "DTSTART;VALUE=DATE:20260101", "RRULE:FREQ=DAILY",
    ]);
    const { events } = parseIcs(ics, { timezone: NY, ...WINDOW, maxTotal: 50 });
    expect(events).toHaveLength(50);
  });

  it("reports skipped malformed events alongside good ones", () => {
    const ics = wrap([
      "BEGIN:VEVENT", "UID:h@x", "SUMMARY:Good", "DTSTART;VALUE=DATE:20260810", "END:VEVENT",
      "BEGIN:VEVENT", "UID:i@x", "SUMMARY:Bad", "END:VEVENT",
    ].join("\r\n"));
    const got = parseIcs(ics, { timezone: NY, ...WINDOW });
    expect(got.events).toHaveLength(1);
    expect(got.skipped).toBe(1);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project server tests/server/ics-recur.test.js`
Expected: FAIL — `parseRrule is not a function`.

- [ ] **Step 3: Implement**

Append to `src/lib/ics.js` (and extend the import at the top of the file to `import { addDays, compare, weekdayOf, daysInMonth, diffDays, zonedToUtc, utcToZoned } from "../../shared/civil.js";`):

```js
// ---------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------

// Everything this parser cannot honour. Present so that an event using one
// is REPORTED rather than silently expanded wrong -- see parseIcs's
// `unsupported` return. BYMONTH is handled separately: on a yearly rule it
// is usually just restating the start date's month, and reporting a
// redundant part would train the reader to ignore the warning.
const UNSUPPORTED = ["BYSETPOS", "BYWEEKNO", "BYYEARDAY", "BYHOUR", "BYMINUTE", "BYSECOND"];

const DAY_CODES = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

const MAX_STEPS = 4000;
const MAX_PER_EVENT = 800;

const pad2 = (n) => String(n).padStart(2, "0");
const pad4 = (n) => String(n).padStart(4, "0");

export function parseRrule(value) {
  const parts = {};
  for (const piece of String(value).split(";")) {
    const eq = piece.indexOf("=");
    if (eq === -1) continue;
    parts[piece.slice(0, eq).toUpperCase()] = piece.slice(eq + 1);
  }

  const unsupported = [];
  for (const key of UNSUPPORTED) if (parts[key]) unsupported.push(key);

  const freq = parts.FREQ ? parts.FREQ.toUpperCase() : null;
  const byday = parts.BYDAY ? parts.BYDAY.split(",").map((d) => d.trim().toUpperCase()) : [];

  let bymonthday = null;
  if (parts.BYMONTHDAY) {
    const values = parts.BYMONTHDAY.split(",");
    // Multi-valued BYMONTHDAY is out of scope; take the first and say so.
    if (values.length > 1) unsupported.push("BYMONTHDAY");
    bymonthday = Number(values[0]);
    if (!Number.isFinite(bymonthday)) bymonthday = null;
  }

  let until = null;
  if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL.trim());
    if (m) until = `${m[1]}-${m[2]}-${m[3]}`;
  }

  const interval = Number(parts.INTERVAL) > 0 ? Number(parts.INTERVAL) : 1;
  const count = Number(parts.COUNT) > 0 ? Number(parts.COUNT) : null;

  return { freq, interval, count, until, byday, bymonthday, unsupported };
}

function mondayIndex(iso) {
  return (weekdayOf(iso) + 6) % 7;
}

// The nth `weekday` of a month, or null when it does not exist (a fifth
// Tuesday in a month with four). nth of -1 means the last one.
function nthWeekdayOf(year, month, weekday, nth) {
  const first = `${pad4(year)}-${pad2(month)}-01`;
  const total = daysInMonth(year, month);
  if (nth === -1) {
    const last = `${pad4(year)}-${pad2(month)}-${pad2(total)}`;
    return addDays(last, -(((weekdayOf(last) - weekday) + 7) % 7));
  }
  const firstMatch = addDays(first, ((weekday - weekdayOf(first)) + 7) % 7);
  const target = addDays(firstMatch, (nth - 1) * 7);
  return target.slice(0, 7) === first.slice(0, 7) ? target : null;
}

export function expandRrule(rule, startDate, { from, to, max = MAX_PER_EVENT }) {
  const out = [];
  if (!rule || !rule.freq || !startDate) return out;

  let produced = 0;
  let done = false;

  // One gate for every candidate, so COUNT and UNTIL mean the same thing
  // whichever branch generated the date. COUNT counts occurrences from the
  // SERIES start, including ones before the window -- that is what makes
  // "the first five" still mean the first five when you page forward.
  const offer = (date) => {
    if (done) return;
    if (rule.until && compare(date, rule.until) > 0) { done = true; return; }
    if (rule.count !== null && produced >= rule.count) { done = true; return; }
    produced += 1;
    if (compare(date, to) > 0) { done = true; return; }
    if (compare(date, from) >= 0) {
      out.push(date);
      if (out.length >= max) done = true;
    }
  };

  if (rule.freq === "DAILY" || (rule.freq === "WEEKLY" && rule.byday.length === 0)) {
    const step = rule.freq === "DAILY" ? rule.interval : rule.interval * 7;
    let cursor = startDate;
    for (let i = 0; i < MAX_STEPS && !done; i += 1) {
      offer(cursor);
      cursor = addDays(cursor, step);
    }
    return out;
  }

  if (rule.freq === "WEEKLY") {
    const days = rule.byday
      .map((code) => DAY_CODES[code.slice(-2)])
      .filter((d) => d !== undefined)
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    let weekStart = addDays(startDate, -mondayIndex(startDate));
    for (let w = 0; w < MAX_STEPS && !done; w += 1) {
      for (const day of days) {
        const date = addDays(weekStart, (day + 6) % 7);
        // The series cannot begin before its own DTSTART.
        if (compare(date, startDate) < 0) continue;
        offer(date);
        if (done) break;
      }
      weekStart = addDays(weekStart, 7 * rule.interval);
    }
    return out;
  }

  if (rule.freq === "MONTHLY") {
    const startYear = Number(startDate.slice(0, 4));
    const startMonth = Number(startDate.slice(5, 7));
    const startDay = Number(startDate.slice(8, 10));
    const ordinal = rule.byday.length ? /^(-?\d+)?([A-Z]{2})$/.exec(rule.byday[0]) : null;

    for (let i = 0; i < MAX_STEPS && !done; i += 1) {
      const index = (startYear * 12 + (startMonth - 1)) + i * rule.interval;
      const year = Math.floor(index / 12);
      const month = (index % 12) + 1;

      let date = null;
      if (ordinal) {
        const nth = ordinal[1] ? Number(ordinal[1]) : 1;
        const weekday = DAY_CODES[ordinal[2]];
        if (weekday !== undefined) date = nthWeekdayOf(year, month, weekday, nth);
      } else {
        const day = rule.bymonthday ?? startDay;
        // Skip, never clamp. RFC 5545 says a monthly rule on the 31st simply
        // does not occur in February -- clamping would silently move it.
        if (day >= 1 && day <= daysInMonth(year, month)) {
          date = `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
        }
      }

      if (!date) {
        // A month with no occurrence still consumes nothing from COUNT, but
        // it must not stall the walk either -- so just continue. The MAX_STEPS
        // bound is what guarantees termination.
        if (compare(`${pad4(year)}-${pad2(month)}-01`, to) > 0) break;
        continue;
      }
      if (compare(date, startDate) < 0) continue;
      offer(date);
    }
    return out;
  }

  if (rule.freq === "YEARLY") {
    const startYear = Number(startDate.slice(0, 4));
    const month = Number(startDate.slice(5, 7));
    const day = Number(startDate.slice(8, 10));
    for (let i = 0; i < MAX_STEPS && !done; i += 1) {
      const year = startYear + i * rule.interval;
      if (compare(`${pad4(year)}-01-01`, to) > 0) break;
      // 29 February simply does not occur in a common year.
      if (day > daysInMonth(year, month)) continue;
      offer(`${pad4(year)}-${pad2(month)}-${pad2(day)}`);
    }
    return out;
  }

  return out;
}

function occurrenceOf(raw, date) {
  const span = raw.endDate ? diffDays(raw.endDate, raw.date) : 0;
  return {
    uid: raw.uid,
    title: raw.title,
    location: raw.location,
    notes: raw.notes,
    date,
    endDate: span > 0 ? addDays(date, span) : date,
    start: raw.start,
    end: raw.end,
    allDay: raw.allDay,
  };
}

export function parseIcs(text, { timezone, from, to, maxTotal = 5000 }) {
  const { events: raws, skipped } = parseVevents(text, { timezone });
  const unsupported = [];
  const events = [];

  // A VEVENT carrying RECURRENCE-ID is an override of ONE occurrence of its
  // parent UID. Collected first so the parent's expansion can suppress that
  // date -- without this, moving one instance of a weekly meeting shows it
  // twice, at the old time and the new one.
  const overridden = new Map();
  for (const raw of raws) {
    if (!raw.recurrenceId) continue;
    const set = overridden.get(raw.uid) || new Set();
    set.add(raw.recurrenceId);
    overridden.set(raw.uid, set);
  }

  const inWindow = (d) => compare(d, from) >= 0 && compare(d, to) <= 0;

  for (const raw of raws) {
    if (events.length >= maxTotal) break;

    if (!raw.rrule || raw.recurrenceId) {
      // A one-off, or a moved single occurrence. Multi-day spans still count
      // as "in the window" if any part of them overlaps it.
      if (inWindow(raw.date) || (raw.endDate && inWindow(raw.endDate))
        || (compare(raw.date, from) < 0 && compare(raw.endDate || raw.date, to) > 0)) {
        events.push(occurrenceOf(raw, raw.date));
      }
      continue;
    }

    const rule = parseRrule(raw.rrule);
    if (rule.unsupported.length) {
      unsupported.push({ uid: raw.uid, title: raw.title, parts: rule.unsupported });
    }

    const skip = new Set(raw.exdates || []);
    for (const date of overridden.get(raw.uid) || []) skip.add(date);

    const room = Math.min(MAX_PER_EVENT, maxTotal - events.length);
    for (const date of expandRrule(rule, raw.date, { from, to, max: room })) {
      if (skip.has(date)) continue;
      events.push(occurrenceOf(raw, date));
    }
  }

  return { events, unsupported, skipped };
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project server tests/server/ics-recur.test.js`
Expected: PASS, 28 tests.

- [ ] **Step 5: Run the whole suite**

Run: `npx vitest run`
Expected: 510 passed. Task 5's tests must still pass untouched.

- [ ] **Step 6: Commit**

```bash
git add src/lib/ics.js tests/server/ics-recur.test.js
git commit -m "feat: RRULE expansion, with the unsupported parts named rather than silently mis-expanded"
```

---

### Task 7: The `calendar_feeds` table

**Files:**
- Modify: `schema.sql`
- Create: `src/db/calendar.js`
- Test: covered by Task 8's suite (this task's deliverable is exercised there; a data-access module with no caller is the [[Gate origin and session in the router]] mistake in miniature — Task 8 follows immediately).

**Interfaces:**
- Produces:
  - `getFeed(db) -> Feed | null`
  - `saveFeed(db, { id, url, label, createdAt }) -> void`
  - `deleteFeed(db) -> void`
  - `recordAttempt(db, { id, atMs, error }) -> void`
  - `recordSuccess(db, { id, atMs, etag, lastModified, eventsJson, unsupportedJson, eventCount, skipped, expandedFrom, expandedTo }) -> void`
  - `Feed = { id, url, label, etag, lastModified, events, unsupported, eventCount, skipped, expandedFrom, expandedTo, lastAttemptAt, lastSuccessAt, lastError }`

- [ ] **Step 1: Add the table**

Append to `schema.sql`:

```sql
-- Phase 3. Plaintext columns, NOT a record, for the same reason
-- debrief_state exists: the Worker itself has to read this to fetch the
-- feed, and records.body is opaque to the server everywhere except
-- src/debrief.js. A record here would break that discipline outright.
--
-- Keyed by id rather than CHECK (id = 1) even though the API allows only one
-- feed today. A singleton constraint would have to be migrated away on a
-- live database the day a second feed is wanted; a spare primary key costs
-- nothing now.
CREATE TABLE calendar_feeds (
  id               TEXT    PRIMARY KEY,
  url              TEXT    NOT NULL,
  label            TEXT    NOT NULL DEFAULT 'Subscribed',
  etag             TEXT,
  last_modified    TEXT,
  events_json      TEXT    NOT NULL DEFAULT '[]',
  unsupported_json TEXT    NOT NULL DEFAULT '[]',
  expanded_from    TEXT,
  expanded_to      TEXT,
  event_count      INTEGER NOT NULL DEFAULT 0,
  skipped_count    INTEGER NOT NULL DEFAULT 0,
  -- Two timestamps, not one. "No events this week" and "404ing since
  -- Tuesday" are indistinguishable from the dashboard otherwise, which is
  -- the same failure the debrief's last_tick_at heartbeat exists to prevent.
  last_attempt_at  INTEGER,
  last_success_at  INTEGER,
  last_error       TEXT,
  created_at       INTEGER NOT NULL
);
```

- [ ] **Step 2: Write the data access module**

`src/db/calendar.js`:

```js
// Data access for calendar_feeds. Reads and writes rows only -- "is it
// stale, should we fetch" lives in src/api/calendar.js, the same split
// src/db/debrief.js keeps against src/api/tick.js.

function rowToFeed(row) {
  if (!row) return null;
  let events = [];
  let unsupported = [];
  // A damaged cache must degrade to "no events", never take the endpoint
  // down: the row is rewritten on the next successful refresh anyway.
  try { events = JSON.parse(row.events_json); } catch { events = []; }
  try { unsupported = JSON.parse(row.unsupported_json); } catch { unsupported = []; }
  return {
    id: row.id,
    url: row.url,
    label: row.label,
    etag: row.etag,
    lastModified: row.last_modified,
    events: Array.isArray(events) ? events : [],
    unsupported: Array.isArray(unsupported) ? unsupported : [],
    eventCount: row.event_count,
    skipped: row.skipped_count,
    expandedFrom: row.expanded_from,
    expandedTo: row.expanded_to,
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    lastError: row.last_error,
  };
}

export async function getFeed(db) {
  const row = await db
    .prepare("SELECT * FROM calendar_feeds ORDER BY created_at ASC LIMIT 1")
    .first();
  return rowToFeed(row);
}

// Replaces rather than adds: the API allows exactly one feed today, and
// saving a new URL means "use this instead", not "also use this".
export async function saveFeed(db, { id, url, label, createdAt }) {
  await db.prepare("DELETE FROM calendar_feeds").run();
  await db
    .prepare("INSERT INTO calendar_feeds (id, url, label, created_at) VALUES (?, ?, ?, ?)")
    .bind(id, url, label, createdAt)
    .run();
}

export async function deleteFeed(db) {
  await db.prepare("DELETE FROM calendar_feeds").run();
}

// Written BEFORE the fetch is attempted, so a request that dies mid-flight
// still leaves evidence it happened. `error` is null on the way in and set
// on the way out.
export async function recordAttempt(db, { id, atMs, error = null }) {
  await db
    .prepare("UPDATE calendar_feeds SET last_attempt_at = ?, last_error = ? WHERE id = ?")
    .bind(atMs, error, id)
    .run();
}

export async function recordSuccess(db, {
  id, atMs, etag, lastModified, eventsJson, unsupportedJson,
  eventCount, skipped, expandedFrom, expandedTo,
}) {
  await db
    .prepare(
      `UPDATE calendar_feeds SET
         last_success_at = ?, last_attempt_at = ?, last_error = NULL,
         etag = ?, last_modified = ?,
         events_json = ?, unsupported_json = ?,
         event_count = ?, skipped_count = ?,
         expanded_from = ?, expanded_to = ?
       WHERE id = ?`,
    )
    .bind(
      atMs, atMs, etag, lastModified, eventsJson, unsupportedJson,
      eventCount, skipped, expandedFrom, expandedTo, id,
    )
    .run();
}

// A 304 changed nothing but still proves the feed is alive.
export async function recordNotModified(db, { id, atMs }) {
  await db
    .prepare("UPDATE calendar_feeds SET last_success_at = ?, last_attempt_at = ?, last_error = NULL WHERE id = ?")
    .bind(atMs, atMs, id)
    .run();
}
```

- [ ] **Step 3: Confirm the schema still applies cleanly**

`tests/server/setup.js` executes `schema.sql` statement by statement before every server suite, so any syntax error here fails the entire server project immediately.

Run: `npx vitest run --project server`
Expected: all existing server tests pass. A failure in *every* server test means the new SQL is malformed.

- [ ] **Step 4: Commit**

```bash
git add schema.sql src/db/calendar.js
git commit -m "feat: the calendar_feeds table, with attempt and success tracked separately"
```

---

### Task 8: The feed API, and the SSRF guard that keeps it from being an open proxy

The important part of this task is not the fetching. It is that `POST /api/calendar-feed/refresh` **takes no URL**. The Worker can only ever fetch something a previously authenticated request deliberately registered.

**Files:**
- Create: `src/api/calendar.js`
- Modify: `src/index.js`
- Test: `tests/server/calendar-api.test.js`

**Interfaces:**
- Consumes: `src/db/calendar.js` (Task 7), `parseIcs` (Task 6), `getDebriefState` from `src/db/debrief.js`, `todayCivil`/`addDays` from `shared/civil.js`, `json`/`readJson`/`HttpError` from `src/lib/http.js`.
- Produces:
  - `normaliseFeedUrl(raw) -> string` (throws `HttpError(400)`)
  - `refreshFeed(env, { force, now, fetchImpl }) -> { status, feed }` where status is one of `"none" | "fresh" | "updated" | "notmodified" | "error"`
  - `handleCalendarFeedGet/Post/Delete/Refresh(request, env)`

- [ ] **Step 1: Write the failing test**

`tests/server/calendar-api.test.js`:

```js
import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { describe, it, expect, beforeEach } from "vitest";
import worker from "../../src/index.js";
import { normaliseFeedUrl, refreshFeed } from "../../src/api/calendar.js";
import { getFeed, saveFeed } from "../../src/db/calendar.js";

const ORIGIN = "https://os.test";
const TOKEN = "a".repeat(64);

async function call(path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("origin", ORIGIN);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

async function signedIn() {
  await call("/api/setup", {
    method: "POST",
    body: JSON.stringify({ authToken: TOKEN, kdfSalt: "cafebabe", kdfIterations: 600000 }),
  });
  const res = await call("/api/login", { method: "POST", body: JSON.stringify({ authToken: TOKEN }) });
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

const ICS = [
  "BEGIN:VCALENDAR", "VERSION:2.0",
  "BEGIN:VEVENT", "UID:x@y", "SUMMARY:Dentist",
  "DTSTART;VALUE=DATE:20260822", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

const stubFetch = (body = ICS, init = {}) =>
  async () => new Response(body, { status: 200, headers: { etag: '"v1"' }, ...init });

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM vault").run();
  await env.DB.prepare("DELETE FROM sessions").run();
  await env.DB.prepare("DELETE FROM calendar_feeds").run();
  await env.DB.prepare("DELETE FROM debrief_state").run();
});

describe("normaliseFeedUrl", () => {
  it("accepts a plain https URL", () => {
    expect(normaliseFeedUrl("https://calendar.example.com/a.ics"))
      .toBe("https://calendar.example.com/a.ics");
  });

  it("rewrites webcal:// to https://, which is all webcal ever meant", () => {
    expect(normaliseFeedUrl("webcal://p1.icloud.com/pub/x"))
      .toBe("https://p1.icloud.com/pub/x");
  });

  // Enumerated, not sampled. Each of these is a separate way to make the
  // Worker fetch something it should not, and a guard that catches four of
  // five is not a guard.
  const REJECTED = [
    ["plain http", "http://example.com/a.ics"],
    ["a file URL", "file:///etc/passwd"],
    ["localhost", "https://localhost/a.ics"],
    ["a localhost subdomain", "https://foo.localhost/a.ics"],
    ["an mDNS .local name", "https://printer.local/a.ics"],
    ["a .internal name", "https://metadata.internal/a.ics"],
    ["a literal IPv4 address", "https://169.254.169.254/latest/meta-data"],
    ["a loopback address", "https://127.0.0.1/a.ics"],
    ["a literal IPv6 address", "https://[::1]/a.ics"],
    ["a decimal-encoded IP", "https://2130706433/a.ics"],
    ["credentials in the URL", "https://user:pass@example.com/a.ics"],
    ["nonsense", "not a url at all"],
  ];

  for (const [label, url] of REJECTED) {
    it(`rejects ${label}`, () => {
      expect(() => normaliseFeedUrl(url)).toThrow();
    });
  }
});

describe("route gating", () => {
  const ROUTES = [
    ["GET", "/api/calendar-feed"],
    ["POST", "/api/calendar-feed"],
    ["DELETE", "/api/calendar-feed"],
    ["POST", "/api/calendar-feed/refresh"],
  ];

  for (const [method, path] of ROUTES) {
    it(`${method} ${path} is 401 without a session`, async () => {
      const res = await call(path, {
        method,
        body: method === "POST" ? JSON.stringify({ url: "https://x.test/a.ics" }) : undefined,
      });
      expect(res.status).toBe(401);
    });
  }

  it("rejects a cross-origin write even with a valid cookie", async () => {
    const cookie = await signedIn();
    const ctx = createExecutionContext();
    const res = await worker.fetch(
      new Request(`${ORIGIN}/api/calendar-feed`, {
        method: "DELETE",
        headers: { origin: "https://evil.test", cookie },
      }),
      env, ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(403);
  });
});

describe("refreshFeed", () => {
  const install = () =>
    saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });

  it("reports none when no feed is registered", async () => {
    expect((await refreshFeed(env, { fetchImpl: stubFetch() })).status).toBe("none");
  });

  it("fetches, parses and stores", async () => {
    await install();
    const res = await refreshFeed(env, { fetchImpl: stubFetch(), now: () => Date.parse("2026-08-01T12:00:00Z") });
    expect(res.status).toBe("updated");
    const feed = await getFeed(env.DB);
    expect(feed.eventCount).toBe(1);
    expect(feed.events[0]).toMatchObject({ title: "Dentist", date: "2026-08-22" });
    expect(feed.lastSuccessAt).toBeTruthy();
    expect(feed.lastError).toBeNull();
  });

  it("sends If-None-Match once it has an etag, and a 304 keeps the cache", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });

    let seen = null;
    const conditional = async (url, init) => {
      seen = init.headers["If-None-Match"];
      return new Response(null, { status: 304 });
    };
    const res = await refreshFeed(env, {
      fetchImpl: conditional, force: true, now: () => t0 + 60_000,
    });

    expect(seen).toBe('"v1"');
    expect(res.status).toBe("notmodified");
    const feed = await getFeed(env.DB);
    expect(feed.eventCount).toBe(1);
    expect(feed.lastSuccessAt).toBe(t0 + 60_000);
  });

  it("returns the cache untouched inside the rate-limit window", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });

    let called = false;
    const res = await refreshFeed(env, {
      now: () => t0 + 60_000,
      fetchImpl: async () => { called = true; return new Response(ICS); },
    });

    expect(res.status).toBe("fresh");
    expect(called).toBe(false);
  });

  it("force overrides the rate limit", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });
    const res = await refreshFeed(env, { fetchImpl: stubFetch(), force: true, now: () => t0 + 1000 });
    expect(res.status).toBe("updated");
  });

  it("records an upstream error without losing the events it already had", async () => {
    await install();
    const t0 = Date.parse("2026-08-01T12:00:00Z");
    await refreshFeed(env, { fetchImpl: stubFetch(), now: () => t0 });

    const res = await refreshFeed(env, {
      force: true,
      now: () => t0 + 60_000,
      fetchImpl: async () => new Response("nope", { status: 404 }),
    });

    expect(res.status).toBe("error");
    const feed = await getFeed(env.DB);
    expect(feed.lastError).toContain("404");
    expect(feed.eventCount).toBe(1);
    expect(feed.lastAttemptAt).toBe(t0 + 60_000);
    expect(feed.lastSuccessAt).toBe(t0);
  });

  it("records a thrown network error rather than propagating it", async () => {
    await install();
    const res = await refreshFeed(env, {
      force: true,
      fetchImpl: async () => { throw new Error("connection reset"); },
    });
    expect(res.status).toBe("error");
    expect((await getFeed(env.DB)).lastError).toContain("connection reset");
  });

  it("refuses a body larger than the cap", async () => {
    await install();
    const huge = "x".repeat(64 * 1024);
    const body = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 100; i += 1) controller.enqueue(new TextEncoder().encode(huge));
        controller.close();
      },
    });
    const res = await refreshFeed(env, {
      force: true,
      fetchImpl: async () => new Response(body, { status: 200 }),
    });
    expect(res.status).toBe("error");
    expect((await getFeed(env.DB)).lastError).toMatch(/too large/i);
  });

  it("reports a feed that parses to zero events as a success, not a failure", async () => {
    await install();
    const empty = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
    const res = await refreshFeed(env, { force: true, fetchImpl: stubFetch(empty) });
    expect(res.status).toBe("updated");
    const feed = await getFeed(env.DB);
    expect(feed.eventCount).toBe(0);
    expect(feed.lastError).toBeNull();
    expect(feed.lastSuccessAt).toBeTruthy();
  });
});

describe("the routes", () => {
  it("POST registers, refreshes immediately, and reports the result", async () => {
    const cookie = await signedIn();
    // The route uses the real fetch, which cannot reach x.test from the test
    // runtime -- so this asserts the SHAPE and that the failure is recorded,
    // not that the network works. refreshFeed's own tests cover the fetch.
    const res = await call("/api/calendar-feed", {
      method: "POST", headers: { cookie },
      body: JSON.stringify({ url: "https://x.test/a.ics", label: "Phone" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.feed.url).toBe("https://x.test/a.ics");
    expect(body.feed.label).toBe("Phone");
  });

  it("POST rejects a bad URL with 400 and stores nothing", async () => {
    const cookie = await signedIn();
    const res = await call("/api/calendar-feed", {
      method: "POST", headers: { cookie },
      body: JSON.stringify({ url: "https://127.0.0.1/a.ics" }),
    });
    expect(res.status).toBe(400);
    expect(await getFeed(env.DB)).toBeNull();
  });

  it("GET answers with a null feed before one is registered", async () => {
    const cookie = await signedIn();
    const res = await call("/api/calendar-feed", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ feed: null });
  });

  it("DELETE forgets the feed", async () => {
    const cookie = await signedIn();
    await saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });
    const res = await call("/api/calendar-feed", { method: "DELETE", headers: { cookie } });
    expect(res.status).toBe(200);
    expect(await getFeed(env.DB)).toBeNull();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project server tests/server/calendar-api.test.js`
Expected: FAIL — cannot resolve `src/api/calendar.js`.

- [ ] **Step 3: Implement the API module**

`src/api/calendar.js`:

```js
// The subscribed-feed endpoints.
//
// The load-bearing decision here is that /refresh takes NO url argument.
// An endpoint that fetches a caller-supplied URL is server-side request
// forgery, and a session gate in front of it is a mitigation, not a fix.
// The URL is REGISTERED by POST /api/calendar-feed, validated once at that
// moment, and stored; every fetch afterwards can only reach a host a
// previously authenticated request deliberately chose.
//
// No checkOrigin/requireSession here on purpose -- src/index.js gates the
// whole /api/* namespace centrally (Task 15B). Re-adding either would
// reintroduce the per-handler belief that produced the /api/setup hole.

import { json, readJson, HttpError } from "../lib/http.js";
import { todayCivil, addDays } from "../../shared/civil.js";
import { parseIcs } from "../lib/ics.js";
import { getDebriefState } from "../db/debrief.js";
import {
  getFeed, saveFeed, deleteFeed, recordAttempt, recordSuccess, recordNotModified,
} from "../db/calendar.js";

const MAX_BYTES = 5 * 1024 * 1024;
const RATE_LIMIT_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const WINDOW_DAYS = 365;

// Hosts that must never be fetched. Each entry is a distinct way to point a
// URL at something that is not a public calendar server.
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV6 = /^\[.*\]$/;
const ALL_DIGITS = /^\d+$/;

export function normaliseFeedUrl(raw) {
  // webcal:// is not a real protocol -- it means "this is a calendar, fetch
  // it over https". Rewritten as a string before parsing, because the URL
  // API refuses to reassign .protocol between a non-special and a special
  // scheme.
  const text = String(raw || "").trim().replace(/^webcal:\/\//i, "https://");

  let url;
  try {
    url = new URL(text);
  } catch {
    throw new HttpError(400, "that is not a URL");
  }

  if (url.protocol !== "https:") throw new HttpError(400, "the calendar URL has to be https");
  if (url.username || url.password) throw new HttpError(400, "take the username and password out of that URL");

  const host = url.hostname.toLowerCase();
  if (IPV4.test(host) || IPV6.test(host) || ALL_DIGITS.test(host)) {
    throw new HttpError(400, "that has to be a hostname, not an IP address");
  }
  if (host === "localhost" || host.endsWith(".localhost")
    || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new HttpError(400, "that host is not reachable from the server");
  }

  return url.toString();
}

// Reads the body with a hard ceiling. A `content-length` header cannot be
// trusted (a hostile or broken server may omit it), so the cap is enforced
// on the bytes actually received.
async function readCapped(response, maxBytes) {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("the calendar feed is too large");
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(merged);
}

export async function refreshFeed(env, { force = false, now = Date.now, fetchImpl = fetch } = {}) {
  const feed = await getFeed(env.DB);
  if (!feed) return { status: "none", feed: null };

  const at = now();
  if (!force && feed.lastAttemptAt && at - feed.lastAttemptAt < RATE_LIMIT_MS) {
    return { status: "fresh", feed };
  }

  // Stamped before the fetch, so a request that dies mid-flight still leaves
  // evidence that it was tried.
  await recordAttempt(env.DB, { id: feed.id, atMs: at });

  try {
    const headers = {};
    if (feed.etag) headers["If-None-Match"] = feed.etag;
    if (feed.lastModified) headers["If-Modified-Since"] = feed.lastModified;

    const response = await fetchImpl(feed.url, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (response.status === 304) {
      await recordNotModified(env.DB, { id: feed.id, atMs: at });
      return { status: "notmodified", feed: await getFeed(env.DB) };
    }

    if (!response.ok) {
      throw new Error(`the calendar server answered ${response.status}`);
    }

    const text = await readCapped(response, MAX_BYTES);
    const { timezone } = await getDebriefState(env.DB);
    const today = todayCivil(at, timezone);
    const from = addDays(today, -WINDOW_DAYS);
    const to = addDays(today, WINDOW_DAYS);

    const parsed = parseIcs(text, { timezone, from, to });

    await recordSuccess(env.DB, {
      id: feed.id,
      atMs: at,
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
      eventsJson: JSON.stringify(parsed.events),
      unsupportedJson: JSON.stringify(parsed.unsupported),
      eventCount: parsed.events.length,
      skipped: parsed.skipped,
      expandedFrom: from,
      expandedTo: to,
    });

    return { status: "updated", feed: await getFeed(env.DB) };
  } catch (err) {
    // Recorded, never swallowed, and never rethrown into the caller: a
    // broken feed must not blank the calendar or 500 the app. The message
    // is what Settings shows him, so it has to survive.
    await recordAttempt(env.DB, {
      id: feed.id,
      atMs: at,
      error: String(err && err.message ? err.message : err).slice(0, 300),
    });
    return { status: "error", feed: await getFeed(env.DB) };
  }
}

export async function handleCalendarFeedGet(request, env) {
  return json({ feed: await getFeed(env.DB) });
}

export async function handleCalendarFeedPost(request, env) {
  const body = await readJson(request);
  const url = normaliseFeedUrl(body.url);
  const label = String(body.label || "Subscribed").trim().slice(0, 60) || "Subscribed";

  await saveFeed(env.DB, { id: crypto.randomUUID(), url, label, createdAt: Date.now() });

  // Refresh immediately, so saving either proves itself or says why not.
  // A save that reports success and leaves an empty calendar behind is the
  // failure this avoids.
  const result = await refreshFeed(env, { force: true });
  return json({ status: result.status, feed: result.feed });
}

export async function handleCalendarFeedDelete(request, env) {
  await deleteFeed(env.DB);
  return json({ ok: true });
}

export async function handleCalendarFeedRefresh(request, env) {
  // Deliberately reads nothing from the request body. See this file's header.
  const result = await refreshFeed(env, { force: true });
  return json({ status: result.status, feed: result.feed });
}
```

- [ ] **Step 4: Wire the routes**

In `src/index.js`, add to the import block:

```js
import {
  handleCalendarFeedGet,
  handleCalendarFeedPost,
  handleCalendarFeedDelete,
  handleCalendarFeedRefresh,
} from "./api/calendar.js";
```

and add these four lines beside the existing route table, **after** the session gate and before the `/api/` 404:

```js
  if (path === "/api/calendar-feed" && method === "GET") return handleCalendarFeedGet(request, env);
  if (path === "/api/calendar-feed" && method === "POST") return handleCalendarFeedPost(request, env);
  if (path === "/api/calendar-feed" && method === "DELETE") return handleCalendarFeedDelete(request, env);
  if (path === "/api/calendar-feed/refresh" && method === "POST") return handleCalendarFeedRefresh(request, env);
```

Do **not** add anything to `OPEN_PATHS`. All four routes are session-gated, which is what the route-gating suite above pins.

- [ ] **Step 5: Run and confirm it passes**

Run: `npx vitest run --project server tests/server/calendar-api.test.js`
Expected: PASS, 34 tests.

- [ ] **Step 6: Run the whole suite and build**

Run: `npx vitest run && npm run build`
Expected: 544 passed, clean build. `tests/server/gates.test.js` must still pass — it enumerates `OPEN_PATHS` and would catch a route accidentally opened.

- [ ] **Step 7: Commit**

```bash
git add src/api/calendar.js src/index.js tests/server/calendar-api.test.js
git commit -m "feat: the feed API, with the URL registered rather than passed

/refresh takes no url argument, so the Worker can only ever fetch a host a
previously authenticated request deliberately saved. The rejection table is
enumerated rather than sampled -- a guard that catches four of five ways to
point a URL somewhere private is not a guard."
```

---

### Task 9: Refresh the feed from the existing cron tick

Small, and it costs nothing today: the pinger Worker is not pasted yet, so `/api/tick` never fires. This is here so the calendar gets warmer the day he does paste it, without a second thing to remember.

**Files:**
- Modify: `src/api/tick.js`
- Test: `tests/server/tick.test.js` (extend)

**Interfaces:**
- Consumes: `refreshFeed`, `getFeed`.

- [ ] **Step 1: Write the failing test**

Append to `tests/server/tick.test.js`:

```js
describe("calendar feed refresh on tick", () => {
  it("refreshes a feed that has not been fetched for over 30 minutes", async () => {
    // ...existing tick setup helpers in this file...
    await saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });
    await recordAttempt(env.DB, { id: "f1", atMs: Date.now() - 40 * 60 * 1000 });

    const res = await signedTick();
    expect(res.status).toBe(200);

    const feed = await getFeed(env.DB);
    expect(feed.lastAttemptAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it("leaves a recently-fetched feed alone", async () => {
    await saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });
    const recent = Date.now() - 60_000;
    await recordAttempt(env.DB, { id: "f1", atMs: recent });

    await signedTick();

    expect((await getFeed(env.DB)).lastAttemptAt).toBe(recent);
  });

  // The tick's real job is the 9 AM push. A calendar feed that 500s must
  // never be able to stop it.
  it("still completes the tick when the feed refresh throws", async () => {
    await saveFeed(env.DB, { id: "f1", url: "https://x.test/a.ics", label: "Sub", createdAt: 1 });
    const res = await signedTick();
    expect(res.status).toBe(200);
    const state = await getDebriefState(env.DB);
    expect(state.lastTickAt).toBeTruthy();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project server tests/server/tick.test.js`
Expected: FAIL — the feed is never refreshed.

- [ ] **Step 3: Implement**

In `src/api/tick.js`, after the heartbeat is recorded and after the debrief decision completes, add:

```js
// Opportunistic, and deliberately last: the tick's actual job is the 9 AM
// push, and a calendar feed that hangs or throws must never be able to stop
// it. Its own errors are already recorded inside refreshFeed (into
// calendar_feeds.last_error), so the catch here has something to point at
// rather than being the empty catch that hides a failure entirely.
const STALE_MS = 30 * 60 * 1000;
try {
  const feed = await getFeed(env.DB);
  if (feed && (!feed.lastAttemptAt || Date.now() - feed.lastAttemptAt > STALE_MS)) {
    await refreshFeed(env);
  }
} catch (err) {
  console.error("calendar feed refresh failed during tick:", err);
}
```

with the matching imports:

```js
import { refreshFeed } from "./calendar.js";
import { getFeed } from "../db/calendar.js";
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project server tests/server/tick.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/api/tick.js tests/server/tick.test.js
git commit -m "feat: the cron tick refreshes a stale calendar feed, without being able to break the push"
```

---

### Task 10: The client's feed reader

Bridges the server side to the UI, and makes the feed survive being offline.

**Files:**
- Create: `client/core/feed.js`
- Test: `tests/client/feed.test.js`

**Interfaces:**
- Consumes: `store.meta(k)` / `store.setMeta(k, v)` from `client/core/store.js`.
- Produces:
  - `createFeedClient({ store, fetchImpl }) -> { cached(), load(), forceRefresh() }`
  - `FEED_CACHE_KEY = "feed_cache"`
  - Each returns `{ feed, offline }` where `feed` is the server's feed object or `null`.

**Note the departure from spec §7:** the cache is a `meta` key, not a new IndexedDB object store, so the database version stays at 1. See the File Structure section for why.

- [ ] **Step 1: Write the failing test**

`tests/client/feed.test.js`:

```js
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createFeedClient, FEED_CACHE_KEY } from "../../client/core/feed.js";

let dbCounter = 0;
async function freshStore() {
  const db = await openDb(`test-feed-${dbCounter++}`);
  return createStore({ db, deviceId: "dev-a" });
}

const FEED = {
  id: "f1", label: "Phone", url: "https://x.test/a.ics",
  events: [{ uid: "u1", title: "Dentist", date: "2026-08-22", allDay: true }],
  eventCount: 1, skipped: 0, unsupported: [],
  lastAttemptAt: 100, lastSuccessAt: 100, lastError: null,
};

const ok = (payload) => async () => new Response(JSON.stringify(payload), {
  status: 200, headers: { "content-type": "application/json" },
});

describe("createFeedClient", () => {
  it("returns a null feed before anything is cached or fetched", async () => {
    const store = await freshStore();
    const client = createFeedClient({ store, fetchImpl: ok({ feed: null }) });
    expect(await client.cached()).toEqual({ feed: null, offline: false });
  });

  it("load() fetches and caches", async () => {
    const store = await freshStore();
    const client = createFeedClient({ store, fetchImpl: ok({ feed: FEED }) });

    const got = await client.load();
    expect(got.feed.events[0].title).toBe("Dentist");
    expect(got.offline).toBe(false);

    const cached = await store.meta(FEED_CACHE_KEY);
    expect(cached.feed.eventCount).toBe(1);
  });

  it("cached() reads the last good response without touching the network", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();

    let called = false;
    const client = createFeedClient({
      store,
      fetchImpl: async () => { called = true; return new Response("{}"); },
    });
    const got = await client.cached();
    expect(called).toBe(false);
    expect(got.feed.events[0].title).toBe("Dentist");
  });

  // The whole reason this cache exists. A local-first app that shows an
  // empty calendar the moment the network drops has the same shape as the
  // "empty dashboard labelled Synced" bug.
  it("falls back to the cache and flags offline when the fetch throws", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();

    const client = createFeedClient({
      store,
      fetchImpl: async () => { throw new TypeError("Failed to fetch"); },
    });
    const got = await client.load();
    expect(got.offline).toBe(true);
    expect(got.feed.events[0].title).toBe("Dentist");
  });

  it("falls back to the cache on a non-ok response too", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();
    const client = createFeedClient({
      store, fetchImpl: async () => new Response("nope", { status: 500 }),
    });
    const got = await client.load();
    expect(got.offline).toBe(true);
    expect(got.feed.eventCount).toBe(1);
  });

  it("clears the cache when the server says there is no feed", async () => {
    const store = await freshStore();
    await createFeedClient({ store, fetchImpl: ok({ feed: FEED }) }).load();
    await createFeedClient({ store, fetchImpl: ok({ feed: null }) }).load();
    expect((await store.meta(FEED_CACHE_KEY)).feed).toBeNull();
  });

  it("forceRefresh posts first, then caches what comes back", async () => {
    const store = await freshStore();
    const seen = [];
    const client = createFeedClient({
      store,
      fetchImpl: async (url, init) => {
        seen.push(`${init?.method || "GET"} ${url}`);
        return new Response(JSON.stringify({ status: "updated", feed: FEED }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      },
    });

    const got = await client.forceRefresh();
    expect(seen).toEqual(["POST /api/calendar-feed/refresh"]);
    expect(got.feed.eventCount).toBe(1);
    expect((await store.meta(FEED_CACHE_KEY)).feed.eventCount).toBe(1);
  });

  it("survives a cache entry that is not the shape it expects", async () => {
    const store = await freshStore();
    await store.setMeta(FEED_CACHE_KEY, { k: FEED_CACHE_KEY, v: "garbage" });
    const client = createFeedClient({ store, fetchImpl: async () => { throw new Error("down"); } });
    expect(await client.cached()).toEqual({ feed: null, offline: false });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project client tests/client/feed.test.js`
Expected: FAIL — cannot resolve `client/core/feed.js`.

- [ ] **Step 3: Implement**

`client/core/feed.js`:

```js
// The client half of the subscribed feed. Feed events are NOT records:
// they are derived, they are not his, and they are re-derivable, so putting
// them in `records` would push someone else's calendar through his sync,
// his backups and his export.
//
// They are cached in `meta` rather than a new object store deliberately.
// idb.js opens the database at version 1; adding a store means version 2,
// and an upgrade fires `blocked` while another tab of an installed PWA
// still holds the database open. A cache does not justify that risk.

export const FEED_CACHE_KEY = "feed_cache";

function unwrap(entry) {
  // store.meta() returns the stored `v`. Anything that is not the shape we
  // wrote is treated as absent -- the next successful load overwrites it.
  if (!entry || typeof entry !== "object" || !("feed" in entry)) return null;
  return entry;
}

export function createFeedClient({ store, fetchImpl = fetch }) {
  async function readCache() {
    return unwrap(await store.meta(FEED_CACHE_KEY));
  }

  async function writeCache(feed) {
    await store.setMeta(FEED_CACHE_KEY, { feed, cachedAt: Date.now() });
  }

  async function fromServer(request) {
    const cache = await readCache();
    try {
      const res = await request();
      if (!res.ok) return { feed: cache ? cache.feed : null, offline: true };
      const body = await res.json();
      const feed = body.feed ?? null;
      await writeCache(feed);
      return { feed, offline: false };
    } catch {
      // Offline, or the server is unreachable. Show the last good calendar
      // rather than an empty month -- and SAY it is stale, which is what
      // the offline flag is for.
      return { feed: cache ? cache.feed : null, offline: true };
    }
  }

  return {
    async cached() {
      const cache = await readCache();
      return { feed: cache ? cache.feed : null, offline: false };
    },

    load: () => fromServer(() => fetchImpl("/api/calendar-feed")),

    forceRefresh: () => fromServer(() => fetchImpl("/api/calendar-feed/refresh", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    })),
  };
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project client tests/client/feed.test.js`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add client/core/feed.js tests/client/feed.test.js
git commit -m "feat: the client feed reader, cached in meta so an offline month is not an empty one"
```

---

### Task 11: The event form

Reuses `client/ui/task-form.js`'s repeat controls rather than growing a second copy. Those three exports (`REPEAT_KINDS`, `repeatFormValues`, `repeatFromFormValues`) are pure and are already the single source of truth for serialising a repeat rule; a local imitation is exactly the mistake the Console build kept catching — *"chassis component or local imitation?"*

**Files:**
- Create: `client/ui/event-form.js`
- Modify: `public/app.css`
- Test: `tests/client/event-form.test.js`

**Interfaces:**
- Consumes: `REPEAT_KINDS`, `repeatFormValues`, `repeatFromFormValues` from `client/ui/task-form.js`; `assertValidEvent`, `EventValidationError` from `client/core/events-model.js`.
- Produces:
  - `eventFormValues(event) -> FormValues` (pure)
  - `eventFromFormValues(values) -> EventBody` (pure, throws `EventValidationError`)
  - `buildEventForm({ initial, submitLabel, onDone, onCancel }) -> { form, titleInput }`

- [ ] **Step 1: Write the failing test**

Only the two pure functions are tested here — there is no DOM environment, which is this codebase's standing convention. The form itself is verified by driving it in Task 15.

`tests/client/event-form.test.js`:

```js
import { describe, it, expect } from "vitest";
import { eventFormValues, eventFromFormValues } from "../../client/ui/event-form.js";
import { EventValidationError } from "../../client/core/events-model.js";

const base = {
  title: "Dentist", notes: "", date: "2026-08-22", endDate: null,
  start: "14:30", end: "15:15", location: "Main St", repeat: null,
};

describe("eventFormValues", () => {
  it("fills every control from an existing event", () => {
    expect(eventFormValues(base)).toMatchObject({
      title: "Dentist", date: "2026-08-22", start: "14:30", end: "15:15",
      location: "Main St", allDay: false, multiDay: false,
    });
  });

  it("reads an all-day event as all-day", () => {
    expect(eventFormValues({ ...base, start: null, end: null }).allDay).toBe(true);
  });

  it("reads a multi-day event as multi-day", () => {
    expect(eventFormValues({ ...base, endDate: "2026-08-24" })).toMatchObject({
      multiDay: true, endDate: "2026-08-24",
    });
  });

  it("gives an empty form sane defaults rather than undefined", () => {
    expect(eventFormValues({})).toMatchObject({
      title: "", start: "", end: "", location: "", allDay: true, multiDay: false,
    });
  });
});

describe("eventFromFormValues", () => {
  const values = (over = {}) => ({
    title: "Dentist", notes: "", date: "2026-08-22", endDate: "",
    start: "14:30", end: "15:15", location: "Main St",
    allDay: false, multiDay: false, repeatKind: "", ...over,
  });

  it("round-trips a timed event", () => {
    expect(eventFromFormValues(values())).toMatchObject({
      title: "Dentist", date: "2026-08-22", start: "14:30", end: "15:15",
    });
  });

  // The checkbox is the source of truth, not whatever is left sitting in
  // the time inputs. Without this, ticking "all day" on an event that had
  // times saves an all-day event that still carries 14:30.
  it("drops the times when all-day is ticked", () => {
    expect(eventFromFormValues(values({ allDay: true }))).toMatchObject({
      start: null, end: null,
    });
  });

  it("drops endDate when multi-day is unticked", () => {
    expect(eventFromFormValues(values({ endDate: "2026-08-24", multiDay: false })).endDate)
      .toBeNull();
  });

  it("keeps endDate when multi-day is ticked", () => {
    expect(eventFromFormValues(values({ endDate: "2026-08-24", multiDay: true })).endDate)
      .toBe("2026-08-24");
  });

  it("throws before any side effect for an end before a start", () => {
    expect(() => eventFromFormValues(values({ start: "15:00", end: "14:00" })))
      .toThrow(EventValidationError);
  });

  it("throws for a repeating multi-day event", () => {
    expect(() => eventFromFormValues(values({
      multiDay: true, endDate: "2026-08-24", repeatKind: "days", n: 1,
    }))).toThrow(EventValidationError);
  });

  it("throws for a weekdays rule with nothing checked", () => {
    expect(() => eventFromFormValues(values({ repeatKind: "weekdays", weekdays: [] })))
      .toThrow(EventValidationError);
  });

  it("carries the repeat interval through", () => {
    expect(eventFromFormValues(values({ repeatKind: "weeks", n: 2, anchor: "date" })).repeat)
      .toMatchObject({ kind: "weeks", n: 2 });
  });

  // An event is never "completed", so there is no completion to anchor to.
  it("always anchors a repeat to the date, never to completion", () => {
    expect(eventFromFormValues(values({ repeatKind: "days", n: 3, anchor: "date" })).repeat.anchor)
      .toBe("date");
  });

  it("trims the title", () => {
    expect(eventFromFormValues(values({ title: "  Dentist  " })).title).toBe("Dentist");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project client tests/client/event-form.test.js`
Expected: FAIL — cannot resolve `client/ui/event-form.js`.

- [ ] **Step 3: Implement**

`client/ui/event-form.js`:

```js
// Add/edit an event. Same split as task-form.js: the two pure functions
// below are the single source of truth for what the controls mean, tested
// directly, and the DOM builder just wires them up -- so a populate-then-
// submit round trip is testable without a DOM environment.
//
// The repeat controls are IMPORTED from task-form.js, not reimplemented.
// They are pure, they are already the one place that decides how a repeat
// rule serialises, and a local copy is exactly the "chassis component or
// local imitation?" mistake.

import { REPEAT_KINDS, repeatFormValues, repeatFromFormValues } from "./task-form.js";
import { assertValidEvent, EventValidationError } from "../core/events-model.js";

export function eventFormValues(event = {}) {
  return {
    title: event.title || "",
    notes: event.notes || "",
    date: event.date || "",
    endDate: event.endDate || "",
    start: event.start || "",
    end: event.end || "",
    location: event.location || "",
    allDay: !event.start,
    multiDay: Boolean(event.endDate && event.endDate !== event.date),
    ...repeatFormValues(event.repeat),
  };
}

export function eventFromFormValues(values) {
  // The checkboxes win over whatever is left sitting in the inputs they
  // disable. Reading the inputs directly would save an "all day" event that
  // still carries 14:30 the moment someone unticks a box.
  const allDay = Boolean(values.allDay);
  const multiDay = Boolean(values.multiDay);

  const body = {
    title: String(values.title || "").trim(),
    notes: String(values.notes || ""),
    date: values.date || null,
    endDate: multiDay && values.endDate ? values.endDate : null,
    start: allDay ? null : (values.start || null),
    end: allDay ? null : (values.end || null),
    location: String(values.location || ""),
    repeat: values.repeatKind ? repeatFromFormValues({ ...values, kind: values.repeatKind }) : null,
    createdAt: values.createdAt || Date.now(),
  };

  // Throws before the caller does anything, which is what lets the submit
  // handler show a message without having created a thing first.
  assertValidEvent(body);
  return body;
}

function fieldWrap(labelText) {
  const wrap = document.createElement("div");
  wrap.className = "event-field";
  const label = document.createElement("label");
  label.className = "event-label";
  label.textContent = labelText;
  wrap.append(label);
  return wrap;
}

function textInput(type, value, { maxLength } = {}) {
  const input = document.createElement("input");
  input.type = type;
  input.className = "event-input";
  input.value = value || "";
  if (maxLength) input.maxLength = maxLength;
  return input;
}

function checkboxRow(labelText, checked) {
  const row = document.createElement("label");
  row.className = "event-toggle-row";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "event-checkbox check";
  box.checked = checked;
  const text = document.createElement("span");
  text.textContent = labelText;
  row.append(box, text);
  return { row, box };
}

export function buildEventForm({ initial = {}, submitLabel = "Save", onDone, onCancel }) {
  const values = eventFormValues(initial);

  const form = document.createElement("form");
  form.className = "event-form";

  const titleField = fieldWrap("Title");
  const titleInput = textInput("text", values.title, { maxLength: 200 });
  titleInput.required = true;
  titleField.append(titleInput);

  const dateField = fieldWrap("Date");
  const dateInput = textInput("date", values.date);
  dateInput.required = true;
  dateField.append(dateInput);

  const { row: allDayRow, box: allDayBox } = checkboxRow("All day", values.allDay);

  const timesField = fieldWrap("Time");
  const startInput = textInput("time", values.start);
  const endInput = textInput("time", values.end);
  const timesRow = document.createElement("div");
  timesRow.className = "event-times";
  timesRow.append(startInput, endInput);
  timesField.append(timesRow);

  const { row: multiDayRow, box: multiDayBox } = checkboxRow("Runs over several days", values.multiDay);

  const endDateField = fieldWrap("Last day");
  const endDateInput = textInput("date", values.endDate);
  endDateField.append(endDateInput);

  const locationField = fieldWrap("Location");
  const locationInput = textInput("text", values.location, { maxLength: 200 });
  locationField.append(locationInput);

  const notesField = fieldWrap("Notes");
  const notesInput = document.createElement("textarea");
  notesInput.className = "event-input";
  notesInput.rows = 2;
  notesInput.value = values.notes;
  notesField.append(notesInput);

  // Only the kinds that need no input beyond an interval. "Specific
  // weekdays" and "the nth weekday of the month" each need their own control
  // cluster, and shipping the kind WITHOUT the control is how you get a rule
  // with an empty weekdays array -- the exact shape that made a repeating
  // task stop repeating forever in Phase 1.1. Tasks still offer all six;
  // events offer four and are correct about it.
  const EVENT_REPEAT_KINDS = REPEAT_KINDS.filter(
    (k) => k.value !== "weekdays" && k.value !== "monthlyNth",
  );

  const repeatField = fieldWrap("Repeats");
  const repeatRow = document.createElement("div");
  repeatRow.className = "event-repeat-row";
  const repeatSelect = document.createElement("select");
  repeatSelect.className = "event-select";
  const noRepeat = document.createElement("option");
  noRepeat.value = "";
  noRepeat.textContent = "Never";
  repeatSelect.append(noRepeat);
  for (const kind of EVENT_REPEAT_KINDS) {
    const option = document.createElement("option");
    option.value = kind.value;
    option.textContent = kind.label;
    repeatSelect.append(option);
  }
  repeatSelect.value = EVENT_REPEAT_KINDS.some((k) => k.value === values.kind) ? values.kind : "";

  const everyInput = document.createElement("input");
  everyInput.type = "number";
  everyInput.className = "event-input event-every";
  everyInput.min = "1";
  everyInput.value = String(values.n || 1);
  everyInput.setAttribute("aria-label", "Repeat interval");

  repeatRow.append(repeatSelect, everyInput);
  repeatField.append(repeatRow);

  const status = document.createElement("p");
  status.className = "event-error";
  status.hidden = true;

  const actions = document.createElement("div");
  actions.className = "event-actions";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "event-submit";
  submit.textContent = submitLabel;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "event-cancel";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => onCancel && onCancel());
  actions.append(submit, cancel);

  function syncEnabled() {
    timesField.hidden = allDayBox.checked;
    endDateField.hidden = !multiDayBox.checked;
    // A repeating multi-day event is refused by the model, so take the
    // control away here rather than letting him fill the whole form and be
    // rejected on save.
    repeatSelect.disabled = multiDayBox.checked;
    if (multiDayBox.checked) repeatSelect.value = "";
    // The interval only means anything once a kind is chosen. `hidden`
    // rather than `disabled`: a visible number box next to "Never" reads as
    // a control that is broken.
    everyInput.hidden = repeatSelect.value === "";
  }
  allDayBox.addEventListener("change", syncEnabled);
  multiDayBox.addEventListener("change", syncEnabled);
  repeatSelect.addEventListener("change", syncEnabled);
  syncEnabled();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    status.hidden = true;

    let body;
    try {
      body = eventFromFormValues({
        title: titleInput.value,
        notes: notesInput.value,
        date: dateInput.value,
        endDate: endDateInput.value,
        start: startInput.value,
        end: endInput.value,
        location: locationInput.value,
        allDay: allDayBox.checked,
        multiDay: multiDayBox.checked,
        repeatKind: repeatSelect.value,
        // repeatFromFormValues reads `n` and `anchor` off the same object.
        // An event is not "completed", so a completion anchor has no meaning
        // here -- it is always anchored to the date.
        n: Number(everyInput.value) || 1,
        anchor: "date",
        createdAt: initial.createdAt,
      });
    } catch (err) {
      if (!(err instanceof EventValidationError)) throw err;
      // Nothing has been created or written at this point, and nothing he
      // typed is cleared -- the Phase 1.1 rule for a rejected save.
      status.textContent = err.message;
      status.hidden = false;
      return;
    }

    submit.disabled = true;
    try {
      await onDone(body);
    } finally {
      submit.disabled = false;
    }
  });

  form.append(
    titleField, dateField, allDayRow, timesField,
    multiDayRow, endDateField, locationField, notesField,
    repeatField, status, actions,
  );

  return { form, titleInput };
}
```

- [ ] **Step 4: Run and confirm it passes**

Run: `npx vitest run --project client tests/client/event-form.test.js`
Expected: PASS, 15 tests.

- [ ] **Step 5: Add the styles**

Append to `public/app.css`, reusing the settings form's visual language so the two do not diverge:

```css
.event-form { display: flex; flex-direction: column; gap: 0.6rem; }
.event-field { display: flex; flex-direction: column; gap: 0.25rem; }
.event-field[hidden] { display: none; }
.event-label {
  font-family: var(--mono);
  font-size: 0.62rem;
  text-transform: uppercase;
  letter-spacing: 0.14em;
  color: var(--dim);
}
.event-input, .event-select {
  background: var(--bg);
  border: 1px solid var(--line);
  color: var(--ink);
  font-family: var(--mono);
  font-size: 0.85rem;
  padding: 0.45rem 0.5rem;
  border-radius: 0.2rem;
  width: 100%;
}
.event-input:focus-visible, .event-select:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 1px;
}
.event-times { display: grid; grid-template-columns: 1fr 1fr; gap: 0.4rem; }
.event-repeat-row { display: grid; grid-template-columns: 1fr 5rem; gap: 0.4rem; }
.event-repeat-row:has(.event-every[hidden]) { grid-template-columns: 1fr; }
/* Explicit, because of the trap Tasks 14 and 15 both hit in Phase 1: an
   author rule that sets `display` beats the UA stylesheet's
   `[hidden] { display: none }` at equal specificity, and the element stays
   visible with no error anywhere. Anything here that can be hidden says so. */
.event-input[hidden], .event-select[hidden] { display: none; }
.event-toggle-row {
  display: flex; align-items: center; gap: 0.5rem;
  font-size: 0.8rem; color: var(--ink); cursor: pointer;
}
.event-error {
  font-family: var(--mono); font-size: 0.72rem; color: var(--bad);
}
.event-error[hidden] { display: none; }
.event-actions { display: flex; gap: 0.5rem; margin-top: 0.2rem; }
.event-submit, .event-cancel {
  font-family: var(--mono); font-size: 0.72rem;
  text-transform: uppercase; letter-spacing: 0.12em;
  padding: 0.45rem 0.9rem; border-radius: 0.2rem; cursor: pointer;
}
.event-submit { background: var(--accent); color: var(--bg); border: none; font-weight: 600; }
.event-cancel { background: transparent; color: var(--dim); border: 1px solid var(--line); }
.event-submit:disabled { opacity: 0.5; cursor: default; }
```

- [ ] **Step 6: Commit**

```bash
git add client/ui/event-form.js public/app.css tests/client/event-form.test.js
git commit -m "feat: the event form, reusing task-form's repeat controls rather than copying them"
```

---

### Task 12: The Calendar dock app

An overlay at `#/calendar`, mounted the same way Settings is and for the same documented reason: re-rendering the shell would tear down the exact DOM node `wireSync()`'s closures hold, and the sync-status line would silently stop updating.

**Files:**
- Create: `client/ui/calendar.js`
- Modify: `client/main.js`, `public/app.css`
- Test: driven live in Task 15; the pure logic it depends on is already tested in Tasks 2, 3 and 11.

**Interfaces:**
- Consumes: `monthGrid` (Task 2), `buildAgendaIndex` (Task 3), `createEventsModel` (Task 4), `createFeedClient` (Task 10), `buildEventForm` (Task 11), `todayCivil`/`addDays` from `shared/civil.js`.
- Produces: `mountCalendar(el, { store, today, timezone }) -> unmount()`

- [ ] **Step 1: Implement**

`client/ui/calendar.js`:

```js
// The Calendar dock app. An OVERLAY, like Settings and for the same reason
// (client/main.js's comment on settingsMount): re-rendering the shell tears
// down the exact node wireSync()'s closures point at, and the sync-status
// line silently stops updating from then on.
//
// Every string that reaches the DOM here goes through textContent. Feed
// titles are written by whoever creates events in the subscribed calendar,
// which makes them untrusted input by definition.

import { monthGrid } from "../core/calendar-grid.js";
import { buildAgendaIndex } from "../core/expand.js";
import { createEventsModel } from "../core/events-model.js";
import { createFeedClient } from "../core/feed.js";
import { buildEventForm } from "./event-form.js";
import { addDays } from "../core/civil.js";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const MAX_MARKERS = 3;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function timeLabel(row) {
  if (row.allDay) return "all-day";
  return row.end ? `${row.start}–${row.end}` : row.start;
}

// "Last fetched 3 days ago, and the last attempt failed" is the only thing
// that distinguishes a quiet calendar from a broken one.
function stalenessLine(feed, offline) {
  if (!feed) return null;
  if (offline) return "Offline · showing the last calendar that reached this device";
  if (feed.lastError) {
    const when = feed.lastSuccessAt
      ? new Date(feed.lastSuccessAt).toLocaleDateString()
      : "never";
    return `Subscribed calendar hasn't updated: ${feed.lastError} · last worked ${when}`;
  }
  if (feed.lastSuccessAt && Date.now() - feed.lastSuccessAt > 24 * 60 * 60 * 1000) {
    return `Subscribed calendar last updated ${new Date(feed.lastSuccessAt).toLocaleString()}`;
  }
  return null;
}

export function mountCalendar(root, { store, today, timezone }) {
  const eventsModel = createEventsModel(store);
  const feedClient = createFeedClient({ store });

  let year = Number(today.slice(0, 4));
  let month = Number(today.slice(5, 7));
  let selected = today;
  let editing = null;
  let adding = false;

  let events = [];
  let tasks = [];
  let feed = null;
  let offline = false;

  const overlay = el("div", "calendar-overlay");
  const panel = el("section", "calendar-panel");
  overlay.append(panel);
  root.append(overlay);

  function close() {
    location.hash = "";
  }

  function onKey(e) {
    if (e.key === "Escape") close();
  }
  document.addEventListener("keydown", onKey);

  async function loadLocal() {
    events = await eventsModel.list();
    tasks = (await store.list("task")).map((row) => ({ id: row.id, ...row.body }));
  }

  function render() {
    panel.textContent = "";

    const weeks = monthGrid(year, month);
    const from = weeks[0][0];
    const to = weeks[5][6];
    const index = buildAgendaIndex({
      from, to, events, tasks,
      feedEvents: feed ? feed.events : [],
    });

    // --- header -----------------------------------------------------
    const header = el("header", "calendar-header");
    const title = el("h2", "calendar-title", `${MONTHS[month - 1]} ${year}`);

    const nav = el("div", "calendar-nav");
    const prev = el("button", "calendar-step", "‹");
    prev.type = "button";
    prev.setAttribute("aria-label", "Previous month");
    prev.addEventListener("click", () => { step(-1); });

    const todayBtn = el("button", "calendar-today", "Today");
    todayBtn.type = "button";
    todayBtn.addEventListener("click", () => {
      year = Number(today.slice(0, 4));
      month = Number(today.slice(5, 7));
      selected = today;
      render();
    });

    const next = el("button", "calendar-step", "›");
    next.type = "button";
    next.setAttribute("aria-label", "Next month");
    next.addEventListener("click", () => { step(1); });

    const done = el("button", "calendar-close", "Close");
    done.type = "button";
    done.addEventListener("click", close);

    nav.append(prev, todayBtn, next, done);
    header.append(title, nav);
    panel.append(header);

    const notice = stalenessLine(feed, offline);
    if (notice) panel.append(el("p", "calendar-notice", notice));

    // --- grid -------------------------------------------------------
    const grid = el("div", "calendar-grid");
    for (const day of WEEKDAYS) grid.append(el("div", "calendar-weekday", day));

    for (const week of weeks) {
      for (const date of week) {
        const cell = el("button", "calendar-day");
        cell.type = "button";
        cell.dataset.date = date;
        if (date.slice(0, 7) !== `${year}-${String(month).padStart(2, "0")}`) {
          cell.classList.add("calendar-day-outside");
        }
        if (date === today) cell.classList.add("calendar-day-today");
        if (date === selected) cell.classList.add("calendar-day-selected");

        cell.append(el("span", "calendar-daynum", String(Number(date.slice(8, 10)))));

        const rows = index.get(date) || [];
        if (rows.length) {
          const bars = el("span", "calendar-bars");
          for (const row of rows.slice(0, MAX_MARKERS)) {
            bars.append(el("span", `calendar-bar calendar-bar-${row.kind}`));
          }
          cell.append(bars);
          if (rows.length > MAX_MARKERS) {
            cell.append(el("span", "calendar-more", `+${rows.length - MAX_MARKERS}`));
          }
        }

        cell.setAttribute(
          "aria-label",
          `${date}, ${rows.length} ${rows.length === 1 ? "entry" : "entries"}`,
        );
        cell.addEventListener("click", () => {
          selected = date;
          adding = false;
          editing = null;
          render();
        });

        grid.append(cell);
      }
    }
    panel.append(grid);

    // --- agenda -----------------------------------------------------
    const agenda = el("div", "calendar-agenda");
    const agendaHead = el("div", "calendar-agenda-head");
    agendaHead.append(el("h3", "calendar-agenda-title", selected));

    const add = el("button", "calendar-add", "+");
    add.type = "button";
    add.setAttribute("aria-label", `Add an event on ${selected}`);
    add.addEventListener("click", () => { adding = true; editing = null; render(); });
    agendaHead.append(add);
    agenda.append(agendaHead);

    if (adding || editing) {
      const initial = editing
        ? events.find((e) => e.id === editing)
        : { date: selected };
      const { form, titleInput } = buildEventForm({
        initial: initial || { date: selected },
        submitLabel: editing ? "Save" : "Add",
        onCancel: () => { adding = false; editing = null; render(); },
        onDone: async (body) => {
          if (editing) await eventsModel.update(editing, body);
          else await eventsModel.add(body);
          adding = false;
          editing = null;
          await loadLocal();
          render();
        },
      });
      agenda.append(form);
      titleInput.focus();
    }

    const rows = index.get(selected) || [];
    if (!rows.length && !adding && !editing) {
      agenda.append(el("p", "calendar-empty", "Nothing on this day."));
    }

    const list = el("ul", "calendar-rows");
    for (const row of rows) {
      const item = el("li", `calendar-row calendar-row-${row.kind}`);
      item.append(el("span", "calendar-row-time", timeLabel(row)));

      const body = el("div", "calendar-row-body");
      body.append(el("span", "calendar-row-title", row.title));
      if (row.location) body.append(el("span", "calendar-row-place", row.location));
      item.append(body);

      if (row.kind === "feed") item.append(el("span", "calendar-tag", "SUB"));
      else if (row.kind === "task") item.append(el("span", "calendar-tag", "TASK"));
      else {
        const edit = el("button", "calendar-edit", "Edit");
        edit.type = "button";
        edit.addEventListener("click", () => { editing = row.id; adding = false; render(); });

        const del = el("button", "calendar-delete", "Delete");
        del.type = "button";
        // Two-step, matching the project delete in tasks.js: one tap arms,
        // the next confirms. An undoable action next to an edit button is
        // not a place for a single tap.
        let armed = false;
        del.addEventListener("click", async () => {
          if (!armed) {
            armed = true;
            del.textContent = "Sure?";
            del.classList.add("calendar-delete-armed");
            return;
          }
          await eventsModel.remove(row.id);
          await loadLocal();
          render();
        });

        const actions = el("div", "calendar-row-actions");
        actions.append(edit, del);
        item.append(actions);
      }

      list.append(item);
    }
    agenda.append(list);
    panel.append(agenda);
  }

  function step(delta) {
    month += delta;
    if (month < 1) { month = 12; year -= 1; }
    if (month > 12) { month = 1; year += 1; }
    render();
  }

  // Paint from local data and the cache immediately -- this is a local-first
  // app and the month must not be blank while a fetch is in flight. Then
  // refresh from the server and repaint. Two triggers, not one: the lesson
  // from [[A local-first card that mounts once is empty on a new device]].
  (async () => {
    await loadLocal();
    const cached = await feedClient.cached();
    feed = cached.feed;
    render();

    const fresh = await feedClient.load();
    feed = fresh.feed;
    offline = fresh.offline;
    render();
  })();

  return function unmount() {
    document.removeEventListener("keydown", onKey);
    root.textContent = "";
  };
}
```

- [ ] **Step 2: Route it in `client/main.js`**

Enable the tile:

```js
  { id: "calendar", label: "Calendar", icon: "CA", enabled: true },
```

Add a mount alongside the existing Settings one, following the same
`settingsUnmount` shape — the overlay owns a document-level Escape listener
that clearing `textContent` cannot reach, which is exactly the leak
`closeSettings()` was fixed for:

```js
let calendarMount = null;
let calendarUnmount = null;

function ensureCalendarMount() {
  if (!calendarMount) {
    calendarMount = document.createElement("div");
    document.body.append(calendarMount);
  }
  return calendarMount;
}

function openCalendar() {
  const mountEl = ensureCalendarMount();
  getStore()
    .then((store) => {
      calendarUnmount = mountCalendar(mountEl, {
        store,
        today: currentToday(),
        timezone: TIMEZONE,
      });
    })
    .catch((err) => {
      console.error("calendar failed to mount:", err);
      calendarUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load the calendar. Reload to try again.";
      mountEl.append(message);
    });
}

function closeCalendar() {
  if (calendarUnmount) { calendarUnmount(); calendarUnmount = null; }
  if (calendarMount) calendarMount.textContent = "";
}
```

Extend the hash router so both overlays funnel through one decision rather
than two independently-maintained ones:

```js
function syncOverlaysWithHash() {
  if (location.hash === "#/settings") { closeCalendar(); openSettings(); return; }
  if (location.hash === "#/calendar") { closeSettings(); openCalendar(); return; }
  closeSettings();
  closeCalendar();
}
```

and in `onNavigate`:

```js
function onNavigate(id) {
  if (id === "settings") location.hash = "#/settings";
  if (id === "calendar") location.hash = "#/calendar";
}
```

Rename the existing `syncSettingsWithHash` call sites to `syncOverlaysWithHash`. Import `mountCalendar` from `./ui/calendar.js` and `currentToday` from `./ui/task-form.js` if it is not already imported.

- [ ] **Step 3: Add the styles**

Append to `public/app.css`:

```css
.calendar-overlay {
  position: fixed; inset: 0; z-index: 30;
  background: rgba(16, 19, 18, 0.94);
  overflow-y: auto;
  padding: 1rem;
}
.calendar-panel {
  max-width: 44rem; margin: 0 auto;
  background: var(--panel); border: 1px solid var(--line);
  border-radius: 0.4rem; padding: 1rem;
}
.calendar-header {
  display: flex; align-items: baseline; justify-content: space-between;
  gap: 1rem; flex-wrap: wrap; margin-bottom: 0.75rem;
}
.calendar-title {
  font-family: var(--sans); font-weight: 700; font-size: 1.4rem;
  letter-spacing: -0.01em;
}
.calendar-nav { display: flex; align-items: center; gap: 0.3rem; }
.calendar-step, .calendar-today, .calendar-close {
  font-family: var(--mono); font-size: 0.7rem;
  text-transform: uppercase; letter-spacing: 0.12em;
  background: transparent; color: var(--dim);
  border: 1px solid var(--line); border-radius: 0.2rem;
  padding: 0.3rem 0.6rem; cursor: pointer;
}
.calendar-step { font-size: 1rem; line-height: 1; padding: 0.2rem 0.55rem; }
.calendar-step:hover, .calendar-today:hover, .calendar-close:hover { color: var(--ink); }
.calendar-notice {
  font-family: var(--mono); font-size: 0.68rem; color: var(--warn);
  margin-bottom: 0.6rem;
}

.calendar-grid {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 2px; background: var(--line); border: 1px solid var(--line);
  border-radius: 0.25rem; overflow: hidden;
}
.calendar-weekday {
  font-family: var(--mono); font-size: 0.6rem;
  text-transform: uppercase; letter-spacing: 0.14em; color: var(--dim);
  background: var(--panel); text-align: center; padding: 0.35rem 0;
}
.calendar-day {
  background: var(--bg); border: none; cursor: pointer;
  min-height: 3.4rem; padding: 0.3rem 0.35rem;
  display: flex; flex-direction: column; align-items: flex-start; gap: 0.2rem;
  color: var(--ink); text-align: left;
}
.calendar-daynum {
  font-family: var(--mono); font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
}
.calendar-day-outside .calendar-daynum { color: var(--dim); }
.calendar-day-today { outline: 1px solid var(--accent); outline-offset: -1px; }
.calendar-day-selected { background: var(--panel); }
.calendar-day-selected .calendar-daynum { color: var(--accent); }
.calendar-bars { display: flex; flex-direction: column; gap: 2px; width: 100%; }
.calendar-bar { height: 3px; border-radius: 1px; width: 100%; display: block; }
.calendar-bar-event { background: var(--accent); }
.calendar-bar-feed { background: var(--dim); }
.calendar-bar-task { background: var(--warn); }
.calendar-more {
  font-family: var(--mono); font-size: 0.55rem; color: var(--dim);
}

.calendar-agenda { margin-top: 1rem; }
.calendar-agenda-head {
  display: flex; align-items: center; justify-content: space-between;
  border-bottom: 1px solid var(--line); padding-bottom: 0.4rem;
}
.calendar-agenda-title {
  font-family: var(--mono); font-size: 0.7rem;
  text-transform: uppercase; letter-spacing: 0.14em; color: var(--dim);
}
.calendar-add {
  background: transparent; border: 1px solid var(--line); color: var(--dim);
  font-family: var(--mono); font-size: 0.9rem; line-height: 1;
  width: 1.9rem; height: 1.9rem; border-radius: 0.2rem; cursor: pointer;
}
.calendar-add:hover { color: var(--accent); border-color: var(--accent); }
.calendar-rows { list-style: none; padding: 0; margin: 0.5rem 0 0; }
.calendar-row {
  display: flex; align-items: baseline; gap: 0.6rem;
  padding: 0.45rem 0; border-bottom: 1px solid var(--line);
}
.calendar-row-time {
  font-family: var(--mono); font-size: 0.72rem;
  font-variant-numeric: tabular-nums; color: var(--dim);
  flex: none; min-width: 6.5rem;
}
.calendar-row-body { display: flex; flex-direction: column; gap: 0.1rem; flex: 1; min-width: 0; }
.calendar-row-title { font-size: 0.88rem; }
.calendar-row-place { font-family: var(--mono); font-size: 0.68rem; color: var(--dim); }
.calendar-row-feed .calendar-row-title { color: var(--dim); }
.calendar-tag {
  font-family: var(--mono); font-size: 0.55rem;
  text-transform: uppercase; letter-spacing: 0.12em;
  color: var(--dim); border: 1px solid var(--line);
  padding: 0.1rem 0.3rem; border-radius: 0.15rem; flex: none;
}
.calendar-row-actions { display: flex; gap: 0.3rem; flex: none; }
.calendar-edit, .calendar-delete {
  font-family: var(--mono); font-size: 0.6rem;
  text-transform: uppercase; letter-spacing: 0.1em;
  background: transparent; border: 1px solid var(--line);
  color: var(--dim); padding: 0.2rem 0.4rem;
  border-radius: 0.15rem; cursor: pointer;
}
.calendar-delete-armed { color: var(--bad); border-color: var(--bad); }
.calendar-empty { font-family: var(--mono); font-size: 0.72rem; color: var(--dim); padding: 0.6rem 0; }
```

- [ ] **Step 4: Verify by driving it**

```bash
npx wrangler dev --port 8787
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/calendar" docs/screenshots/calendar-desktop.png
```

Check the capture actually shows: the month title, six grid rows, today outlined, and the agenda heading. A screenshot that shows a blank overlay means the mount threw — check the console before moving on.

- [ ] **Step 5: Run the suite and build, then commit**

```bash
npx vitest run && npm run build
git add client/ui/calendar.js client/main.js public/app.css docs/screenshots/calendar-desktop.png
git commit -m "feat: the Calendar dock app -- month grid, agenda, add/edit/delete"
```

---

### Task 13: The dashboard card

**Files:**
- Create: `client/ui/calendar-card.js`
- Modify: `client/main.js`, `public/app.css`
- Test: `tests/client/calendar-card.test.js` (the pure selection function only)

**Interfaces:**
- Consumes: `buildAgendaIndex` (Task 3), `createEventsModel`, `createFeedClient`.
- Produces:
  - `upcomingRows(index, { today, days, limit }) -> { rows, overflow }` (pure)
  - `mountCalendarCard(el, { store, today }) -> void`

- [ ] **Step 1: Write the failing test**

`tests/client/calendar-card.test.js`:

```js
import { describe, it, expect } from "vitest";
import { buildAgendaIndex } from "../../client/core/expand.js";
import { upcomingRows } from "../../client/ui/calendar-card.js";

const TODAY = "2026-08-20";
const ev = (id, date, over = {}) => ({
  id, title: id, date, endDate: null, start: null, end: null,
  location: "", repeat: null, ...over,
});

const indexFor = (events) =>
  buildAgendaIndex({ from: TODAY, to: "2026-09-30", events });

describe("upcomingRows", () => {
  it("puts today first, then the days after it", () => {
    const idx = indexFor([ev("later", "2026-08-22"), ev("now", TODAY)]);
    const { rows } = upcomingRows(idx, { today: TODAY, days: 7, limit: 12 });
    expect(rows.map((r) => r.row.title)).toEqual(["now", "later"]);
  });

  it("stops at the day horizon", () => {
    const idx = indexFor([ev("inside", "2026-08-26"), ev("outside", "2026-09-20")]);
    const { rows } = upcomingRows(idx, { today: TODAY, days: 7, limit: 12 });
    expect(rows.map((r) => r.row.title)).toEqual(["inside"]);
  });

  it("caps the list and reports how many it left out", () => {
    const many = Array.from({ length: 20 }, (_, i) => ev(`e${i}`, TODAY));
    const { rows, overflow } = upcomingRows(indexFor(many), { today: TODAY, days: 7, limit: 5 });
    expect(rows).toHaveLength(5);
    expect(overflow).toBe(15);
  });

  it("marks the first row of each new day so the view can print a heading", () => {
    const idx = indexFor([ev("a", TODAY), ev("b", TODAY), ev("c", "2026-08-21")]);
    const { rows } = upcomingRows(idx, { today: TODAY, days: 7, limit: 12 });
    expect(rows.map((r) => r.firstOfDay)).toEqual([true, false, true]);
  });

  it("returns nothing, and no overflow, for an empty calendar", () => {
    expect(upcomingRows(new Map(), { today: TODAY, days: 7, limit: 12 }))
      .toEqual({ rows: [], overflow: 0 });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run --project client tests/client/calendar-card.test.js`
Expected: FAIL — cannot resolve `client/ui/calendar-card.js`.

- [ ] **Step 3: Implement**

`client/ui/calendar-card.js`:

```js
// The Calendar dashboard card: agenda only. A month grid in a column this
// narrow would be seven columns of about 30px, which is neither readable
// nor tappable -- the grid lives in the dock app, where there is room.
//
// Same model/view split as habits.js and tasks.js: upcomingRows is pure and
// tested; mountCalendarCard holds no selection logic of its own.

import { addDays } from "../core/civil.js";
import { buildAgendaIndex } from "../core/expand.js";
import { createEventsModel } from "../core/events-model.js";
import { createFeedClient } from "../core/feed.js";

const DAYS_AHEAD = 7;
const ROW_LIMIT = 12;

export function upcomingRows(index, { today, days = DAYS_AHEAD, limit = ROW_LIMIT }) {
  const rows = [];
  let total = 0;

  for (let offset = 0; offset <= days; offset += 1) {
    const date = offset === 0 ? today : addDays(today, offset);
    const dayRows = index.get(date) || [];
    total += dayRows.length;
    for (let i = 0; i < dayRows.length; i += 1) {
      if (rows.length < limit) {
        rows.push({ date, row: dayRows[i], firstOfDay: i === 0 });
      }
    }
  }

  return { rows, overflow: Math.max(0, total - rows.length) };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function dayHeading(date, today) {
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  return date;
}

export function mountCalendarCard(root, { store, today }) {
  const eventsModel = createEventsModel(store);
  const feedClient = createFeedClient({ store });

  function paint({ events, tasks, feed, offline }) {
    root.textContent = "";

    const index = buildAgendaIndex({
      from: today,
      to: addDays(today, DAYS_AHEAD),
      events,
      tasks,
      feedEvents: feed ? feed.events : [],
    });

    if (feed && (offline || feed.lastError)) {
      root.append(el(
        "p", "calendar-card-notice",
        offline ? "Offline · last known calendar" : "Subscribed calendar isn't updating",
      ));
    }

    const { rows, overflow } = upcomingRows(index, { today });

    if (!rows.length) {
      root.append(el("p", "calendar-card-empty", "Nothing scheduled."));
      return;
    }

    const list = el("ul", "calendar-card-rows");
    for (const entry of rows) {
      if (entry.firstOfDay) {
        list.append(el("li", "calendar-card-day", dayHeading(entry.date, today)));
      }
      const item = el("li", `calendar-card-row calendar-card-row-${entry.row.kind}`);
      item.append(el(
        "span", "calendar-card-time",
        entry.row.allDay ? "—" : entry.row.start,
      ));
      item.append(el("span", "calendar-card-title", entry.row.title));
      list.append(item);
    }
    root.append(list);

    if (overflow > 0) {
      root.append(el("p", "calendar-card-more", `+${overflow} more`));
    }
  }

  // Two triggers, not one. A card that mounts once from local storage shows
  // an empty week on a new device, which is exactly the bug the vault note
  // [[A local-first card that mounts once is empty on a new device]] is about.
  (async () => {
    const events = await eventsModel.list();
    const tasks = (await store.list("task")).map((row) => ({ id: row.id, ...row.body }));
    const cached = await feedClient.cached();
    paint({ events, tasks, feed: cached.feed, offline: false });

    const fresh = await feedClient.load();
    paint({ events, tasks, feed: fresh.feed, offline: fresh.offline });
  })().catch((err) => {
    console.error("calendar card failed:", err);
    root.textContent = "";
    root.append(el("p", "calendar-card-empty", "Couldn't load the calendar."));
  });
}
```

- [ ] **Step 4: Wire it into the dashboard**

In `client/main.js`, add the third card:

```js
function calendarCard() {
  return {
    id: "calendar",
    title: "Calendar",
    mount(el) {
      getStore()
        .then((store) => mountCalendarCard(el, { store, today: currentToday() }))
        .catch((err) => {
          console.error("calendar card failed to mount:", err);
          el.textContent = "Couldn't load the calendar.";
        });
    },
  };
}

const CARDS = [
  habitsCard(),
  tasksCard(),
  calendarCard(),
];
```

`renderShell` sets `--cards` from `cards.length`, and `.grid` is already `repeat(var(--cards, 2), minmax(0, 1fr))`, so the third column needs no layout change.

- [ ] **Step 5: Add the styles**

```css
.calendar-card-rows { list-style: none; padding: 0; margin: 0; }
.calendar-card-day {
  font-family: var(--mono); font-size: 0.6rem;
  text-transform: uppercase; letter-spacing: 0.14em; color: var(--dim);
  margin: 0.7rem 0 0.25rem; padding-bottom: 0.2rem;
  border-bottom: 1px solid var(--line);
}
.calendar-card-day:first-child { margin-top: 0; }
.calendar-card-row {
  display: flex; align-items: baseline; gap: 0.5rem; padding: 0.28rem 0;
}
.calendar-card-time {
  font-family: var(--mono); font-size: 0.7rem;
  font-variant-numeric: tabular-nums; color: var(--dim);
  flex: none; min-width: 2.9rem;
}
.calendar-card-title { font-size: 0.85rem; min-width: 0; overflow-wrap: anywhere; }
.calendar-card-row-feed .calendar-card-title { color: var(--dim); }
.calendar-card-row-task .calendar-card-time { color: var(--warn); }
.calendar-card-empty, .calendar-card-more, .calendar-card-notice {
  font-family: var(--mono); font-size: 0.68rem; color: var(--dim); padding: 0.3rem 0;
}
.calendar-card-notice { color: var(--warn); }
```

- [ ] **Step 6: Run, verify, commit**

```bash
npx vitest run && npm run build
```

Expected: 5 more tests. Capture the dashboard and confirm three columns:

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/dashboard-three-cards.png --reload
```

```bash
git add client/ui/calendar-card.js client/main.js public/app.css tests/client/calendar-card.test.js docs/screenshots/dashboard-three-cards.png
git commit -m "feat: the Calendar dashboard card, third column on the dashboard"
```

---

### Task 14: The Settings section for the subscribed feed

Where he pastes the URL, and — as importantly — the only place that can tell him *why* a calendar is not updating.

**Files:**
- Modify: `client/ui/settings.js`, `public/app.css`
- Test: driven live in Task 15.

**Interfaces:**
- Consumes: `createFeedClient` (Task 10), the four routes (Task 8).
- Produces: `buildCalendarSection(fetchImpl, store)` — a `settings-section` element, appended in `mountSettings` between the existing Notifications and Habits sections.

- [ ] **Step 1: Implement**

Add to `client/ui/settings.js`, following the shape of `buildDebriefSection` exactly (same `settings-section` wrapper, same `settings-form`, same status paragraph that switches class between `settings-success` and `settings-error`):

```js
// The subscribed calendar. Everything below the form exists because
// "the feed has no events this week" and "the feed has been 404ing since
// Tuesday" look identical otherwise -- the same reason debrief_state
// carries last_tick_at separately from last_result.
const CALENDAR_HINT =
  "Paste the secret address of a calendar you already have. In Apple Calendar "
  + "that is Share Calendar -> Public Calendar; in Google it is Settings for my "
  + "calendars -> Secret address in iCal format. Events from it show up here but "
  + "cannot be edited here.";

function feedStatusLine(feed) {
  if (!feed) return "No calendar subscribed.";
  const parts = [];
  parts.push(`${feed.eventCount} event${feed.eventCount === 1 ? "" : "s"}`);
  if (feed.skipped > 0) parts.push(`${feed.skipped} skipped`);
  if (feed.lastSuccessAt) {
    parts.push(`last updated ${new Date(feed.lastSuccessAt).toLocaleString()}`);
  } else {
    parts.push("never successfully fetched");
  }
  return parts.join(" · ");
}

function buildCalendarSection(fetchImpl, store) {
  const wrap = document.createElement("div");
  wrap.className = "settings-section";

  const h = document.createElement("h3");
  h.className = "settings-section-heading";
  h.textContent = "Subscribed calendar";
  wrap.append(h);

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = CALENDAR_HINT;
  wrap.append(hint);

  const form = document.createElement("form");
  form.className = "settings-form";

  const urlField = buildField("Calendar address");
  const urlInput = document.createElement("input");
  urlInput.type = "text";
  urlInput.className = "settings-input";
  urlInput.placeholder = "https://…  or  webcal://…";
  urlInput.autocomplete = "off";
  urlInput.spellcheck = false;
  urlField.append(urlInput);

  const labelField = buildField("Name it");
  const labelInput = document.createElement("input");
  labelInput.type = "text";
  labelInput.className = "settings-input";
  labelInput.maxLength = 60;
  labelInput.placeholder = "Phone";
  labelField.append(labelInput);

  const actions = document.createElement("div");
  actions.className = "settings-actions";

  const save = document.createElement("button");
  save.type = "submit";
  save.className = "settings-submit";
  save.textContent = "Save and fetch";

  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "settings-action";
  refresh.textContent = "Refresh now";

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "settings-action";
  remove.textContent = "Remove";

  actions.append(save, refresh, remove);

  const status = document.createElement("p");
  status.className = "settings-hint";

  const problems = document.createElement("ul");
  problems.className = "settings-problems";

  form.append(urlField, labelField, actions, status, problems);
  wrap.append(form);

  function paint(feed) {
    urlInput.value = feed ? feed.url : "";
    labelInput.value = feed ? feed.label : "";
    refresh.hidden = !feed;
    remove.hidden = !feed;

    status.textContent = feedStatusLine(feed);
    status.className = feed && feed.lastError ? "settings-error" : "settings-hint";
    if (feed && feed.lastError) {
      status.textContent = `${feed.lastError} · ${feedStatusLine(feed)}`;
    }

    problems.textContent = "";
    if (feed && feed.unsupported && feed.unsupported.length) {
      const head = document.createElement("li");
      head.className = "settings-problem-head";
      head.textContent =
        `${feed.unsupported.length} event${feed.unsupported.length === 1 ? "" : "s"} `
        + "use a repeat rule I don't fully understand. Worth double-checking these:";
      problems.append(head);
      for (const item of feed.unsupported.slice(0, 8)) {
        const li = document.createElement("li");
        li.className = "settings-problem";
        // textContent, always: this title comes from whoever writes events
        // in the subscribed calendar.
        li.textContent = item.title;
        problems.append(li);
      }
    }
  }

  async function callFeed(path, init) {
    const res = await fetchImpl(path, init);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
    return body;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true;
    status.className = "settings-hint";
    status.textContent = "Fetching…";
    try {
      const body = await callFeed("/api/calendar-feed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: urlInput.value, label: labelInput.value }),
      });
      paint(body.feed);
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    status.className = "settings-hint";
    status.textContent = "Fetching…";
    try {
      const body = await callFeed("/api/calendar-feed/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      paint(body.feed);
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message;
    } finally {
      refresh.disabled = false;
    }
  });

  // Two-step, like every other destructive control in this app.
  let armed = false;
  remove.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      remove.textContent = "Sure?";
      remove.classList.add("settings-action-armed");
      return;
    }
    await callFeed("/api/calendar-feed", { method: "DELETE" });
    armed = false;
    remove.textContent = "Remove";
    remove.classList.remove("settings-action-armed");
    paint(null);
  });

  callFeed("/api/calendar-feed")
    .then((body) => paint(body.feed))
    .catch(() => {
      // Offline: the section still renders, it just cannot say anything
      // useful yet. Silently blank would read as "no calendar subscribed",
      // which is a different and wrong statement.
      status.className = "settings-hint";
      status.textContent = "Can't reach the server to check the calendar.";
    });

  paint(null);
  return wrap;
}
```

Use whatever the file's existing field-wrapper helper is called (the one at `client/ui/settings.js:116`) in place of `buildField` above — match the existing name rather than adding a second helper.

Append the section in `mountSettings` after the Notifications section:

```js
  panel.append(buildCalendarSection(fetchImpl, store));
```

- [ ] **Step 2: Add the styles**

```css
.settings-actions { display: flex; gap: 0.4rem; flex-wrap: wrap; align-items: center; }
.settings-action[hidden] { display: none; }
.settings-action-armed { color: var(--bad); border-color: var(--bad); }
.settings-problems { list-style: none; padding: 0; margin: 0.5rem 0 0; }
.settings-problem-head {
  font-family: var(--mono); font-size: 0.66rem; color: var(--warn);
  margin-bottom: 0.25rem;
}
.settings-problem {
  font-family: var(--mono); font-size: 0.68rem; color: var(--dim);
  padding-left: 0.8rem;
}
```

- [ ] **Step 3: Verify and commit**

```bash
npx vitest run && npm run build
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/settings" docs/screenshots/settings-calendar.png
```

Confirm the capture shows the "Subscribed calendar" heading, the hint, both inputs, and "No calendar subscribed."

```bash
git add client/ui/settings.js public/app.css docs/screenshots/settings-calendar.png
git commit -m "feat: the subscribed-calendar settings section, including why it isn't updating"
```

---

### Task 15: Prove it on a phone, and prove the controls actually work

Phase 1.1 shipped a drop zone that rendered perfectly and could not be dropped into, and the harness assertion covering it passed the whole time because it only checked that the thing existed. Every check here **operates** the control.

**Files:**
- Create: `scripts/verify-calendar.mjs`
- Modify: `package.json` (`verify:calendar` script), `public/app.css` (mobile rules)
- Test: the script is the test.

- [ ] **Step 1: Add the mobile styles**

At 390px the panel needs to lose its padding and the agenda rows need to stack. Append to `public/app.css`:

```css
@media (max-width: 640px) {
  .calendar-overlay { padding: 0.4rem; }
  .calendar-panel { padding: 0.6rem; border-radius: 0.25rem; }
  .calendar-title { font-size: 1.15rem; }
  /* Seven columns at roughly 50px. Day number and up to three bars, no
     text -- a chip with a truncated label in a 50px cell is noise. */
  .calendar-day { min-height: 2.9rem; padding: 0.2rem 0.2rem; }
  .calendar-daynum { font-size: 0.7rem; }
  .calendar-row { flex-wrap: wrap; }
  .calendar-row-time { min-width: 5rem; }
  .calendar-row-actions { width: 100%; justify-content: flex-end; }
}
```

- [ ] **Step 2: Write the verification script**

`scripts/verify-calendar.mjs`, modelled on `scripts/verify-drag.mjs` (reuse its login/seed helpers and its `check()` reporter):

```js
// Every check here OPERATES a control. Phase 1.1's harness asserted that an
// empty project RENDERED and passed for the entire time dropping into it was
// impossible -- rendering is the precondition, never the feature.
//
// Run against a live `npx wrangler dev --port 8787`.

const CHECKS = [
  // desktop
  "the calendar tile opens the calendar",
  "the month grid has six rows and 42 day cells",
  "today's cell is marked",
  "tapping a different day moves the selection AND changes the agenda heading",
  "the next-month arrow changes the title and keeps six rows",
  "Today returns to the current month",
  "+ opens the event form, and submitting it puts a row in the agenda",
  "the new event survives a reload",
  "editing an event changes the row",
  "deleting takes two taps and then removes the row",
  "a feed event renders with a SUB tag and no edit button",
  "a task with a due date renders with a TASK tag",
  "a hostile feed title renders as text, with no script element in the DOM",
  // mobile, own browser context so IndexedDB starts empty
  "MOBILE: the calendar opens and the grid fits without horizontal scroll",
  "MOBILE: tapping a day selects it",
  "MOBILE: + opens the form and an event can be added by touch",
  "MOBILE: the dashboard shows the Calendar card",
];
```

Implement each. The three that matter most and are easiest to fake:

```js
// Selection is not "the class changed" -- it is "the agenda now shows a
// different day". Assert the heading text, which is what he actually reads.
await page.click('[data-date="2026-08-24"]');
const heading = await page.$eval(".calendar-agenda-title", (n) => n.textContent);
check("tapping a different day moves the selection AND changes the agenda heading",
  heading === "2026-08-24", heading);

// The + button is a drop-zone-shaped risk: it exists, it looks right, and
// the only way to know it works is to use it.
await page.click(".calendar-add");
await page.waitForSelector(".event-form input", { timeout: 5000 });
await page.type(".event-form input", "Typed into the calendar");
await page.click(".event-submit");
await page.waitForFunction(
  () => [...document.querySelectorAll(".calendar-row-title")]
    .some((n) => n.textContent === "Typed into the calendar"),
  { timeout: 5000 },
);
check("+ opens the event form, and submitting it puts a row in the agenda", true);

// The feed is the one place untrusted text reaches the DOM.
const scripts = await page.$$eval(
  ".calendar-agenda script", (nodes) => nodes.length,
);
const literal = await page.$$eval(
  ".calendar-row-title", (nodes) => nodes.map((n) => n.textContent),
);
check("a hostile feed title renders as text, with no script element in the DOM",
  scripts === 0 && literal.includes("<script>alert(1)</script>"));
```

Seed the feed by writing `calendar_feeds` directly into local D1 — the SSRF
guard rejects `localhost`, deliberately, so the harness cannot point the feed
at a fixture server and must not be given a hole to do so:

```bash
npx wrangler d1 execute samuelos-db --local --command \
  "INSERT INTO calendar_feeds (id,url,label,events_json,event_count,created_at,last_success_at) VALUES ('vf','https://fixture.test/a.ics','Fixture','[{\"uid\":\"f1\",\"title\":\"<script>alert(1)</script>\",\"date\":\"2026-08-20\",\"allDay\":true}]',1,1,1)"
```

Mobile pass, in its own browser context so IndexedDB starts empty — a phone
is a fresh device and must be modelled as one:

```js
const phoneContext = await browser.createBrowserContext();
const phone = await phoneContext.newPage();
await phone.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true });
```

Assert no horizontal overflow, which is the specific way a seven-column grid
fails on a narrow screen:

```js
const overflow = await phone.evaluate(
  () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
);
check("MOBILE: the calendar opens and the grid fits without horizontal scroll", !overflow);
```

- [ ] **Step 3: Add the npm script**

```json
"verify:calendar": "node scripts/verify-calendar.mjs"
```

- [ ] **Step 4: Run it**

```bash
npx wrangler dev --port 8787
npm run verify:calendar
```

Expected: 17/17. **Any failure here is a real bug — fix the app, not the check.** A harness that needs a workaround to see real data is a bug report about the app.

- [ ] **Step 5: Capture both sizes and commit**

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/calendar" docs/screenshots/calendar-mobile.png
git add scripts/verify-calendar.mjs package.json public/app.css docs/screenshots/calendar-mobile.png
git commit -m "test: a calendar harness that operates every control instead of checking it exists"
```

---

### Task 16: Habit tinting — the one bold element, and the one that is cuttable

Each past day cell carries a 2px bottom rule: `--ok` if the overall habit streak held that day, `--bad` if it broke, nothing if the day was paused or predates his first habit.

This is the deliberate answer to *"spend boldness on ONE signature element grounded in the project's real world"*. A month grid is the most conventional component in the whole app; a month grid that shows the shape of his habits is something no off-the-shelf calendar does. **It is built last precisely so it can be deleted without disturbing anything** — one CSS class and one lookup.

**Files:**
- Modify: `client/ui/calendar.js`, `public/app.css`
- Test: `tests/client/calendar-habit-tint.test.js`

**Interfaces:**
- Consumes: the existing per-day verdict from `client/core/streak.js`. **Use whatever function that module already exports for a single day's three-way verdict — do not add a second one.** If no such function is exported, export the existing internal one rather than writing a parallel implementation; the three-way "hit / miss / paused" distinction is the whole reason [[A paused day is neither a hit nor a miss]] exists as a note.
- Produces: `dayTints(dates, { habits, entries, pauses }) -> Map<date, "ok"|"bad"|null>`

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect } from "vitest";
import { dayTints } from "../../client/ui/calendar.js";

const habit = (id, createdOn) => ({ id, name: id, kind: "check", createdOn, archived: false });

describe("dayTints", () => {
  it("marks a day where every habit was done", () => {
    const tints = dayTints(["2026-08-20"], {
      habits: [habit("h1", "2026-08-01")],
      entries: [{ habitId: "h1", date: "2026-08-20", value: 1 }],
      pauses: [],
    });
    expect(tints.get("2026-08-20")).toBe("ok");
  });

  it("marks a day where one habit was missed", () => {
    const tints = dayTints(["2026-08-20"], {
      habits: [habit("h1", "2026-08-01"), habit("h2", "2026-08-01")],
      entries: [{ habitId: "h1", date: "2026-08-20", value: 1 }],
      pauses: [],
    });
    expect(tints.get("2026-08-20")).toBe("bad");
  });

  // A pause is neither a hit nor a miss -- tinting it either colour would
  // be a claim about a day he deliberately stepped out of.
  it("leaves a paused day untinted", () => {
    const tints = dayTints(["2026-08-20"], {
      habits: [habit("h1", "2026-08-01")],
      entries: [],
      pauses: [{ habitId: "ALL", from: "2026-08-18", to: null, reason: "away" }],
    });
    expect(tints.get("2026-08-20")).toBeNull();
  });

  it("leaves a day before any habit existed untinted", () => {
    const tints = dayTints(["2026-07-01"], {
      habits: [habit("h1", "2026-08-01")], entries: [], pauses: [],
    });
    expect(tints.get("2026-07-01")).toBeNull();
  });

  it("leaves future days untinted", () => {
    const tints = dayTints(["2099-01-01"], {
      habits: [habit("h1", "2026-08-01")], entries: [], pauses: [],
    });
    expect(tints.get("2099-01-01")).toBeNull();
  });
});
```

- [ ] **Step 2: Implement, and wire it into the cell render**

In the grid loop of `client/ui/calendar.js`, after the day number:

```js
const tint = tints.get(date);
if (tint) cell.classList.add(`calendar-day-${tint}`);
```

```css
.calendar-day-ok { box-shadow: inset 0 -2px 0 var(--ok); }
.calendar-day-bad { box-shadow: inset 0 -2px 0 var(--bad); }
```

`box-shadow: inset`, not `border-bottom`: a border would change the cell's box and shift every day number by two pixels on tinted days only.

- [ ] **Step 3: Run, capture, commit**

```bash
npx vitest run && npm run build
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/#/calendar" docs/screenshots/calendar-tinted.png
git add client/ui/calendar.js public/app.css tests/client/calendar-habit-tint.test.js docs/screenshots/calendar-tinted.png
git commit -m "feat: tint each past day by whether the habit streak held"
```

---

### Task 17: Migrate the live database, deploy, document

**Files:**
- Modify: `docs/DEPLOY.md`, `docs/PROGRESS.md`

- [ ] **Step 1: Full green run**

```bash
npx vitest run && npm run build && npm run verify:drag
```

Expected: everything green, and `verify:drag` still 14/14 — Phase 3 touched `main.js` and `app.css`, both of which the drag harness exercises.

- [ ] **Step 2: Migrate the LIVE database**

`schema.sql` is only applied to a *new* database. The live one needs the table added explicitly.

**The trap, already recorded in the vault:** `wrangler d1 execute` resolving the database by NAME reads `database_id` from `wrangler.toml`, which is still the placeholder `"local"`, and dies on `Invalid uuid [code: 7400]`. Pass the real UUID, which lives in `SamuelOS/DASHBOARD-PASTE.txt` (gitignored).

```bash
npx wrangler d1 execute <the-real-uuid> --remote --command "CREATE TABLE calendar_feeds (id TEXT PRIMARY KEY, url TEXT NOT NULL, label TEXT NOT NULL DEFAULT 'Subscribed', etag TEXT, last_modified TEXT, events_json TEXT NOT NULL DEFAULT '[]', unsupported_json TEXT NOT NULL DEFAULT '[]', expanded_from TEXT, expanded_to TEXT, event_count INTEGER NOT NULL DEFAULT 0, skipped_count INTEGER NOT NULL DEFAULT 0, last_attempt_at INTEGER, last_success_at INTEGER, last_error TEXT, created_at INTEGER NOT NULL)"
```

Verify it landed before deploying:

```bash
npx wrangler d1 execute <the-real-uuid> --remote --command "SELECT name FROM sqlite_master WHERE type='table' AND name='calendar_feeds'"
```

The migration is additive — a new table, no change to `records`, no change to any existing column — so a bad deploy cannot cost him data. Rolling back is `DROP TABLE calendar_feeds`.

- [ ] **Step 3: Add a DEPLOY.md section**

New `## 12. Phase 3 migration` recording the command above, the `Invalid uuid` trap, and the rollback. Also add to `## 11. Verification checklist`: the three new asset markers (`calendar-grid`, `calendar-card-rows`, `settings-problems`) and that `GET /api/calendar-feed` answers 401 without a cookie.

- [ ] **Step 4: Deploy**

```bash
npm run deploy:pages
```

`CLOUDFLARE_API_TOKEN` must be in the environment. Deploy `public/` only — never a directory where `pages_build_output_dir` governs.

- [ ] **Step 5: Verify production against local**

Compare SHA-256 of `app.js`, `app.css` and `sw.js` as served against the local build. **A mismatch minutes after a deploy is usually an edge node mid-propagation, not a failed deploy** — re-request with a cache-buster before concluding anything. Then confirm:

- `GET /api/calendar-feed` → 401 without a cookie
- the dashboard shows three cards
- the Calendar tile opens

- [ ] **Step 6: Update `docs/PROGRESS.md` and commit**

```bash
git add docs/DEPLOY.md docs/PROGRESS.md
git commit -m "docs: Phase 3 migration, deploy notes and progress"
```

---

## Self-Review

**Spec coverage.** Every section of the spec maps to a task: §1 scope → all; §4 Worker-side fetch → 8; §4.1 SSRF → 8; §4.2 table → 7; §5 record → 4; §5.2 validation → 4 and 11; §5.3 expansion → 3; §6 parser → 5; §6.1 timezones → 1 and 5; §6.2 RRULE → 6; §6.3 caps → 6; §7 lifecycle → 8, 9, 10; §8 failure behaviour → 8, 10, 12, 14; §9.1 dock app → 12; §9.2 card → 13; §9.3 mobile → 15; §9.4 tinting → 16; §11 testing → throughout, 15; §12 migration → 17.

**Gaps found and closed during review:**

1. The spec's §7 client cache said "a dedicated IndexedDB store". Changed to a `meta` key in Task 10, because the version bump is a real hazard on an installed PWA and a cache does not justify it.
2. The spec's §5.3 named one cap. Task 3 uses two, because a single cap on steps makes an old daily event vanish from today's calendar.
3. The spec assumed the parser could do its own date arithmetic. Task 1 moves `civil.js` to `shared/` instead of letting a second implementation exist.
4. The spec did not say which repeat kinds the event form offers. Task 11 restricts it to the four that need no extra control, because shipping a "specific weekdays" option with no weekday picker reproduces the exact Phase 1.1 bug where a repeating item silently stops repeating.
5. §11's "seed a fixture locally" contradicted §4.1's rejection of `localhost`. Resolved by injecting `fetchImpl` and seeding D1 directly, rather than punching a dev-only hole in the SSRF guard.

**Type consistency.** `Row` is produced by `buildAgendaIndex` (Task 3) and consumed by Tasks 12, 13, 16 with the same six fields. `Feed` is produced by `src/db/calendar.js` (Task 7), returned unchanged by the API (Task 8), cached verbatim (Task 10), and read by Tasks 12, 13, 14 — one shape end to end. `FeedEvent` (Task 6) is what `buildAgendaIndex` accepts as `feedEvents`. `buildEventForm` returns `{ form, titleInput }`, matching `buildTaskForm`.

**One thing deliberately left as an instruction rather than code:** Task 16 says to use `streak.js`'s existing per-day verdict function and to export the internal one if it is not already exported, rather than specifying a new implementation. Writing a parallel three-way verdict here is exactly the drift the note about paused days warns against, and the implementer can see that module while I am writing from a summary of it.

