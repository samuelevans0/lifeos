# SamuelOS Phase 1.1 — Task and Habit UI rework

**Date:** 2026-08-14
**Status:** approved, ready to plan
**Follows:** `2026-08-10-samuelos-phase-1-design.md` (Phase 1, deployed 2026-08-14)

## 1. Why

Phase 1 shipped a working spine and Samuel started using it the day it went
live. First real use produced a specific list of complaints, all of them about
the two cards he actually looks at:

- Task rows are too tall; the list shows ~4 rows where it should show ~10.
- Titles render in `system-ui` (Segoe UI on Windows) and controls are stock
  browser checkboxes. Both read as unstyled defaults.
- Every task section renders even when empty — four consecutive
  "Nothing here." blocks above the first real content.
- Future-scheduled tasks clutter a list meant to be about today.
- No subtasks.
- No way to reorder anything but habits, and that only by mouse.
- The add-task form is seven stacked fields tall.
- Undated tasks are grouped under a "No project" heading.
- Four of the five dock tiles are disabled and explain nothing.

This phase fixes exactly that list. It adds no new dashboard cards and no new
apps — Finances, Calendar, Notes and Email remain Phases 2-5.

## 2. Decisions taken

Each of these was an open question resolved with Samuel before writing this.

| Question | Decision |
|---|---|
| Hide future-scheduled tasks? | Yes. Future **due** tasks stay visible. |
| What is a subtask? | A full task record nested under a parent. |
| Subtasks in dated sections? | No. They render only under their parent. |
| Parent/child completion | Independent; completing a parent completes its children. |
| Repeating parent's subtasks | Reset to unchecked on rollover. |
| Manual order vs date sort | Drag only inside Projects. Dated sections stay date-sorted. |
| Touch drag | **Deferred.** Desktop (HTML5 DnD) now; pointer-events rewrite later. |
| Type direction | One additional self-hosted UI face. |
| Add-form layout | All fields visible, laid out horizontally. |

### 2a. Two contradictions resolved

**Subtasks do not get their own `repeat`.** Samuel chose "full task nested
under a parent" *and* "a repeating parent resets its subtasks to unchecked."
If a subtask also carried its own repeat rule, two mechanisms would fight over
the same checkbox on rollover. The parent's rollover owns subtask state.

**Subtask dates are deliberately decorative.** A subtask may carry `due` and
`scheduled`, rendered as a badge on its nested row, but they never place it in
a dated section. This was Samuel's explicit choice and is recorded here so a
future reader does not "fix" it: an overdue subtask does **not** appear in
Overdue, by design.

**Completion cascades down, never up, and never un-cascades.** Completing a
parent completes its open children. Un-completing a parent does **not**
re-open them — a child completed on its own merits stays completed, and
reversing an accidental parent tick must not silently discard real work.
Completing the last child does not complete the parent.

## 3. Data model

No new record types and no schema migration. The server stays body-opaque
(Phase 1 §2.3a); everything here is a change to the JSON inside `body`.

### 3.1 Task records gain two fields

```
parentId  string | absent   -- the parent task's id. Absent = top-level.
order     number  | absent   -- manual position. Only meaningful in Projects.
```

A subtask is a `task` record like any other. This keeps sync, LWW merge, the
outbox, backup/restore and the existing edit form working unchanged, and it is
why subtasks are not an array inside the parent's `body`: **LWW resolves per
record.** An embedded array would mean editing subtask A on the laptop and
subtask B on the phone silently discards one of them. Separate records merge.

Nesting is **one level**. A task with a `parentId` may not itself have
children; the model rejects it. Enforced in the model, not just the view.

### 3.2 Ordering is fractional, not sequential

`order` is a float. Dropping a row between neighbours with orders `a` and `b`
writes `(a + b) / 2` — **one record changed per drop**.

The alternative, renumbering every task in the project `0..n`, writes N records
per drop. On a local-first synced app that is both outbox churn and a genuine
correctness problem: two devices reordering the same project concurrently would
produce interleaved renumberings that LWW cannot sensibly merge. Fractional
order degrades gracefully instead — both devices' values remain valid, and the
merge is deterministic (`order`, then `id` as tiebreak, matching
`shared/merge.js`'s existing device-id tiebreak discipline).

**Precision fallback:** if the gap between neighbours is smaller than `1e-9`,
renormalize that one project's tasks to integers before inserting. Roughly 50
consecutive drops into the same gap are needed to reach this; the fallback
exists so the failure is impossible rather than merely unlikely.

Projects carry `order` on the same terms. It already exists on the record
(`addProject` sets it) and is currently never read.

## 4. Sectioning

`client/core/sort-tasks.js` is the only place this logic lives, and stays a
pure function.

### 4.1 Evaluation order

Per task, first match wins:

1. `parentId` present → **excluded entirely** from top-level sectioning.
2. `completedAt` present → excluded.
3. `due` in the past → **Overdue**
4. `due` is today → **Due Today**
5. `scheduled` today or earlier → **Scheduled Today** (a past scheduled date
   rolls forward; scheduled dates never go overdue — unchanged from Phase 1)
6. `due` in the future → **Upcoming**
7. `scheduled` in the future → **hidden** (rendered nowhere)
8. otherwise → **Projects**

Rule 6 precedes rule 7 deliberately. A task with both a future due date and a
future scheduled date appears in Upcoming: the deadline is the fact worth
surfacing, and Samuel's "hide scheduled" applies to tasks whose *only* date is
a plan to start.

`scheduled` (the Phase 1 bucket name) is renamed **`upcoming`** and now holds
only future-due tasks. The name change is the point — the old bucket mixed two
different meanings.

### 4.2 Rendering

- **A section with no tasks does not render at all** — no heading, no
  "Nothing here." This is the single biggest visual win in the phase.
- Tasks with no project render bare, above the first project group. There is
  no "No project" heading.
- Project groups render in `order`.
- A **+ New project** button renders once, after the last project group.
- Subtasks render nested under their parent wherever the parent renders,
  indented, with a `2/5` progress count on the parent row.

## 5. Drag and drop

### 5.1 A shared module

Extract `client/ui/dnd.js`. Habits currently wire HTML5 drag events ad hoc
inside `buildRow`; tasks and projects need the same behaviour.

The reason to extract now rather than copy twice: **touch support is deferred,
not cancelled.** When the pointer-events rewrite lands it must change one file,
not three. That is the whole argument for the seam.

Interface:

```
makeSortable(container, { group, onReorder, onDropInto })
```

- `onReorder(movedId, beforeId, afterId)` — `beforeId`/`afterId` are the ids
  of the rows the drop landed between, either being `null` at a list end.
- `onDropInto(movedId, targetGroupId)` — fired instead of `onReorder` when the
  drop lands on a different group (a project). `targetGroupId` is `null` for
  the untagged area above the first project.
- `group` scopes which containers accept each other's rows, so a habit cannot
  be dropped into a project.

**The module never touches the store and never computes an order value.** It
reports where a row landed; the caller derives the fractional order (§3.2) and
persists it. That boundary is what keeps it testable without a DOM and
swappable for the pointer-events implementation later.

### 5.2 What is draggable

| Draggable | Where it can go |
|---|---|
| Task in a project | Reorder within that project; drop onto another project group to reassign |
| Untagged task | Reorder among untagged; drop onto a project to assign |
| Project group | Reorder among projects |
| Habit | Reorder among habits (existing behaviour, moved onto the shared module) |
| Subtask | Reorder among its siblings, within its parent. Cannot be dragged out of its parent or onto a project. |

Dragging is **not** enabled in Overdue, Due Today, Scheduled Today or Upcoming.
Those are date-sorted and a manual order would fight the sort on every date
edit.

### 5.3 Deferred

Touch. HTML5 drag-and-drop has no touch equivalent, so on the iPhone nothing
is draggable — including habits, which is already true today. This is a known,
accepted gap for this phase.

## 6. Add-task form

Collapsed, the control is a single empty textbox styled like a row. Clicking it
expands to three rows:

```
Title                             (text, autofocused)
Due | Scheduled | Repeat          (one horizontal row)
Notes                             (textarea, 2 rows)
[Add]                    [Cancel]
```

**No project field.** Assignment happens by dragging. This removes both the
project `<select>` and the "New project (optional)" text input from the form —
the latter's job moves to the + New project button in §4.2.

The edit form keeps the same layout. `buildTaskForm` remains one shared builder
for add and edit, as in Phase 1.

`repeatFormValues` / `repeatFromFormValues` and their validation
(`RepeatValidationError`, the empty-weekdays guard, the
"repeating task needs a due or scheduled date" guard) are unchanged — they are
pure functions the form calls, and this is a layout change.

## 7. Visual

Phase 1's design language holds: Console tokens, mono for data, and the
greeting as the one place boldness is spent. Nothing here competes with it.

### 7.1 Type

One additional self-hosted face for UI text — row titles, labels, buttons.
Same rules as the greeting's Space Grotesk: **self-hosted, no CDN, no Google
Fonts URL** (a cross-origin font request is blocked by this app's CSP and
would silently fall back). Subset to Latin, `woff2`, target ≤25KB.

Mono continues to carry dates, streak counts, section labels and badges. Space
Grotesk stays reserved for the greeting alone — the face must not become the
app's general UI font, or the greeting stops being the signature element.

The face must not be a convergent AI-default (no Poppins, no Inter as identity).

### 7.2 Controls

- Checkboxes drawn in CSS, replacing the browser default, on both cards.
- Row height roughly halves, driven mainly by §7.3.
- All styling via classes in `public/app.css` and CSSOM property assignment.
  The CSP forbids `style="..."` attributes and inline handlers; user text goes
  in via `textContent`, never `innerHTML`. Unchanged from Phase 1.

### 7.3 Row chrome

The stacked EDIT/DELETE column is what makes task rows ~90px tall, and the
same pattern was added to habits (EDIT/ARCHIVE) during the final fix wave.
Both collapse to a single overflow control opening a small menu.

This also resolves the 390px mobile cramping recorded in Phase 1's fix wave:
the quantity-habit row's badge, streak text and 30-day grid were being squeezed
by that actions column.

## 8. Dock

The four disabled tiles (NT, CA, TM, TR) currently render `disabled` and do
nothing when clicked, explaining nothing.

Concretely: each stays visually dim but becomes **clickable**, and clicking it
renders a single line beneath the dock naming what it will be and which phase
builds it — e.g. `Calendar — Phase 3`. The line clears on the next click
elsewhere. Each tile also carries a matching `title` and `aria-label`.

A disabled control that never says why is indistinguishable from a broken one;
this is the minimum that makes the difference legible.

The dock's structure is unchanged: five slots, Settings live, per Phase 1 §3.1.

## 9. Testing

Follows Phase 1's convention exactly — pure exported decision functions under
vitest, no jsdom, screenshots for anything that only exists as pixels.

**Unit (client project):**
- `sortTasks`: every rule in §4.1, including the both-dates case (rule 6 before
  rule 7), subtask exclusion, and empty-section detection.
- Fractional order: midpoint insert, insert at both ends, and the `1e-9`
  renormalization fallback.
- Subtask model: one-level enforcement, parent completion cascading to
  children, repeating-parent rollover resetting children to unchecked.
- `dnd.js`'s order computation, separately from any DOM.

**Screenshot:** desktop and 390px mobile, seeded with a project containing
subtasks, an empty section that must not render, and the collapsed and expanded
add form. The mobile capture is mandatory — Phase 1 shipped its entire build
without once looking at its own phone layout.

**Regression:** the full existing suite (358 tests) stays green. The sectioning
rename (`scheduled` → `upcoming`) touches existing tests; those are updates,
not deletions, and each must still assert the same underlying behaviour.

## 10. Consequences accepted

- **An overdue subtask is invisible** unless its parent is on screen. Samuel's
  explicit choice (§2a).
- **Nothing is draggable on the iPhone**, including habits. Deferred, not
  cancelled (§5.3).
- **Subtask dates do not drive anything.** They are badges (§2a).
- **A task with both a future due and a future scheduled date shows in
  Upcoming**, so "hide scheduled" is not absolute (§4.1).
- **One more font file** on first load, ~25KB, cached by the service worker
  thereafter.

## 11. Out of scope

Finances, Calendar, Notes, Email and the cubing timer (Phases 2-6). Touch
drag-and-drop. Any change to auth, sync, the record schema on the server, push,
or backup/restore.
