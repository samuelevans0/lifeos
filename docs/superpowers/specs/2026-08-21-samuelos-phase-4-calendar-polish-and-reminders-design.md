# SamuelOS Phase 4 — Calendar polish and reminders

**Date:** 2026-08-21
**Status:** approved by the owner 2026-08-21
**Predecessor:** `2026-08-20-samuelos-phase-3-calendar-design.md`

Phase 3 shipped the Calendar. This phase is the owner's feedback on it, plus
the one feature it turned out to be missing: reminders. Eight items, split
into two parts that share nothing but a codebase.

- **4A — the UI pass.** Six changes to how the app looks and behaves on a
  phone. No schema, no server, no new record types.
- **4B — reminders.** Per-item, opt-in, delivered by the minute tick. New
  data on three record types, a new table, a new server module.

They ship in that order. 4A depends on nothing. 4B is inert until the cron
pinger is live, which is an ops step (§0) that must happen first.

---

## 0. The blocker: the cron pinger

`docs/DEPLOY.md` §6 has never been done. The pinger Worker is not deployed,
so `POST /api/tick` has never fired in production. That means:

- the 9 AM brief has never been delivered;
- the subscribed calendar only refreshes when the app is opened;
- **and every reminder in 4B would silently never fire.**

The Cloudflare API token on this machine has no Workers scope (verified
2026-08-21: `GET /accounts/:id/workers/scripts` → `Authentication error`), so
the token cannot deploy it. The owner chose `wrangler login` — an interactive
OAuth grant he performs once — after which the deploy, the two variables and
the cron trigger are all scriptable.

**Acceptance:** `debrief_state.last_tick_at` in live D1 advances within two
minutes of the cron being attached. Reading that column is the only proof
that matters; a Worker with code pasted in and no cron trigger attached looks
completely healthy and never runs.

---

## 4A. The UI pass

### 4A.1 The apps become windows

Today `.calendar-overlay` is a full-page scroll container with a 94%-opaque
backdrop, and the panel sits at the top of it. That is a page, not a window.

- Overlay: `position: fixed; inset: 0; display: grid; place-items: center;`
  backdrop `rgba(0, 0, 0, 0.55)` with `backdrop-filter: blur(10px)`.
- Panel: `max-height: 88dvh`, `width: min(46rem, 100%)`, its own internal
  scroll region beneath a pinned header, `overscroll-behavior: contain`.
- **Click on the backdrop closes.** The handler fires only when the click
  target *is* the overlay element, never a descendant — otherwise a click
  that starts inside the panel and drifts out closes the app mid-edit.
- Escape already closes. Unchanged.

Settings gets the same geometry. It is already centred with a translucent
scrim, but it has no click-outside and it goes edge-to-edge on mobile.

Both are still full-bleed below 480px, where a centred window with margins
wastes the only screen space there is.

### 4A.2 No page scrolling behind an open app

While any overlay is mounted: `overflow: hidden` on `body`, and
`overscroll-behavior: contain` on the panel's scroller so a flick at the end
of a list does not chain through to the page underneath.

The lock is applied in `client/main.js`, where overlays are already opened
and closed through one function (`syncOverlaysWithHash`). Counted, not
boolean: two overlays can be open across a single hash change, and a naive
"remove the class on close" leaves the page locked or unlocked at the wrong
moment.

### 4A.3 Dashboard: Calendar first on mobile, and no dead space

- `.card[data-card="calendar"] { order: -1 }` inside the mobile media query.
  `data-card` is already set by `renderShell`, so no JS changes.
- **Delete `.card { min-height: 60vh }`.** That one rule is the entire cause
  of the empty space below the scheduled items: every card is forced to 60%
  of the viewport whether it holds twelve rows or two.

### 4A.4 The app bar

- **`border-top: 2px solid var(--ink)` becomes a hairline in `--line`.**
  `--ink` is `#d6dbd2` — near-white on a near-black app. That is the "weird
  white line," and it is on every platform, not just mobile.
- Mobile: a real tab bar. Fixed to the bottom, five equal columns across the
  full width, 44px minimum touch targets, safe-area inset respected.
- The two-letter mono marks stay (owner's choice) — tracked uppercase mono is
  already the app's language, used by every card header. What changes is the
  layout: each mark gets its **label sitting permanently underneath it**,
  replacing the `.dock-caption` row that currently reserves 0.9rem of height
  to say nothing most of the time.
- The active app's tile is marked. Pending tiles stay dim and stay clickable
  — they are not `disabled`, for the reason Phase 1 recorded: a disabled
  button that never says why is indistinguishable from a broken one.
- Because the bar is fixed on mobile, the scroll container is padded by its
  height so the last card is never trapped underneath it.

### 4A.5 The Today timeline, and it is the default view

The month grid cannot show that there is a four-hour gap between 10:00 and
14:00. A list cannot either. That is what this view is for.

New pure module `client/core/day-timeline.js`:

```
layoutDay(rows, { from, to }) -> { blocks, allDay, range }
```

- Timed rows become blocks with `topMinutes` and `heightMinutes` measured
  from the range start. A zero-length or missing-end event gets a minimum
  height so it is still tappable.
- **Overlapping events split the width.** Blocks are grouped into clusters of
  mutual overlap; within a cluster each block gets a column index and a column
  count. This is the only genuinely fiddly computation in 4A, which is exactly
  why it is a pure function with its own tests rather than something worked
  out inside a renderer.
- All-day rows and tasks are returned separately, for a pinned strip above the
  grid. They have no position on a clock.
- The visible range is derived from the day's content — earliest start minus
  an hour to latest end plus an hour — clamped to a default window so an empty
  day still looks like a day rather than a sliver.

The view itself renders hour gridlines, the blocks, and a "now" line at the
current wall-clock time when the selected day is today, scrolled into view on
open.

**Day / Month is a toggle in the Calendar header, and Day is what opens.**

### 4A.6 Weekday repeats in the event form

The rule engine has supported `{ kind: "weekdays", weekdays: [1, 3] }` since
Phase 1.1, and `client/ui/task-form.js` already has a working, tested weekday
checkbox picker. The event form filters the kind out on purpose — Phase 3's
comment is explicit that shipping a kind without its control is how a
repeating task stops repeating forever.

So the work is to **extract that picker** (and the `monthlyNth` nth+weekday
cluster it sits next to) into something both forms build from, then delete
`EVENT_REPEAT_KINDS`. After this, all six kinds mean the same thing in both
forms, and there is one implementation of each control rather than two.

---

## 4B. Reminders

### 4B.1 Shape

Opt-in per item. Nothing reminds by default, and there is no blanket
"remind me about everything" setting — the owner asked for the toggle to be
his choice per event.

On a **timed** event or task body:

```json
{ "reminders": [0, 5] }
```

Minutes before the start. `0` means at the start. The menu offers **at start ·
5 · 10 · 15 · 30 min · 1 hr · 2 hr · 1 day · 2 days · 1 week**, multi-select,
so "a week before *and* right as it starts" is expressible.

On an **all-day** event, minutes-before is meaningless, so the same field
carries whole **days** and the menu is **on the day · 1 day · 2 days · 1 week
before**, every one of them firing at 09:00 local.

The unit is decided by the item, not by the number: if the occurrence has a
start time the value is minutes, otherwise it is days. There is no sign
convention and no second field. (A negative-means-days encoding was
considered and rejected outright: `-0 === 0` in JavaScript, so "on the day"
and "at start" would have been the same stored value — a bug that would have
survived every test written against the numbers rather than the behaviour.)

### 4B.2 The three sources

| Source | Where the opt-in lives | How the server finds it |
|---|---|---|
| Own events | `reminders` on the event body | `records` where `type = 'event'` |
| Subscribed feed | new record type `feed_reminder`, body `{ uid, reminders }` | matched by `uid` against `calendar_feeds.events_json` |
| Tasks | `reminders` on the task body, plus a new optional `at` time | `records` where `type = 'task'` |

Feed events are read-only and re-fetched wholesale, so they cannot carry a
toggle in their own body. A bell control on the agenda row writes a small
`feed_reminder` record instead, keyed by the event's iCalendar `UID`. It
syncs like any other record. A `feed_reminder` whose `uid` no longer appears
in the feed is inert, not an error — the owner may have unsubscribed and
resubscribed, and deleting his opt-ins on his behalf would be worse.

**Tasks gain an optional `at` time** (owner-approved scope growth). A task
with `scheduled: "2026-08-25"` and `at: "14:00"` behaves exactly like a timed
event for reminder purposes, which is what makes "at the time of" possible
for a task at all. It is useful independently — "call the dentist at 14:00"
— and it feeds the existing sort so a timed task sorts among the day's timed
items rather than always to the top.

`at` attaches to **whichever date the task already shows on**: `due` if it has
one, otherwise `scheduled`. That is the rule `buildAgendaIndex` already
applies when placing a task on the calendar ("due beats scheduled: a deadline
is the date that matters"), and a task must not be able to appear at 14:00 on
one surface and midnight on another.

### 4B.3 How they fire

`POST /api/tick` already runs every minute and already has everything it
needs: the D1 binding, the push subscriptions, and VAPID. Each tick, after
the existing debrief decision:

1. Load own events, tasks, `feed_reminder` records, and the stored feed.
2. Expand `today` through `today + 8 days` via `buildAgendaIndex` — the same
   function the Calendar app and the dashboard card use, so what buzzes
   matches what he sees when he opens the app, including repeat expansion and
   multi-day spans. The window is eight days wide because the longest offset
   in the menu is a week: a reminder firing *now* belongs to an occurrence up
   to seven days ahead, and that occurrence has to be inside the window to be
   found at all. Nothing before today is expanded — a reminder whose instant
   has already passed is handled by the grace window, not by looking backwards.
3. For each occurrence carrying reminders, compute the fire instant:
   `zonedToUtc(occurrenceDate, startTime, timezone) - offsetMinutes * 60000`.
   `zonedToUtc` already resolves DST gaps and ambiguities correctly — that
   was Phase 3's hardest bug and it is not being reimplemented here.
4. Send any whose instant falls in `(now - GRACE, now]` and which is not
   already recorded.
5. Record it.

### 4B.4 The grace window — the important call

`GRACE = 10 minutes`.

If the pinger is down for forty minutes, a "5 minutes before" reminder
arriving forty-five minutes late is **worse than no reminder**: it says
something is about to start that in fact started half an hour ago.

Anything older than the grace window is recorded as sent **without being
sent**, so a recovering pinger does not fire a burst of stale notifications.
This is a deliberate loss of a reminder in exchange for never lying about
time — the same reasoning as `src/api/tick.js`'s existing decision not to
retry the whole debrief forever.

### 4B.5 Dedup

New table:

```sql
CREATE TABLE reminders_sent (
  key        TEXT PRIMARY KEY,   -- <recordId>|<occurrenceDate>|<offset>
  sent_at    INTEGER NOT NULL,
  fire_at    INTEGER NOT NULL
);
```

Without it a repeating event re-fires every minute for the length of the
grace window. The composite key is a single TEXT primary key rather than
three columns, because every access is an exact-match lookup and never a
range scan over any one part.

Rows are pruned on a tick when `fire_at` is more than 30 days old. An
unbounded dedup table on a database that also holds the owner's records is
the kind of thing that is fine for a year and then is not.

### 4B.6 The record-body rule

`src/debrief.js` opens with a rule: it is the only server-side code permitted
to read inside `records.body`, which is what keeps a future end-to-end
encryption retrofit cheap. Reminders need exactly the same access.

Rather than quietly adding a second exception — which is how a rule with one
documented exception becomes a rule with four undocumented ones — both move
under `src/brief/`:

```
src/brief/debrief.js     the 9 AM composition (moved, unchanged)
src/brief/reminders.js   new
src/brief/README.md      the rule, stated once, for the directory
```

The rule becomes "exactly one directory," and that directory has two files in
it. `src/debrief.js` leaves behind no re-export: there are two call sites,
both in this repo, and a stale shim would be the thing a future file imports
by accident.

### 4B.7 Notification copy

`client/sw.js` renders whatever `{ title, body }` arrives and needs no
change. Reminder pushes read:

```
Standup                       ← title
in 5 minutes · 09:30          ← body
```

At-start reminders say `now · 09:30`. All-day reminders say `today`,
`tomorrow`, `in 2 days`, `in a week`. Location is appended when present.

Feed titles remain untrusted text — whitespace collapsed to one line, length
capped — for the reason Phase 3 recorded when the debrief started carrying
them: a newline in a title fakes extra rows in a notification.

---

## Testing

**Pure functions, tested directly** (the codebase adds no jsdom): `layoutDay`
including the overlap clustering, the reminder offset menus and their
validation, `fireInstant` across a DST spring-forward and autumn fallback,
the grace-window decision, and the dedup key.

**Server tests** under `@cloudflare/vitest-pool-workers`: a tick that fires a
reminder, a tick that does not re-fire it, a tick that suppresses a stale one,
a feed reminder matched by uid, a `feed_reminder` whose uid is absent, and a
tick that still sends the debrief when the reminder pass throws.

**`scripts/verify-calendar.mjs` is extended, not replaced.** It already
operates every control rather than checking one exists, and it caught the one
Phase 3 bug no unit test could. New checks: the backdrop click closes the app,
the page behind does not scroll while it is open, the Day view is what opens,
the timeline places two overlapping events side by side, a weekday repeat
round-trips through the event form, and the Calendar card is first in the
mobile order.

A reminder cannot be verified end-to-end from a browser harness — it needs the
cron, a real push subscription and a real phone. The tick-side behaviour is
covered by server tests; delivery is confirmed once, by hand, against the live
deployment.

---

## Explicitly out of scope

- Snooze, and any interaction on the notification beyond the existing tap-to-open.
- Per-reminder custom text.
- Reminders for habits. The streak is the first card in the app.
- A blanket "remind me about everything in the subscribed calendar" setting.
  Rejected in favour of per-item opt-in, at the owner's request.
- Writing to the subscribed calendar. It is read-only and stays that way.
