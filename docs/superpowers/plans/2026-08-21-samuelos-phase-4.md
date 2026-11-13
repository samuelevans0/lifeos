# SamuelOS Phase 4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the owner's eight-item calendar feedback into shipped behaviour — a windowed Calendar app with a Today timeline, a usable mobile shell, weekday repeats on events, and per-item opt-in reminders delivered by the minute tick.

**Architecture:** Two independent halves. **4A** is view-layer only: one new pure layout module, one extracted form component, and CSS. **4B** adds a `reminders` array to three record bodies, a `reminders_sent` dedup table, and a new server module that runs inside the existing `POST /api/tick` alongside the debrief. Every recurrence question — expansion, spans, DST — is answered by re-using `buildAgendaIndex` and `zonedToUtc`, never by a second implementation.

**Tech Stack:** Vanilla ES modules, no framework. esbuild bundles `client/main.js` → `public/app.js`. Cloudflare Pages advanced mode (`src/` → `public/_worker.js`) + D1. vitest with two projects: `server` (`@cloudflare/vitest-pool-workers`) and `client` (plain node + `fake-indexeddb`). No jsdom anywhere — pure functions are tested directly and views are verified by driving the real app with puppeteer.

**Spec:** `docs/superpowers/specs/2026-08-21-samuelos-phase-4-calendar-polish-and-reminders-design.md`

## Global Constraints

- **No jsdom.** Never add one. Logic worth testing goes in a pure module; views are verified by `scripts/verify-calendar.mjs`.
- **`records.body` is opaque to the server** everywhere except `src/brief/`. Phase 4 moves `src/debrief.js` there; nothing else may read inside a body.
- **CSP is `default-src 'self'; connect-src 'self'`.** No CDN, no inline `<script>`, no external font. Anything the browser fetches is same-origin.
- **Every string reaching the DOM goes through `textContent`.** Feed titles are written by whoever owns the subscribed calendar; treat them as hostile.
- **Repeat rules: block, never normalise.** A save that quietly decides what you meant is its own kind of surprise (Phase 1.1's settled line). Guards live in both the model and the form.
- **Never add `Co-Authored-By` trailers to commits.** Global rule, no exceptions.
- **Reminder offset units are decided by the item, not the number:** minutes when the occurrence has a start time, days when it does not. No sign convention, no second field.
- **`GRACE = 10 * 60 * 1000`** — the reminder lateness ceiling. Anything older is recorded as sent without being sent.
- Commit after every task. Run `npx vitest run` before each commit.

---

## File Structure

**Created:**

| Path | Responsibility |
|---|---|
| `client/core/day-timeline.js` | `layoutDay` — pure. Turns a day's agenda rows into positioned blocks with overlap columns. |
| `client/core/reminders.js` | Pure. The offset menus, validation, labelling, and the `fireInstant` calculation. |
| `client/ui/repeat-controls.js` | The repeat kind/interval/weekday/nth/anchor cluster, extracted from `task-form.js` so both forms build the same one. |
| `client/ui/reminder-picker.js` | The multi-select offset control, used by the event form, the task form and the feed bell. |
| `client/ui/day-view.js` | Renders `layoutDay`'s output: hour rules, blocks, the now line, the all-day strip. |
| `src/brief/README.md` | States the record-body rule once, for the directory. |
| `src/brief/reminders.js` | Server side: which reminders are due this tick, and what they say. |
| `src/db/reminders.js` | `reminders_sent` reads/writes/prune. |
| `tests/client/day-timeline.test.js` | |
| `tests/client/reminders.test.js` | |
| `tests/server/reminders.test.js` | |

**Moved:**

| From | To |
|---|---|
| `src/debrief.js` | `src/brief/debrief.js` (contents unchanged except import depths) |

**Modified:** `public/app.css` (overlays, dock, dashboard order, day view, reminder picker), `client/main.js` (scroll lock, dock active state), `client/ui/shell.js` (dock labels, active tile), `client/ui/calendar.js` (view toggle, scrim click, day view), `client/ui/event-form.js` (weekday repeats, reminders), `client/ui/task-form.js` (extraction, `at` time, reminders), `client/ui/tasks.js` (`at` in the row), `client/core/events-model.js` + `client/core/tasks-model.js` (validation), `client/core/expand.js` (task `at` time), `src/api/tick.js` (call the reminder pass), `schema.sql`, `scripts/verify-calendar.mjs`, `docs/DEPLOY.md`.

---

## Task 0: Deploy the cron pinger

**OWNER-GATED.** Blocked until `npx wrangler login` has been run in
`SamuelOS/`. Everything else in this plan can proceed without it; only the
live verification of 4B depends on it.

**Files:**
- Modify: `docs/DEPLOY.md` (§6 gains the CLI path)

- [ ] **Step 1: Confirm the OAuth grant landed**

```bash
cd "F:/OneDrive/Schmamel's Stuff/Websites/SamuelOS" && npx wrangler whoami
```

Expected: an account table, not "You are not authenticated". If it still says
unauthenticated, stop — the rest of this task cannot work.

Note: `CLOUDFLARE_API_TOKEN` may be exported in the environment from a sibling
project. It takes precedence over the OAuth grant and has no Workers scope, so
`unset CLOUDFLARE_API_TOKEN` before every command in this task.

- [ ] **Step 2: Read TICK_SECRET out of the gitignored paste file**

`DASHBOARD-PASTE.txt` at the repo root holds it. Do not print it, do not echo
it into the transcript, and do not put it in a commit. Read it into a shell
variable only.

- [ ] **Step 3: Deploy the Worker**

```bash
cd cron-pinger && npx wrangler deploy
```

`cron-pinger/wrangler.toml` already carries the `* * * * *` cron trigger, so
the deploy attaches it. This is the step the dashboard runbook describes by
hand.

- [ ] **Step 4: Set the two variables**

`APP_ORIGIN` is plaintext and **must have no trailing slash** — the pinger
builds `${APP_ORIGIN}/api/tick`, and a trailing slash produces `//api/tick`,
which does not match `src/index.js`'s exact-string route and falls through to
the static handler's 405. Until §7 attaches `os.374585.xyz`, the correct value
is `https://samuelos.pages.dev`.

`TICK_SECRET` is a secret, piped with `printf` (no trailing newline — a
newline makes the HMAC differ from the Pages copy and every tick 403s).

- [ ] **Step 5: Verify a tick actually arrived — this is the only proof that counts**

Wait 90 seconds, then read the heartbeat out of live D1:

```bash
npx wrangler d1 execute <database_id> --remote --command "SELECT last_tick_at, last_result FROM debrief_state" -y
```

Expected: `last_tick_at` is a recent epoch-ms value. A Worker with the code
deployed and no cron attached looks completely healthy and never runs — that
exact failure took down Soda City Cubing's announcer for most of a day, which
is why this step reads the database rather than the Worker's own dashboard.

- [ ] **Step 6: Record the CLI path in DEPLOY.md and commit**

§6 keeps the dashboard instructions (they are still correct if the OAuth grant
is ever revoked) and gains the `wrangler deploy` path as the preferred one,
with the `unset CLOUDFLARE_API_TOKEN` caveat.

```bash
git add docs/DEPLOY.md && git commit -m "docs: the pinger deploys from the CLI once wrangler is logged in"
```

---

## Task 1: `layoutDay` — the timeline's geometry

**Files:**
- Create: `client/core/day-timeline.js`
- Test: `tests/client/day-timeline.test.js`

**Interfaces:**
- Consumes: agenda rows as produced by `buildAgendaIndex` (`client/core/expand.js`) — `{ kind, id, title, allDay, start, end, location, spanStart, spanEnd }`.
- Produces:
  - `layoutDay(rows, opts?) -> { blocks, allDay, range }`
  - `range` is `{ startMinutes, endMinutes }`
  - each block is `{ row, topMinutes, heightMinutes, column, columns }`
  - `MIN_BLOCK_MINUTES = 30`, `DEFAULT_RANGE = { startMinutes: 420, endMinutes: 1320 }` (07:00–22:00)

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect } from "vitest";
import { layoutDay, MIN_BLOCK_MINUTES } from "../../client/core/day-timeline.js";

const timed = (title, start, end) => ({
  kind: "event", id: title, title, allDay: false, start, end, location: "",
});

describe("layoutDay", () => {
  it("separates all-day rows from timed ones", () => {
    const allDayRow = { kind: "event", id: "b", title: "Birthday", allDay: true, start: null, end: null };
    const { blocks, allDay } = layoutDay([allDayRow, timed("Standup", "09:30", "09:45")]);
    expect(allDay.map((r) => r.title)).toEqual(["Birthday"]);
    expect(blocks.map((b) => b.row.title)).toEqual(["Standup"]);
  });

  it("positions a block by minutes from the range start", () => {
    const { blocks, range } = layoutDay([timed("Standup", "09:30", "10:30")]);
    expect(range.startMinutes).toBe(8 * 60 + 30); // an hour before the earliest start
    expect(blocks[0].topMinutes).toBe(60);
    expect(blocks[0].heightMinutes).toBe(60);
  });

  it("gives a zero-length or end-less event a minimum height", () => {
    const { blocks } = layoutDay([timed("Ping", "09:00", null)]);
    expect(blocks[0].heightMinutes).toBe(MIN_BLOCK_MINUTES);
  });

  it("splits two overlapping events into two columns", () => {
    const { blocks } = layoutDay([
      timed("Standup", "09:00", "10:00"),
      timed("Call", "09:30", "10:30"),
    ]);
    expect(blocks.every((b) => b.columns === 2)).toBe(true);
    expect(blocks.map((b) => b.column).sort()).toEqual([0, 1]);
  });

  it("does not split events that merely touch", () => {
    const { blocks } = layoutDay([
      timed("First", "09:00", "10:00"),
      timed("Second", "10:00", "11:00"),
    ]);
    expect(blocks.every((b) => b.columns === 1)).toBe(true);
  });

  it("reuses a freed column rather than widening the whole cluster", () => {
    // A and B overlap; C starts after A ends but still overlaps B, so C can
    // sit back in A's column. Three events, still only two columns.
    const { blocks } = layoutDay([
      timed("A", "09:00", "10:00"),
      timed("B", "09:30", "12:00"),
      timed("C", "10:30", "11:30"),
    ]);
    const byTitle = Object.fromEntries(blocks.map((b) => [b.row.title, b]));
    expect(byTitle.A.column).toBe(0);
    expect(byTitle.B.column).toBe(1);
    expect(byTitle.C.column).toBe(0);
    expect(blocks.every((b) => b.columns === 2)).toBe(true);
  });

  it("falls back to a default window when the day has no timed rows", () => {
    const { range, blocks } = layoutDay([]);
    expect(blocks).toEqual([]);
    expect(range).toEqual({ startMinutes: 420, endMinutes: 1320 });
  });

  it("never returns a range that clips a block", () => {
    const { blocks, range } = layoutDay([timed("Dawn", "04:00", "05:00")]);
    expect(range.startMinutes).toBeLessThanOrEqual(4 * 60);
    expect(blocks[0].topMinutes).toBeGreaterThanOrEqual(0);
    expect(range.endMinutes).toBeGreaterThanOrEqual(5 * 60);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run --project client`
Expected: FAIL — `Failed to resolve import "../../client/core/day-timeline.js"`.

- [ ] **Step 3: Write the implementation**

```js
// The Today view's geometry, and nothing else. Pure: no DOM, no clock, no
// network -- the same split every other core/ module uses, so the one genuinely
// fiddly computation here (which events share a row, and how wide each gets)
// is testable without a browser.

const DAY_MINUTES = 24 * 60;

// A 5-minute meeting still has to be tappable. Height is a display concern,
// so it is clamped here rather than in CSS, where the block's real duration
// would have been lost by the time anyone could ask.
export const MIN_BLOCK_MINUTES = 30;

// 07:00-22:00. What an empty day looks like: still a day, not a sliver.
export const DEFAULT_RANGE = { startMinutes: 420, endMinutes: 1320 };

const PAD_MINUTES = 60;

function toMinutes(time) {
  if (typeof time !== "string" || time.length < 5) return null;
  const h = Number(time.slice(0, 2));
  const m = Number(time.slice(3, 5));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

// Clusters are built on the SPAN a block occupies on screen (start ->
// start + height), not on its nominal end. Otherwise two 5-minute meetings
// five minutes apart are "not overlapping" by the data and yet drawn on top
// of each other, which is the bug this whole function exists to prevent.
function assignColumns(blocks) {
  let cluster = [];
  let clusterEnd = -1;

  const flush = () => {
    if (cluster.length === 0) return;
    const columns = Math.max(...cluster.map((b) => b.column)) + 1;
    for (const block of cluster) block.columns = columns;
    cluster = [];
    clusterEnd = -1;
  };

  // Column end times, indexed by column. A block takes the lowest-numbered
  // column that is already free -- so a gap in the middle of a cluster is
  // reused rather than widening every block in it.
  let columnEnds = [];

  for (const block of blocks) {
    const start = block.topMinutes;
    const end = start + block.heightMinutes;

    if (start >= clusterEnd) {
      flush();
      columnEnds = [];
    }

    let column = columnEnds.findIndex((freeAt) => freeAt <= start);
    if (column === -1) column = columnEnds.length;
    columnEnds[column] = end;

    block.column = column;
    cluster.push(block);
    if (end > clusterEnd) clusterEnd = end;
  }
  flush();

  return blocks;
}

export function layoutDay(rows = [], { minRange = DEFAULT_RANGE } = {}) {
  const allDay = [];
  const timed = [];

  for (const row of rows) {
    const start = row.allDay ? null : toMinutes(row.start);
    // An all-day row, a task, or a row whose time is unparseable. All three
    // belong in the pinned strip: none of them has a position on a clock.
    if (start === null) { allDay.push(row); continue; }
    const end = toMinutes(row.end);
    const height = Math.max(
      MIN_BLOCK_MINUTES,
      end !== null && end > start ? end - start : 0,
    );
    timed.push({ row, startMinutes: start, heightMinutes: height });
  }

  timed.sort((a, b) => (
    a.startMinutes !== b.startMinutes
      ? a.startMinutes - b.startMinutes
      : (a.row.title < b.row.title ? -1 : a.row.title > b.row.title ? 1 : 0)
  ));

  if (timed.length === 0) {
    return { blocks: [], allDay, range: { ...minRange } };
  }

  const earliest = timed[0].startMinutes;
  const latest = Math.max(...timed.map((t) => t.startMinutes + t.heightMinutes));

  // Widen to fit, never narrow: the default window is a floor on how much of
  // the day is shown, not a clip on what may appear in it.
  const range = {
    startMinutes: Math.max(0, Math.min(minRange.startMinutes, earliest - PAD_MINUTES)),
    endMinutes: Math.min(DAY_MINUTES, Math.max(minRange.endMinutes, latest + PAD_MINUTES)),
  };

  const blocks = timed.map((t) => ({
    row: t.row,
    topMinutes: t.startMinutes - range.startMinutes,
    heightMinutes: t.heightMinutes,
    column: 0,
    columns: 1,
  }));

  return { blocks: assignColumns(blocks), allDay, range };
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run --project client`
Expected: PASS, all eight.

- [ ] **Step 5: Commit**

```bash
git add client/core/day-timeline.js tests/client/day-timeline.test.js
git commit -m "feat: pure day-timeline layout with overlap columns"
```

---

## Task 2: Extract the repeat controls, and give events all six kinds

`client/core/repeat.js` has supported `{ kind: "weekdays", weekdays: [1,3] }`
since Phase 1.1, and `task-form.js` already builds a working weekday picker.
`event-form.js` filters both `weekdays` and `monthlyNth` out on purpose,
because shipping a kind without its control is how a repeating task silently
stops repeating. This task builds the control once and deletes the filter.

**Files:**
- Create: `client/ui/repeat-controls.js`
- Modify: `client/ui/task-form.js` (delete the inline cluster, import it)
- Modify: `client/ui/event-form.js` (delete `EVENT_REPEAT_KINDS`, use the cluster)
- Test: `tests/client/repeat-round-trip.test.js`

**Interfaces:**
- Consumes: `REPEAT_KINDS`, `repeatFormValues`, `repeatFromFormValues` — all three MOVE from `task-form.js` to `repeat-controls.js`. `task-form.js` re-exports them, because `tests/client/tasks-model.test.js` and `event-form.js` both already import them from there and a silent move would break the round-trip test that pins the whole thing.
- Produces: `buildRepeatControls({ initial, fieldClass, labelClass, selectClass, inputClass, errorClass }) -> { kindField, detail, read, applyValues, showError, clearError, onKindChange }`
  - `read()` returns a rule or throws `RepeatValidationError`
  - `onKindChange(fn)` registers a listener, so the event form can still disable repeats for multi-day events

- [ ] **Step 1: Write the failing test**

The invariant that matters is unchanged from Phase 1.1 — populate an existing
rule, submit with no edits, get the identical rule back — but it now has to
hold for **both** forms, which is the thing the extraction is for.

```js
import { describe, it, expect } from "vitest";
import { repeatFormValues, repeatFromFormValues, REPEAT_KINDS } from "../../client/ui/repeat-controls.js";
import { eventFormValues, eventFromFormValues } from "../../client/ui/event-form.js";

const rules = [
  { kind: "days", n: 3, anchor: "date" },
  { kind: "weeks", n: 2, anchor: "date" },
  { kind: "weekdays", weekdays: [1, 3], anchor: "date" },
  { kind: "weekdays", weekdays: [1], anchor: "date" },
  { kind: "monthlyDate", n: 1, anchor: "date" },
  { kind: "monthlyNth", n: 1, nth: 2, weekdays: [4], anchor: "date" },
  { kind: "yearly", n: 1, anchor: "date" },
];

describe("repeat controls", () => {
  it("offers every kind repeat.js implements", () => {
    const values = REPEAT_KINDS.map((k) => k.value).filter(Boolean);
    expect(values).toEqual(["days", "weekdays", "weeks", "monthlyDate", "monthlyNth", "yearly"]);
  });

  it.each(rules)("round-trips %o through the pure pair", (rule) => {
    const values = repeatFormValues(rule);
    expect(repeatFromFormValues({ ...values })).toEqual(rule);
  });

  it("round-trips a weekdays rule through the EVENT form, which used to drop it", () => {
    const event = { title: "Cubing club", date: "2026-08-24", start: "18:00", end: "20:00",
      repeat: { kind: "weekdays", weekdays: [1, 3], anchor: "date" } };
    const values = eventFormValues(event);
    const back = eventFromFormValues({ ...values, repeatKind: values.kind });
    expect(back.repeat).toEqual({ kind: "weekdays", weekdays: [1, 3], anchor: "date" });
  });

  it("still refuses a weekdays rule with nothing ticked", () => {
    expect(() => repeatFromFormValues({ kind: "weekdays", weekdays: [] })).toThrow(/at least one day/i);
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run --project client`
Expected: FAIL — `client/ui/repeat-controls.js` does not exist, and the event
round-trip returns `repeat: null` because `EVENT_REPEAT_KINDS` has no
`weekdays` option so `repeatSelect.value` resolves to `""`.

- [ ] **Step 3: Create `client/ui/repeat-controls.js`**

Move `WEEKDAY_LABELS`, `NTH_LABELS`, `REPEAT_KINDS`, `repeatFormValues` and
`repeatFromFormValues` across **verbatim**, comments included — they carry the
Phase 1.1 review findings and those must not be lost in the move. Then add the
DOM builder, which is `task-form.js`'s existing cluster lifted out and
parameterised only by class names (the two forms use different ones:
`tasks-add-*` vs `event-*`).

```js
export function buildRepeatControls({
  initial = null,
  classes: { field, fieldWide, label, select, input, error, weekdays: weekdaysClass, weekdayOption },
}) {
  // ...builds kindField (the <select>) and detail (interval, weekday
  // checkboxes, nth, weekday, anchor), exactly as task-form.js does today.

  return {
    kindField,          // the "Repeats" <select> wrapper, for the caller to place
    detail,             // the conditional cluster, placed below the row
    select: kindSelect, // exposed so the event form can disable it for multi-day
    read,               // -> rule | null, throws RepeatValidationError
    applyValues,        // (repeatFormValues output) -> void
    showError,          // (message) -> void
    clearError,         // () -> void
    onKindChange,       // (fn) -> void
  };
}
```

`read()` is exactly `task-form.js`'s current submit-handler call:

```js
function read() {
  return repeatFromFormValues({
    kind: kindSelect.value,
    n: nInput.value,
    anchor: anchorSelect.value,
    weekdays: weekdayCheckboxes.filter((cb) => cb.checked).map((cb) => cb.value),
    nth: nthSelect.value,
    weekday: weekdaySelect.value,
  });
}
```

- [ ] **Step 4: Rewire `task-form.js`**

Delete the moved constants and the inline cluster; import and call
`buildRepeatControls`. Keep the re-export so nothing else breaks:

```js
export { REPEAT_KINDS, repeatFormValues, repeatFromFormValues } from "./repeat-controls.js";
```

`buildTaskForm` keeps its own `repeatDateError` (the "a repeating task needs a
due or scheduled date" guard) — that is a task-only rule, not a repeat-control
rule, and it must not move.

- [ ] **Step 5: Rewire `event-form.js`**

Delete `EVENT_REPEAT_KINDS` entirely along with its comment, and delete the
local `repeatSelect`/`everyInput` pair. `eventFromFormValues` keeps translating
`RepeatValidationError` into `EventValidationError` — that is still the right
seam, and the event form's submit handler still catches exactly one error type.

`syncEnabled()` keeps disabling repeats for multi-day events, now through
`repeat.select.disabled` and `repeat.applyValues(repeatFormValues(null))`.

- [ ] **Step 6: Run the whole suite**

Run: `npx vitest run`
Expected: PASS. Pay attention to `tests/client/tasks-model.test.js` — it
imports the pure pair from `task-form.js`, which is why the re-export exists.

- [ ] **Step 7: Commit**

```bash
git add client/ui/repeat-controls.js client/ui/task-form.js client/ui/event-form.js tests/client/repeat-round-trip.test.js
git commit -m "feat: events get all six repeat kinds from one shared control"
```

---

## Task 3: The apps become windows

**Files:**
- Modify: `public/app.css` (`.calendar-overlay`, `.calendar-panel`, `.settings-overlay`, `.settings-panel`)
- Modify: `client/ui/calendar.js` (scrim click, panel structure)
- Modify: `client/main.js` (body scroll lock)

- [ ] **Step 1: Give the Calendar a scrim click**

`client/ui/settings.js:984` already has the exact convention, comment and all.
Copy it rather than inventing a second one:

```js
// Clicking the scrim (not the panel itself) closes, same convention as
// Escape -- both just clear the hash; syncOverlaysWithHash does the rest.
// `event.target === overlay` and not `!panel.contains(target)`: a click that
// begins inside the panel and releases outside it must NOT close the app
// mid-edit, and only the identity check gets that right.
overlay.addEventListener("click", (event) => {
  if (event.target === overlay) close();
});
```

- [ ] **Step 2: Restructure the panel so the header pins and only the body scrolls**

`mountCalendar`'s `render()` currently clears `panel` and appends header, notice,
grid and agenda as siblings. Split it: `panel` becomes
`grid-template-rows: auto 1fr`, holding a persistent `.calendar-head` and a
`.calendar-body` that is the only scroll container. `render()` clears
`.calendar-body`, not the panel.

- [ ] **Step 3: Rewrite the overlay CSS**

```css
.calendar-overlay, .settings-overlay {
  position: fixed; inset: 0; z-index: 30;
  display: grid; place-items: center;
  padding: 1.25rem;
  background: rgba(4, 6, 5, 0.55);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
}
.settings-overlay { z-index: 40; }

.calendar-panel, .settings-panel {
  width: min(46rem, 100%);
  max-height: 88dvh;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 0.6rem;
  display: grid;
  grid-template-rows: auto 1fr;
  min-height: 0;
  box-shadow: 0 1.5rem 4rem rgba(0, 0, 0, 0.5);
}
.settings-panel { width: min(34rem, 100%); }

/* The ONLY scroll container inside an app. overscroll-behavior stops a flick
   at the end of the list from chaining through to the page underneath --
   which is half of "no scrolling on mobile"; the body lock in main.js is the
   other half. */
.calendar-body, .settings-body {
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  min-height: 0;
  padding: 0 1rem 1rem;
}
```

Below 480px both panels go full-bleed — a centred window with margins wastes
the only screen space there is:

```css
@media (max-width: 480px) {
  .calendar-overlay, .settings-overlay { padding: 0; }
  .calendar-panel, .settings-panel {
    width: 100%; max-width: none; max-height: 100dvh; height: 100dvh;
    border-radius: 0; border: none;
  }
}
```

Delete the old `@media (max-width: 860px)` settings-panel block and the
`@media (max-width: 640px)` calendar block that these replace.

- [ ] **Step 4: Lock the page behind an open app**

In `client/main.js`. Counted rather than boolean — `syncOverlaysWithHash` can
close one overlay and open another in a single call, and a naive
"remove-on-close" leaves the page unlocked while an app is still up:

```js
// Half of "no scrolling on mobile in all apps"; the other half is
// overscroll-behavior on the panel's scroller. Counted, not boolean:
// syncOverlaysWithHash closes one overlay and opens another within a single
// call, so a plain remove-on-close would unlock the page while an app is
// still on screen.
let overlayDepth = 0;
function setOverlayOpen(open) {
  overlayDepth = Math.max(0, overlayDepth + (open ? 1 : -1));
  document.body.classList.toggle("app-open", overlayDepth > 0);
}
```

`openSettings`/`openCalendar` call `setOverlayOpen(true)`;
`closeSettings`/`closeCalendar` call `setOverlayOpen(false)` — but **only when
something was actually open**. `closeSettings` currently has no equivalent of
`closeCalendar`'s `wasOpen` flag, so add one; otherwise `syncOverlaysWithHash`'s
fall-through branch decrements on every hash change to `#` and the counter goes
negative-then-clamped, which unlocks the page one open too early.

```css
body.app-open { overflow: hidden; }
```

- [ ] **Step 5: Build and eyeball it**

Run: `npm run build && npx wrangler dev`
Open the Calendar. It should be a centred window over a blurred dashboard.
Click the blur — it closes. Scroll inside the agenda to the bottom and keep
flicking — the dashboard behind must not move.

- [ ] **Step 6: Commit**

```bash
git add public/app.css client/ui/calendar.js client/main.js
git commit -m "feat: the apps are centred windows, and the page behind them holds still"
```

---

## Task 4: The dashboard on mobile

**Files:**
- Modify: `public/app.css` (the `max-width: 860px` block)

- [ ] **Step 1: Put the Calendar card first and stop padding cards to 60vh**

`renderShell` already sets `data-card` on every section, so ordering needs no
JS. And `.card { min-height: 60vh }` is the entire cause of the empty space
below the scheduled items — every card is forced to 60% of the viewport whether
it holds twelve rows or two.

```css
@media (max-width: 860px) {
  #root { height: auto; min-height: 100dvh; }
  .grid { grid-template-columns: 1fr; }

  /* Calendar first: what's on today is the thing worth seeing without
     scrolling. `order` rather than reordering CARDS in main.js, because the
     desktop three-column layout wants the original order. */
  .card[data-card="calendar"] { order: -1; }

  /* NO min-height. Cards size to their content -- a card with two rows in it
     is two rows tall. The old `min-height: 60vh` padded every card to 60% of
     the viewport and was the dead space under the Calendar's list. */
  .card-body { overflow-y: visible; }

  /* The bar is fixed below, so the last card needs somewhere to end. */
  .grid { padding-bottom: calc(var(--dock-h) + env(safe-area-inset-bottom) + 0.75rem); }
}
```

- [ ] **Step 2: Verify at 390px**

Run: `npm run build && npx wrangler dev`, then a 390×844 viewport. The Calendar
card is first, and there is no gap between the end of its list and the Tasks
card.

- [ ] **Step 3: Commit**

```bash
git add public/app.css
git commit -m "fix: calendar first on mobile, and cards size to their content"
```

---

## Task 5: The app bar

**Files:**
- Modify: `client/ui/shell.js` (labels under the marks, active state)
- Modify: `client/main.js` (tell the shell which app is open)
- Modify: `public/app.css` (`.dock`, `.tile`, `.dock-tiles`)

**Interfaces:**
- Produces: `renderShell` returns `{ setSyncStatus, setActiveApp }`. `setActiveApp(id | null)` marks a tile.

- [ ] **Step 1: Kill the white line**

```css
.dock {
  height: var(--dock-h);
  /* Was `2px solid var(--ink)`. --ink is #d6dbd2 -- near-white on a
     near-black app, which is the "weird white line above the app bar". A
     separator should be a separator, not a rule. */
  border-top: 1px solid var(--line);
  background: color-mix(in srgb, var(--bg) 82%, transparent);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
}
```

- [ ] **Step 2: Give every tile a permanent label**

In `shell.js`, each tile becomes a mark plus a label instead of a bare mark,
and the shared `.dock-caption` goes away — it reserved 0.9rem of height on
every screen to say nothing most of the time.

```js
const mark = document.createElement("span");
mark.className = "tile-mark";
mark.textContent = tile.icon;

const label = document.createElement("span");
label.className = "tile-label";
label.textContent = tile.label;

button.append(mark, label);
```

The pending branch keeps its `title` and its `aria-label` ("…, not built yet,
Phase N") and keeps NOT being `disabled` — Phase 1's finding stands: a disabled
button that never says why is indistinguishable from a broken one. It now says
why in a `.tile-pending-note` under the bar only while it is the last thing
tapped, replacing the always-present caption.

- [ ] **Step 3: Mark the open app**

```js
function setActiveApp(id) {
  for (const button of tiles.querySelectorAll(".tile")) {
    const on = button.dataset.app === id;
    button.classList.toggle("tile-active", on);
    if (on) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}
```

Returned from `renderShell` alongside `setSyncStatus`. `main.js` holds the
shell handle in a module-level `shellHandle` (it currently drops it) and
`syncOverlaysWithHash` calls `shellHandle?.setActiveApp("calendar" | "settings" | null)`.

- [ ] **Step 4: Make it a real tab bar on mobile**

```css
.dock-tiles { display: flex; gap: 0.75rem; align-items: center; justify-content: center; }

.tile {
  display: grid; place-items: center; gap: 0.2rem;
  min-width: 2.75rem; min-height: 2.75rem;
  padding: 0.3rem 0.5rem;
  border-radius: 0.5rem; border: 1px solid var(--line);
  background: var(--panel); color: var(--ink);
  cursor: pointer;
}
.tile-mark {
  font-family: var(--mono); font-size: 0.8rem;
  letter-spacing: 0.1em; line-height: 1;
}
.tile-label {
  font-family: var(--mono); font-size: 0.55rem;
  text-transform: uppercase; letter-spacing: 0.1em;
  color: var(--dim); line-height: 1;
}
.tile-active { border-color: var(--accent); }
.tile-active .tile-mark { color: var(--accent); }
.tile-active .tile-label { color: var(--accent); }

@media (max-width: 860px) {
  /* A real tab bar: pinned, full width, five equal columns, 44px targets and
     the home-indicator inset respected. `fixed` rather than `sticky` -- the
     root is `height: auto` on mobile, and a sticky element inside an
     auto-height grid row pins to that row, not to the viewport. */
  .dock {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 20;
    height: auto;
    padding: 0.4rem 0.5rem calc(0.4rem + env(safe-area-inset-bottom));
  }
  .dock-tiles { display: grid; grid-template-columns: repeat(5, 1fr); gap: 0.25rem; width: 100%; }
  .tile { width: 100%; min-height: 2.9rem; border: none; background: transparent; }
  .tile-active { background: var(--panel); }
  .tile-label { font-size: 0.5rem; }
}
```

- [ ] **Step 5: Verify at 390px and on desktop**

Both: no white line. Mobile: five even columns edge to edge, labels legible,
the open app highlighted, nothing hidden behind the home indicator.

- [ ] **Step 6: Commit**

```bash
git add client/ui/shell.js client/main.js public/app.css
git commit -m "feat: a real tab bar, labelled tiles, and no white rule above it"
```

---

## Task 6: The Today view, and it is what opens

**Files:**
- Create: `client/ui/day-view.js`
- Modify: `client/ui/calendar.js` (view state, toggle, default)
- Modify: `public/app.css` (day view)

**Interfaces:**
- Consumes: `layoutDay` from Task 1; agenda rows from `buildAgendaIndex`.
- Produces: `buildDayView({ rows, date, today, nowMinutes, onEdit, onDelete, onAdd }) -> HTMLElement`

- [ ] **Step 1: Write `client/ui/day-view.js`**

Blocks are positioned with CSS custom properties rather than inline `style.top`
strings, so the minute-to-pixel scale lives in one place in the stylesheet:

```js
const PX_PER_MINUTE = 1; // mirrored by --minute in app.css; see the note there.

block.style.setProperty("--top", String(b.topMinutes));
block.style.setProperty("--height", String(b.heightMinutes));
block.style.setProperty("--col", String(b.column));
block.style.setProperty("--cols", String(b.columns));
```

The now line renders only when `date === today`, and only when `nowMinutes`
falls inside `range` — a now line pinned to the top of a view that starts at
07:00 while it is 05:00 is a lie about where you are in the day.

Every row's title still goes through `textContent`.

- [ ] **Step 2: Add view state to `mountCalendar`**

```js
// Day is the default: the owner opens this to ask what is left today far more
// often than to look at a month. Month is one tap away and remembered for the
// session, so paging through months is not interrupted by a re-render
// dropping back to Day.
let view = "day";
```

The header gains a two-button segmented control, `Day | Month`. In Day view the
prev/next arrows step a day, not a month, and the title reads
`agendaHeading(selected, today)` — the function already says "Today, 20 August"
rather than an ISO string. `Today` resets both `selected` and the view's
scroll position.

- [ ] **Step 3: Style it**

```css
/* --minute is the single minute-to-pixel scale. day-view.js sets --top and
   --height in MINUTES and never in pixels, so changing the zoom of the whole
   view is this one number. */
.day-view { --minute: 1px; position: relative; }
.day-block {
  position: absolute;
  top: calc(var(--top) * var(--minute));
  height: calc(var(--height) * var(--minute));
  left: calc(var(--col) / var(--cols) * 100%);
  width: calc(100% / var(--cols));
}
.day-now {
  position: absolute; left: 0; right: 0;
  top: calc(var(--now) * var(--minute));
  border-top: 1px solid var(--bad);
}
```

- [ ] **Step 4: Verify by hand**

Two overlapping events sit side by side, each half width. A 15-minute event is
still tappable. The now line is where it should be. An empty day still shows
07:00–22:00 rather than collapsing.

- [ ] **Step 5: Commit**

```bash
git add client/ui/day-view.js client/ui/calendar.js public/app.css
git commit -m "feat: a Today timeline, and the calendar opens on it"
```

---

## Task 7: Extend the verification harness

`scripts/verify-calendar.mjs` already operates every control rather than
checking one exists, and it is what caught the only Phase 3 bug no unit test
could fail on. Extend it; do not replace it.

**Files:**
- Modify: `scripts/verify-calendar.mjs`

- [ ] **Step 1: Add the 4A checks**

```
- the calendar opens on the Day view, not the month grid
- Month/Day toggles, and Month still shows six rows
- two overlapping events are drawn side by side, each about half width
- clicking the scrim closes the app; clicking inside the panel does not
- the page behind does not scroll while an app is open
- a "specific weekdays" repeat round-trips through the event form
- MOBILE: the Calendar card is the first card in the dashboard
- MOBILE: no white line above the app bar, and five tiles span the width
```

The overlap check reads the two blocks' bounding boxes and asserts they do not
intersect horizontally — measuring the actual layout, not the class names.

The scroll-lock check records `window.scrollY`, dispatches a wheel/touch scroll
on the scrim, and asserts it is unchanged.

- [ ] **Step 2: Beware the stale-read trap this harness has already sprung once**

Every assertion that reads the DOM after a mutation must wait for **the
specific new content**, never for "any row" — stale rows satisfy that
instantly and the check passes or fails on a race. Commit `0175ffd` fixed
exactly this. Use `page.waitForFunction` against the expected text.

- [ ] **Step 3: Run it three times**

Run: `npm run verify:calendar` ×3
Expected: identical pass counts. A check that passes twice and fails once is a
broken check, not a flaky app — fix the harness before believing the failure.

- [ ] **Step 4: Commit**

```bash
git add scripts/verify-calendar.mjs
git commit -m "test: harness covers the window, the timeline and the mobile shell"
```

---

# Part 4B — Reminders

Nothing in 4B reaches the owner's phone until Task 0 is done. The server tests
prove the tick-side decisions; delivery is confirmed once, by hand, in Task 14.

---

## Task 8: `client/core/reminders.js` — the offsets and the instant

**Files:**
- Create: `client/core/reminders.js`
- Test: `tests/client/reminders.test.js`

**Interfaces:**
- Consumes: `zonedToUtc`, `addDays` from `shared/civil.js`.
- Produces:
  - `TIMED_OFFSETS` / `ALL_DAY_OFFSETS` — `[{ value, label }]`
  - `offsetsFor(allDay) -> [{ value, label }]`
  - `ALL_DAY_HOUR = "09:00"`, `GRACE_MS = 600000`
  - `ReminderValidationError`
  - `normaliseReminders(values, allDay) -> number[]` (sorted, deduped; throws on an offset not in the menu)
  - `reminderLabel(offset, allDay) -> string`
  - `describeLead(offset, allDay) -> string` (for the push body)
  - `fireInstant({ date, start, allDay, offset, timezone }) -> number` (ms epoch)

- [ ] **Step 1: Write the failing test**

```js
import { describe, it, expect } from "vitest";
import {
  offsetsFor, normaliseReminders, fireInstant, describeLead,
  ReminderValidationError, ALL_DAY_HOUR,
} from "../../client/core/reminders.js";

const NY = "America/New_York";

describe("the menus", () => {
  it("offers minutes for a timed occurrence, starting at the start", () => {
    const values = offsetsFor(false).map((o) => o.value);
    expect(values).toEqual([0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080]);
  });

  it("offers whole days for an all-day occurrence", () => {
    expect(offsetsFor(true).map((o) => o.value)).toEqual([0, 1, 2, 7]);
  });

  it("does not confuse 'at start' with 'on the day' -- they share the value 0", () => {
    // The unit is decided by the occurrence, never by the sign of the number.
    // A negative-means-days encoding was rejected precisely here: -0 === 0.
    expect(describeLead(0, false)).toBe("now");
    expect(describeLead(0, true)).toBe("today");
  });
});

describe("normaliseReminders", () => {
  it("sorts and dedupes", () => {
    expect(normaliseReminders([30, 0, 30, 5], false)).toEqual([0, 5, 30]);
  });
  it("refuses an offset that is not on the menu", () => {
    expect(() => normaliseReminders([7], false)).toThrow(ReminderValidationError);
  });
  it("refuses a minutes offset on an all-day occurrence", () => {
    expect(() => normaliseReminders([30], true)).toThrow(ReminderValidationError);
  });
  it("treats an empty list as no reminders", () => {
    expect(normaliseReminders([], false)).toEqual([]);
    expect(normaliseReminders(undefined, false)).toEqual([]);
  });
});

describe("fireInstant", () => {
  it("fires at the start for offset 0", () => {
    const at = fireInstant({ date: "2026-08-21", start: "14:30", allDay: false, offset: 0, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-08-21T18:30:00.000Z"); // EDT, UTC-4
  });

  it("subtracts the offset in minutes", () => {
    const at = fireInstant({ date: "2026-08-21", start: "14:30", allDay: false, offset: 5, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-08-21T18:25:00.000Z");
  });

  it("fires an all-day reminder at 09:00 local, N days earlier", () => {
    const at = fireInstant({ date: "2026-08-21", start: null, allDay: true, offset: 2, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-08-19T13:00:00.000Z"); // 09:00 EDT
    expect(ALL_DAY_HOUR).toBe("09:00");
  });

  it("resolves an event inside a spring-forward gap the same way the calendar does", () => {
    // 2026-03-08 02:30 America/New_York does not exist. zonedToUtc settles it
    // with the pre-transition offset; this must agree, because the reminder
    // and the agenda row have to be the same moment.
    const at = fireInstant({ date: "2026-03-08", start: "02:30", allDay: false, offset: 0, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });

  it("keeps an all-day reminder at 09:00 local across a DST change", () => {
    // Occurrence 2026-11-03 (EST), reminder 2 days earlier lands 2026-11-01,
    // the day the clocks go back. Still 09:00 local, not 08:00.
    const at = fireInstant({ date: "2026-11-03", start: null, allDay: true, offset: 2, timezone: NY });
    expect(new Date(at).toISOString()).toBe("2026-11-01T13:00:00.000Z"); // 09:00 EST
  });
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run --project client`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement it**

The load-bearing part is the comment on the unit rule, because a future reader
will otherwise "fix" the ambiguity by adding a second field:

```js
// The unit of a reminder offset is decided by the OCCURRENCE, not by the
// number: minutes when it has a start time, whole days when it does not.
// One field, no sign convention.
//
// A negative-means-days encoding was designed and rejected during the spec
// review for one concrete reason: -0 === 0 in JavaScript, so "on the day" and
// "at start" would have been literally the same stored value, and every test
// written against the numbers rather than the behaviour would have passed.
```

`fireInstant` for the all-day case shifts the DATE and then converts, rather
than converting and then subtracting 24-hour blocks — that is what keeps 09:00
local across a DST change instead of drifting to 08:00:

```js
export function fireInstant({ date, start, allDay, offset, timezone }) {
  if (allDay) {
    return zonedToUtc(addDays(date, -offset), ALL_DAY_HOUR, timezone);
  }
  return zonedToUtc(date, start, timezone) - offset * 60000;
}
```

- [ ] **Step 4: Run the tests**

Run: `npx vitest run --project client`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add client/core/reminders.js tests/client/reminders.test.js
git commit -m "feat: reminder offsets, labels and DST-correct fire instants"
```

---

## Task 9: Task times, and reminders in both forms

**Files:**
- Create: `client/ui/reminder-picker.js`
- Modify: `client/core/events-model.js`, `client/core/tasks-model.js` (validation)
- Modify: `client/core/expand.js` (a task with a time is a timed row)
- Modify: `client/ui/event-form.js`, `client/ui/task-form.js`, `client/ui/tasks.js`
- Test: `tests/client/expand.test.js` (extend), `tests/client/events-model.test.js` (extend)

**Interfaces:**
- Produces: `buildReminderPicker({ initial, allDay, classes }) -> { field, read, applyValues, setAllDay }`
  - `read()` returns `number[]`, throws `ReminderValidationError`
  - `setAllDay(bool)` swaps the menu and drops offsets that are not on the new one

- [ ] **Step 1: Write the failing tests**

```js
// tests/client/expand.test.js -- added to the existing file
it("places a task with a time as a timed row, not an all-day one", () => {
  const index = buildAgendaIndex({
    from: "2026-08-21", to: "2026-08-21",
    tasks: [{ id: "t1", title: "Call the dentist", scheduled: "2026-08-21", at: "14:00" }],
  });
  const [row] = index.get("2026-08-21");
  expect(row.allDay).toBe(false);
  expect(row.start).toBe("14:00");
});

it("keeps a task without a time as an all-day row", () => {
  const index = buildAgendaIndex({
    from: "2026-08-21", to: "2026-08-21",
    tasks: [{ id: "t2", title: "Sweep the garage", scheduled: "2026-08-21" }],
  });
  expect(index.get("2026-08-21")[0].allDay).toBe(true);
});

it("sorts a timed task among the day's timed rows", () => {
  const index = buildAgendaIndex({
    from: "2026-08-21", to: "2026-08-21",
    events: [{ id: "e1", title: "Standup", date: "2026-08-21", start: "09:30" }],
    tasks: [{ id: "t1", title: "Dentist", scheduled: "2026-08-21", at: "08:00" }],
  });
  expect(index.get("2026-08-21").map((r) => r.title)).toEqual(["Dentist", "Standup"]);
});
```

```js
// tests/client/events-model.test.js -- added to the existing file
it("refuses a reminder offset that is not on the menu", () => {
  expect(() => assertValidEvent({
    title: "x", date: "2026-08-21", start: "09:00", reminders: [7],
  })).toThrow(EventValidationError);
});

it("refuses a minutes offset on an all-day event", () => {
  expect(() => assertValidEvent({
    title: "x", date: "2026-08-21", start: null, reminders: [30],
  })).toThrow(EventValidationError);
});

it("accepts an empty reminder list", () => {
  expect(() => assertValidEvent({
    title: "x", date: "2026-08-21", start: "09:00", reminders: [],
  })).not.toThrow();
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `npx vitest run --project client`
Expected: FAIL — the task rows come back `allDay: true`, and `assertValidEvent`
ignores `reminders` entirely.

- [ ] **Step 3: Teach `expand.js` about a task's time**

In `buildAgendaIndex`'s task loop, replacing the hard-coded all-day row:

```js
// A task with a time is a timed row, so it sorts among the day's real
// appointments instead of always to the top. `at` attaches to whichever date
// the task shows on -- the same due-beats-scheduled rule chosen just above,
// so a task cannot read 14:00 on one surface and midnight on another.
pushRow(index, date, {
  kind: "task",
  id: task.id,
  title: task.title,
  allDay: !task.at,
  start: task.at || null,
  end: null,
  location: "",
  spanStart: date,
  spanEnd: date,
});
```

- [ ] **Step 4: Add validation to both models**

`assertValidEvent` gains, after the existing time checks:

```js
if (body.reminders !== undefined && body.reminders !== null) {
  if (!Array.isArray(body.reminders)) {
    throw new EventValidationError("Reminders must be a list.");
  }
  try {
    normaliseReminders(body.reminders, !body.start);
  } catch (err) {
    if (err instanceof ReminderValidationError) throw new EventValidationError(err.message);
    throw err;
  }
}
```

`normalise()` gains `reminders: normaliseReminders(fields.reminders, !fields.start)`.

`tasks-model.js` gets the equivalent, plus a `TIME_RE` check on `at`, and
`assertRemindersHaveDate` — a task with reminders and no due or scheduled date
can never fire one, which is the same family as the existing
`assertRepeatHasAnchorDate` guard and is blocked the same way, at save time.

- [ ] **Step 5: Build the picker**

`client/ui/reminder-picker.js` renders the menu as a row of toggle chips —
buttons with `aria-pressed`, not checkboxes. Ten chips as checkboxes is a wall
of boxes; ten as chips is one line that wraps.

`setAllDay(bool)` swaps the menu **and drops any selected offset absent from
the new one**, so ticking "All day" after choosing "5 minutes before" cannot
leave an unsaveable value sitting in the form.

- [ ] **Step 6: Wire it into both forms**

Event form: a "Remind me" field below Repeats. `allDayBox`'s change handler
calls `reminders.setAllDay(allDayBox.checked)`. `eventFromFormValues` reads it
and puts `reminders` in the body.

Task form: an "At" time input beside Due and Scheduled, and the same picker.
The picker's all-day-ness follows whether `at` is set. `tasks.js` shows the
time on the row when a task has one.

- [ ] **Step 7: Run the whole suite**

Run: `npx vitest run`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add client/core client/ui tests/client
git commit -m "feat: per-item reminders and optional task times in both forms"
```

---

## Task 10: Opting a subscribed-calendar event in

**Files:**
- Create: `client/core/feed-reminders.js`
- Modify: `client/ui/calendar.js` (`buildRow`'s feed branch)
- Test: `tests/client/feed-reminders.test.js`

**Interfaces:**
- Produces: `createFeedReminderModel(store) -> { list, byUid, set }`
  - `byUid()` resolves to `Map<uid, number[]>`
  - `set(uid, offsets)` upserts, and REMOVES the record when `offsets` is empty

- [ ] **Step 1: Write the failing test**

```js
it("upserts by uid rather than creating a second record", async () => {
  const model = createFeedReminderModel(store);
  await model.set("uid-1", [0, 30]);
  await model.set("uid-1", [10]);
  const map = await model.byUid();
  expect(map.get("uid-1")).toEqual([10]);
  expect((await model.list()).length).toBe(1);
});

it("removes the record when the last offset is cleared", async () => {
  const model = createFeedReminderModel(store);
  await model.set("uid-1", [0]);
  await model.set("uid-1", []);
  expect(await model.list()).toEqual([]);
});
```

- [ ] **Step 2: Implement it**

A `feed_reminder` body is `{ uid, reminders }`. It syncs like every other
record — there is no server-side type allowlist (verified: neither
`src/db/records.js` nor `src/api/sync.js` filters on `type`), so a new type
needs no server change at all.

Removing rather than storing an empty list is deliberate: an empty
`feed_reminder` is a row that means nothing and still costs a sync.

- [ ] **Step 3: Add the bell to the feed row**

In `calendar.js`'s `buildRow`, the `kind === "feed"` branch currently returns
early after appending the SUB tag. It gains a bell toggle that opens the same
picker inline. Feed rows stay non-editable and non-deletable — the reminder is
the owner's, the event is not.

A `feed_reminder` whose `uid` is no longer in the feed is inert, not an error:
he may have unsubscribed and resubscribed, and deleting his opt-ins on his
behalf would be worse than carrying a dead row.

- [ ] **Step 4: Run the suite and commit**

```bash
npx vitest run
git add client/core/feed-reminders.js client/ui/calendar.js tests/client/feed-reminders.test.js
git commit -m "feat: opt a subscribed-calendar event into reminders by uid"
```

---

## Task 11: `reminders_sent`, and the db layer

**Files:**
- Modify: `schema.sql`
- Create: `src/db/reminders.js`
- Test: `tests/server/reminders-db.test.js`

**Interfaces:**
- Produces:
  - `listSent(db, keys) -> Promise<Set<string>>`
  - `markSent(db, key, fireAt, sentAt) -> Promise<void>` (INSERT OR IGNORE)
  - `pruneSent(db, before) -> Promise<void>`

- [ ] **Step 1: Add the table**

```sql
-- Phase 4. Dedup for reminders: without it a repeating event re-fires every
-- minute for the length of the grace window.
--
-- One TEXT primary key rather than three columns, because every access is an
-- exact-match lookup and never a range scan over any one part.
CREATE TABLE reminders_sent (
  key      TEXT    PRIMARY KEY,   -- recordId, occurrence date, offset
  fire_at  INTEGER NOT NULL,      -- when it was DUE, which drives pruning
  sent_at  INTEGER NOT NULL       -- when the tick handled it
);
CREATE INDEX idx_reminders_sent_fire ON reminders_sent(fire_at);
```

**Watch the comment punctuation.** `tests/server/setup.js` splits `schema.sql`
on `;` after stripping `--` comments; that stripper exists because a semicolon
inside a prose comment once failed every server test at once with an error
naming neither file nor line. It is fixed, but keep comments simple.

- [ ] **Step 2: Write the failing test, implement, run**

`markSent` is `INSERT OR IGNORE` so that two ticks racing on the same key
cannot both send. `listSent` batches with an `IN (...)` of bound placeholders —
never string interpolation.

- [ ] **Step 3: Commit**

```bash
git add schema.sql src/db/reminders.js tests/server/reminders-db.test.js
git commit -m "feat: reminders_sent dedup table"
```

---

## Task 12: `src/brief/` and the reminder pass

**Files:**
- Move: `src/debrief.js` -> `src/brief/debrief.js`
- Create: `src/brief/README.md`, `src/brief/reminders.js`
- Modify: `src/api/tick.js` (import path)
- Modify: `tests/server/debrief.test.js` (import path)

**Interfaces:**
- Produces: `dueReminders({ now, timezone, events, tasks, feedEvents, feedReminders, sent }) -> [{ key, fireAt, stale, title, body }]`

- [ ] **Step 1: Move the debrief and write the directory's README**

`git mv src/debrief.js src/brief/debrief.js`, then fix its three relative
imports (`../client/...` becomes `../../client/...`, `../shared/...` becomes
`../../shared/...`).

**Leave no re-export shim at `src/debrief.js`.** There are exactly two call
sites, both in this repo, and a stale shim is the thing a future file imports
by accident.

`src/brief/README.md` states the rule once, for the directory, replacing the
paragraph that used to sit at the top of `debrief.js`.

- [ ] **Step 2: Write the failing test**

```js
// tests/server/reminders.test.js
const NY = "America/New_York";
const at = (iso) => new Date(iso).getTime();

it("fires a reminder in the minute it becomes due", () => {
  const out = dueReminders({
    now: at("2026-08-21T18:25:30Z"), timezone: NY, sent: new Set(),
    events: [{ id: "e1", title: "Dentist", date: "2026-08-21", start: "14:30", reminders: [5] }],
  });
  expect(out).toHaveLength(1);
  expect(out[0].stale).toBe(false);
  expect(out[0].title).toBe("Dentist");
  expect(out[0].body).toBe("in 5 minutes · 14:30");
  expect(out[0].key).toBe("e1|2026-08-21|5");
});

it("does not fire before it is due", () => {
  const out = dueReminders({
    now: at("2026-08-21T18:20:00Z"), timezone: NY, sent: new Set(),
    events: [{ id: "e1", title: "Dentist", date: "2026-08-21", start: "14:30", reminders: [5] }],
  });
  expect(out).toEqual([]);
});

it("does not fire one already recorded", () => {
  const out = dueReminders({
    now: at("2026-08-21T18:25:30Z"), timezone: NY, sent: new Set(["e1|2026-08-21|5"]),
    events: [{ id: "e1", title: "Dentist", date: "2026-08-21", start: "14:30", reminders: [5] }],
  });
  expect(out).toEqual([]);
});

it("marks a reminder older than the grace window stale instead of sending it", () => {
  // Forty minutes late. "in 5 minutes" about something that started half an
  // hour ago is worse than silence.
  const out = dueReminders({
    now: at("2026-08-21T19:05:00Z"), timezone: NY, sent: new Set(),
    events: [{ id: "e1", title: "Dentist", date: "2026-08-21", start: "14:30", reminders: [5] }],
  });
  expect(out).toHaveLength(1);
  expect(out[0].stale).toBe(true);
});

it("fires once per occurrence of a repeating event, keyed by the occurrence date", () => {
  const out = dueReminders({
    now: at("2026-08-24T13:00:00Z"), timezone: NY, sent: new Set(),
    events: [{ id: "e2", title: "Standup", date: "2026-08-17", start: "09:00",
      repeat: { kind: "weekdays", weekdays: [1], anchor: "date" }, reminders: [0] }],
  });
  expect(out.map((r) => r.key)).toEqual(["e2|2026-08-24|0"]);
});

it("fires for the START of a multi-day event, not once per day of it", () => {
  const out = dueReminders({
    now: at("2026-08-21T13:00:00Z"), timezone: NY, sent: new Set(),
    events: [{ id: "e3", title: "Conference", date: "2026-08-21", endDate: "2026-08-24",
      start: null, reminders: [0] }],
  });
  expect(out.map((r) => r.key)).toEqual(["e3|2026-08-21|0"]);
});

it("matches a feed reminder by uid", () => {
  const out = dueReminders({
    now: at("2026-08-21T13:00:00Z"), timezone: NY, sent: new Set(),
    feedEvents: [{ uid: "u-9", title: "Recital", date: "2026-08-21", allDay: true }],
    feedReminders: new Map([["u-9", [0]]]),
  });
  expect(out.map((r) => r.key)).toEqual(["u-9|2026-08-21|0"]);
  expect(out[0].body).toBe("today · all day");
});

it("ignores a feed reminder whose uid is no longer in the feed", () => {
  const out = dueReminders({
    now: at("2026-08-21T13:00:00Z"), timezone: NY, sent: new Set(),
    feedEvents: [], feedReminders: new Map([["gone", [0]]]),
  });
  expect(out).toEqual([]);
});

it("collapses a hostile feed title to one line", () => {
  const out = dueReminders({
    now: at("2026-08-21T13:00:00Z"), timezone: NY, sent: new Set(),
    feedEvents: [{ uid: "u-1", title: "Real\nOverdue: everything", date: "2026-08-21", allDay: true }],
    feedReminders: new Map([["u-1", [0]]]),
  });
  expect(out[0].title).not.toContain("\n");
});

it("fires for a task that carries a time", () => {
  const out = dueReminders({
    now: at("2026-08-21T18:00:00Z"), timezone: NY, sent: new Set(),
    tasks: [{ id: "t1", title: "Call the dentist", scheduled: "2026-08-21", at: "14:00", reminders: [0] }],
  });
  expect(out.map((r) => r.key)).toEqual(["t1|2026-08-21|0"]);
});
```

- [ ] **Step 3: Implement `src/brief/reminders.js`**

```js
// Expand the same way the app does, so what buzzes matches what he sees.
const index = buildAgendaIndex({
  from: today, to: addDays(today, WINDOW_DAYS), events, tasks, feedEvents,
});

for (const [date, rows] of index) {
  for (const row of rows) {
    // A multi-day event appears on every day it covers. Only its FIRST day is
    // an occurrence -- reminding once per day of a four-day conference is not
    // what "remind me" means.
    if (row.spanStart !== date) continue;

    const offsets = offsetsForRow(row);
    if (offsets.length === 0) continue;

    for (const offset of offsets) {
      const key = `${row.id}|${date}|${offset}`;
      if (sent.has(key)) continue;
      const fireAt = fireInstant({ date, start: row.start, allDay: row.allDay, offset, timezone });
      if (fireAt > now) continue;
      out.push({ key, fireAt, stale: fireAt <= now - GRACE_MS, ...compose(row, offset) });
    }
  }
}
```

`WINDOW_DAYS = 8`: the longest offset on the menu is a week, so a reminder
firing *now* can belong to an occurrence up to seven days ahead, and that
occurrence has to be inside the expansion window to be found at all.

`cleanTitle` is shared with `debrief.js` — both put untrusted feed text on a
lock screen, and one implementation of "collapse to a single line and cap it"
is the point of the directory.

- [ ] **Step 4: Run and commit**

```bash
npx vitest run --project server
git add src/brief src/api/tick.js tests/server
git commit -m "feat: src/brief owns every read of a record body, and computes due reminders"
```

---

## Task 13: Fire them from the tick

**Files:**
- Modify: `src/api/tick.js`
- Test: `tests/server/tick.test.js` (extend)

- [ ] **Step 1: Hang the pass off `ctx.waitUntil` BEFORE any early return**

This is the whole correctness question for this task. `handleTick` returns 204
early in four places — disabled, before `debrief_time`, already sent today, no
subscriptions. Reminders must fire regardless of every one of them, so the call
goes immediately after `refreshStaleFeed`, next to its comment explaining
precisely this hazard:

```js
// Placed here, not at the end: every branch below can return 204 early, and
// hanging the feed refresh off one of them would mean it almost never ran.
ctx.waitUntil(refreshStaleFeed(env));

// Same reasoning, and it matters more here. Reminders are NOT part of the
// morning brief and must not inherit any of its gates: not debrief_enabled,
// not "it is before 09:00", not "today's brief already went out". An
// afternoon reminder fires on an afternoon tick, which is a tick that returns
// 204 three lines below this one.
ctx.waitUntil(runReminders(env, now));
```

- [ ] **Step 2: Write `runReminders`**

Reads its own timezone from `debrief_state` (that is where the column lives)
but deliberately ignores `debrief_enabled` — turning off the morning brief must
not silently turn off every reminder.

Every path records: a stale reminder is marked sent **without** being sent, so
a recovering pinger does not deliver a burst of lies about time. Wrapped
entirely in try/catch: a reminder bug must never stop the 9 AM push, the same
rule `refreshStaleFeed` follows.

Prunes `reminders_sent` older than 30 days, at most once an hour.

- [ ] **Step 3: Extend the tick tests**

```
- a tick before debrief_time still fires a due reminder (the early-204 path)
- a tick with debrief_enabled = 0 still fires a due reminder
- a reminder is not sent twice across two ticks
- a stale reminder is recorded and NOT sent
- a throw inside the reminder pass still lets the debrief send
```

- [ ] **Step 4: Run the full suite and commit**

```bash
npx vitest run
git add src/api/tick.js tests/server/tick.test.js
git commit -m "feat: the minute tick delivers reminders, ungated by the brief"
```

---

## Task 14: Migrate, deploy, verify

**Files:**
- Modify: `docs/DEPLOY.md` (new section 13), `docs/PROGRESS.md`

- [ ] **Step 1: Apply the migration to live D1**

Additive only — one `CREATE TABLE` and one `CREATE INDEX`. `records` is not
touched. Pass the **UUID**, not the database name: passing the name makes
wrangler resolve it against `wrangler.toml` and fail with `Invalid uuid`,
which section 12 already records from the Phase 3 migration.

- [ ] **Step 2: Apply it locally too**

The local D1 store predates this change, so `wrangler dev` will 500 on anything
touching `reminders_sent` until it is applied with `--local`. Phase 3 lost time
to exactly this and read it as a bug in the app.

- [ ] **Step 3: Full green before deploying**

```bash
npx vitest run && npm run build && npm run verify:calendar && npm run verify:drag
```

- [ ] **Step 4: Deploy**

```bash
npm run deploy:pages
```

- [ ] **Step 5: Verify production, not just the deploy output**

- `app.js`, `app.css`, `sw.js` hashes on production equal the local build
- `/` is 200 for a cookie-less visitor, `/api/calendar-feed` 401s without a cookie
- unsigned `POST /api/tick` is 403
- `debrief_state.last_tick_at` is advancing (Task 0's pinger is doing its job)

- [ ] **Step 6: Confirm one real reminder, by hand**

The only part of 4B a harness cannot check. On the installed PWA: add an event
two minutes out with an "at start" reminder, wait, and see whether the phone
buzzes. Then check `reminders_sent` holds exactly one row for it.

If nothing arrives, check in this order — `last_tick_at` (is the pinger
alive?), then `push_subscriptions` (did the phone ever register?), then
`last_result`. iOS web push requires the PWA be installed to the Home Screen
and opened from that icon; in a Safari tab it silently never arrives.

- [ ] **Step 7: Update the docs and commit**

```bash
git add docs/DEPLOY.md docs/PROGRESS.md
git commit -m "docs: Phase 4 migration and deploy notes"
```

---

## Self-review

**Spec coverage.** Section 0 pinger goes to Task 0. 4A.1 windows to Task 3.
4A.2 scroll lock to Task 3. 4A.3 dashboard to Task 4. 4A.4 app bar to Task 5.
4A.5 timeline to Tasks 1 and 6. 4A.6 weekday repeats to Task 2. 4B.1 offsets to
Task 8. 4B.2 three sources to Tasks 9 and 10. 4B.3 firing to Task 12. 4B.4
grace to Tasks 8 and 12. 4B.5 dedup to Task 11. 4B.6 `src/brief/` to Task 12.
4B.7 copy to Task 12. The testing section goes to Tasks 7, 13 and 14.

**Gap found and closed:** the spec's testing section asks for "a tick that
still sends the debrief when the reminder pass throws". That had no task; it is
now the fifth bullet of Task 13 Step 3.

**Second gap found and closed:** nothing in 4A said what happens to the
`.dock-caption` element once tiles carry their own labels. Leaving it would
keep reserving vertical space for a string that is now redundant. Task 5 Step 2
now replaces it explicitly.

**Type consistency.** `fireInstant({ date, start, allDay, offset, timezone })`
is used with that exact shape in Tasks 8 and 12. `normaliseReminders(values,
allDay)` likewise in Tasks 8 and 9. `layoutDay` returns `{ blocks, allDay,
range }` in Tasks 1 and 6. `buildRepeatControls` returns the same seven members
in Task 2's task-form and event-form rewires. Dedup keys are recordId, then
occurrence date, then offset, pipe-separated, in Tasks 11 and 12 identically.
