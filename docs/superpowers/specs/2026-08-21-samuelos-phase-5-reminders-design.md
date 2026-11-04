# SamuelOS Phase 5 — Reminders

**Date:** 2026-08-21
**Status:** approved by the owner 2026-08-21
**Predecessor:** `2026-08-21-samuelos-phase-4-calendar-polish-and-reminders-design.md`

## Why this exists

Phase 4 gave events and tasks a `reminders` array: offsets that fire a push
before the thing starts. The owner then said what he had actually wanted:

> what i really wanted instead of recurring/time sensitive/due tasks was
> reminders, similar to how i use the reminder's app on my iphone, to remind me
> of tasks that i need to do repeatedly (eg. clean out my downloads folder,
> wash my sleepmask) and also remind me exactly when i need to for certain
> things (eg to turn on the crock pot) [...] **I should be required to check the
> box off for the reminder to dissapear.**

That last sentence is the whole feature. A Phase 4 reminder fires once and is
gone — it is a nudge attached to an appointment. What he wants is an object
with a due moment that **stays until acknowledged**, goes overdue if ignored,
and reschedules itself when ticked.

**The live data settles the scope question.** All 22 of his open tasks are
plain: zero due dates, zero scheduled dates, zero repeats, zero times, zero
reminder offsets. He has never used the dated-task machinery. So reminders do
not sit *alongside* it — they replace it, and nothing needs migrating.

---

## 1. The record

New type `reminder`:

```json
{
  "title": "Wash the sleepmask",
  "notes": "",
  "due": "2026-08-21",
  "at": "18:00",
  "repeat": { "kind": "weeks", "n": 2, "anchor": "date" },
  "alerts": [0, 30],
  "completedAt": null,
  "createdAt": 1750000000000
}
```

- `due` is required. A reminder without a moment is a task.
- `at` is optional. Absent means all-day, which alerts at 09:00 like every
  other all-day thing in this app.
- `repeat` reuses the existing rule vocabulary and engine (`client/core/
  repeat.js`) unchanged. No second recurrence implementation.
- `alerts` reuses Phase 4's offset menus (`client/core/reminders.js`)
  unchanged.
- `completedAt` is the point of the feature.

### 1a. The rename

Events currently carry `reminders: [0, 5]`. With "reminder" now naming an
object, that field becomes **`alerts`** — which is what Apple and Google call
it anyway. Without the rename, "the event's reminders" and "reminders" mean two
different things in the same codebase.

`client/core/reminders.js` keeps its name and its exports: it is the offsets
module, and offsets are what alerts are made of.

---

## 2. Completion, and why nothing else clears a reminder

`completedAt === null` means outstanding. **Only ticking the box sets it.**
Time passing does not. A reminder whose moment has gone and which is not
completed is **overdue**, and stays exactly as visible as it was.

This is the inverse of how tasks behave (a task with a past due date is
overdue and can be ignored indefinitely without complaint) and the inverse of
how Phase 4's alerts behave (fire and forget). It is deliberate and it is the
reason this is a separate object rather than a flag.

---

## 3. Recurrence

**Date-anchored**, at the owner's explicit choice: the next occurrence is
computed from the **due date**, not from when it was ticked. Tick a fortnightly
reminder three days late and the next is still fourteen days from when it was
due.

### 3a. The catch-up rule

Taken literally that breaks on short cycles. A daily reminder ticked five days
late would schedule the next for four days ago — instantly overdue — and the
owner would tick five times to walk it forward through history.

So: advance from `due` by the rule until the result is **strictly after the
later of (due, today)**. The cycle stays pegged to its original schedule (a
fortnightly reminder due on the 1st stays on 1st-and-15th, whenever it is
actually ticked) and a missed run collapses to one next occurrence instead of a
queue of instantly-overdue ones.

Bounded by the same `MAX_STEPS` discipline `expandOwn` already uses, so a
pathological rule cannot spin.

---

## 4. Where a reminder appears

| Surface | What it shows |
|---|---|
| Calendar, pinned strip | **Overdue** reminders, in every view, with checkboxes, above everything else. Does not scroll away and does not clear until ticked. |
| Calendar timeline / agenda | Every reminder on its due day, at its time, like any other row. Ticked ones drop out. |
| 9 AM brief | **Every reminder due today**, plus every overdue one. Not just the overdue ones — the owner asked for the day's reminders in the notification. |
| Push alerts | At each `alerts` offset, and at the due moment. |

**No re-pushing until acknowledged.** Considered and not chosen. It alerts at
its lead times and at due, then goes quiet and stays visible. A notification
that repeats until dismissed is a notification you turn off.

---

## 5. What this removes

Tasks lose every dated field and its controls:

- `due`, `scheduled`, `at`, `repeat`, `alerts`/`reminders` on the record
- the Due / Scheduled / At inputs, the whole repeat cluster and the alert
  picker from the task form
- `sectionTasks`'s five dated buckets — a task list with no dates has
  `overdue`, `dueToday`, `scheduledToday` and `upcoming` all permanently empty
- `completeTask`'s reschedule branch, and `assertRepeatHasAnchorDate`
- task rows in `buildAgendaIndex` — a task has no date, so it is not on a
  calendar
- the task lines in the debrief, replaced by reminder lines

Tasks become what the live data says they already are: a list with projects
and subtasks.

**The repeat controls are NOT deleted** — `client/ui/repeat-controls.js` moves
from the task form to the reminder form. Phase 4 extracted it precisely so two
forms could share it; now the two forms are events and reminders.

---

## 6. Adding one

The `+` sheet gains an **Event | Reminder** segmented control at the top. Same
button, same corner, same sheet. The two forms are siblings: title, notes, a
when, an optional repeat, optional alerts.

---

## 7. Server

`src/brief/reminders.js` already walks occurrences and decides what to send. It
gains the `reminder` type, which differs from an event in one way that matters:
**a reminder also alerts at its due moment**, not only at its offsets, because
the due moment is the thing being announced.

`src/brief/debrief.js` swaps its task sections for reminders: overdue first,
then today's.

`reminders_sent` is unchanged — alerts still dedupe by
`recordId|occurrenceDate|offset`.

---

## Testing

**Pure, tested directly:** the catch-up rule across daily / weekly /
fortnightly / monthly and a missed run; overdue classification at the boundary
minute; reminder rows in `buildAgendaIndex`; the reminder model's validation.

**Server:** the debrief listing today's and overdue reminders; a tick alerting
at due as well as at offsets; a completed reminder alerting for nothing.

**Harness:** the overdue strip appears, survives a view change, and clears only
on tick; the `+` sheet's Event/Reminder toggle builds the right form; a
reminder shows on the timeline at its time; the task form no longer offers any
dated control.

---

## Explicitly out of scope

- Re-pushing until acknowledged (considered, not chosen).
- Sub-reminders, locations, priority, flags.
- Reminders on the subscribed calendar — that feed is read-only and its events
  are not his to complete.
- Un-ticking a completed occurrence of a repeating reminder. Tick is final for
  that occurrence; the next one is already scheduled.
