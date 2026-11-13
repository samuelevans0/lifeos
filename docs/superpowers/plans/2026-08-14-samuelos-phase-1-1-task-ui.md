# SamuelOS Phase 1.1 — Task and Habit UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rework the Tasks and Habits cards from Samuel's first-real-use feedback — denser rows, real type and controls, conditional sections, hidden future-scheduled tasks, subtasks, drag-to-reorder, a short add form, and dock tiles that explain themselves.

**Architecture:** No server changes and no schema migration — every data change is a new field inside the record `body`, which the server treats as opaque. Two oversized view files split along their existing model/view seam first, so every later task edits a focused file. Drag-and-drop is extracted into one module reporting *where a row landed*, never computing order or touching the store, so the deferred touch rewrite changes one file.

**Tech Stack:** Vanilla ES modules, esbuild → `public/app.js`, IndexedDB, vitest (two projects: `server` on the Workers pool, `client` on node + fake-indexeddb). No framework, no jsdom.

## Global Constraints

Every task's requirements implicitly include this section.

- **Never add AI co-author trailers to commits.** No `Co-Authored-By` lines, ever.
- **Do not deploy.** No `wrangler pages deploy`, `d1 create`, `secret put`, or any Cloudflare API command. The app is live; redeploying is Samuel's call.
- **CSP is `default-src 'self'` with no `unsafe-inline`.** No `style="..."` attributes, no `onclick`/`onchange` attributes, no inline `<script>`. Styling via classes in `public/app.css` plus individual CSSOM property assignment; every handler via `addEventListener`.
- **User text goes in via `textContent`, never `innerHTML`.**
- **Civil dates are `YYYY-MM-DD` strings.** `client/core/civil.js` is the ONLY module permitted to touch `Date`. Never call `new Date()` inside a model; the caller passes `today`.
- **The server never reads inside a record `body`.** Sole exception: `src/debrief.js`. No task here touches server code.
- **Fonts are self-hosted.** No CDN link, no Google Fonts URL — a cross-origin font request is blocked by this app's CSP and silently falls back.
- **Run `npx vitest run` before every commit.** The suite is at **358 passing** and must never go down.
- **Report real commit SHAs**, never placeholders.
- **Escalate rather than guess.** If a step contradicts the code you find, stop and report it.

**Spec:** `docs/superpowers/specs/2026-08-14-samuelos-phase-1-1-task-ui-design.md`

---

## File Structure

**Created:**
| File | Responsibility |
|---|---|
| `client/core/tasks-model.js` | Task record CRUD, repeat validation, completion, subtask rules |
| `client/core/habits-model.js` | Habit record CRUD, entries, pauses, archive |
| `client/core/order.js` | Fractional ordering arithmetic. Pure, no DOM, no store |
| `client/ui/task-form.js` | The shared add/edit form builder and its repeat-field helpers |
| `client/ui/dnd.js` | Drag-and-drop wiring. Reports drops; never computes order |
| `public/fonts/ui.woff2` | Self-hosted UI face |

**Modified:**
| File | Change |
|---|---|
| `client/ui/tasks.js` | Reduced to the view: sections, rows, subtasks, mount |
| `client/ui/habits.js` | Reduced to the view |
| `client/core/sort-tasks.js` | New sectioning rules |
| `client/main.js` | Import paths after the split; dock tile affordance |
| `client/ui/shell.js` | Dock renders clickable dim tiles + a caption line |
| `public/app.css` | Font face, custom checkboxes, row chrome, nesting, drag states |

---

### Task 1: Split the two oversized view files

`client/ui/tasks.js` is 764 lines and `client/ui/habits.js` is 626, each holding a model and a view separated only by a comment banner. Every later task in this plan edits one side or the other. Split first so they can be held in context.

**This task changes no behaviour.** It is a pure move. The 358-test suite is the proof.

**Files:**
- Create: `client/core/tasks-model.js`, `client/core/habits-model.js`, `client/ui/task-form.js`
- Modify: `client/ui/tasks.js`, `client/ui/habits.js`, `client/main.js`
- Modify: `tests/client/tasks-model.test.js`, `tests/client/habits-model.test.js` (import paths only)

**Interfaces:**
- Produces: `client/core/tasks-model.js` exports `createTasksModel(store)`, `completeTask(store, task, today)`, `RepeatValidationError`
- Produces: `client/core/habits-model.js` exports `createHabitsModel(store)`, `currentToday(now)`
- Produces: `client/ui/task-form.js` exports `buildTaskForm({ model, initial, projects, submitLabel, onDone, onCancel })`, `repeatFormValues(repeat)`, `repeatFromFormValues(values)`, `REPEAT_KINDS`
- Produces: `client/ui/tasks.js` exports `mountTasks(el, model)` only
- Produces: `client/ui/habits.js` exports `mountHabits(el, model)` only

- [ ] **Step 1: Move the model half of tasks.js**

Cut lines 1–199 of `client/ui/tasks.js` (through the end of `createTasksModel`, stopping at the `// ---` banner) into `client/core/tasks-model.js`. Keep every comment verbatim — they carry review findings.

- [ ] **Step 2: Move the form half of tasks.js**

Cut the form section (from `const DAY_BOUNDARY` through the end of `buildTaskForm`) into `client/ui/task-form.js`. It imports `RepeatValidationError` from `../core/tasks-model.js`.

- [ ] **Step 3: Move the model half of habits.js**

Cut lines 1–284 of `client/ui/habits.js` into `client/core/habits-model.js`.

- [ ] **Step 4: Fix every import**

`client/main.js` currently does:

```js
import { createHabitsModel, mountHabits } from "./ui/habits.js";
import { createTasksModel, mountTasks } from "./ui/tasks.js";
```

becomes:

```js
import { createHabitsModel } from "./core/habits-model.js";
import { mountHabits } from "./ui/habits.js";
import { createTasksModel } from "./core/tasks-model.js";
import { mountTasks } from "./ui/tasks.js";
```

Update `tests/client/tasks-model.test.js` and `tests/client/habits-model.test.js` import paths to match. Do NOT change a single assertion.

- [ ] **Step 5: Verify nothing moved but the code**

Run: `npx vitest run`
Expected: **358 passed**. Any failure means the move changed behaviour — fix the move, not the test.

Run: `npm run build`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "refactor: split tasks and habits into model, form and view modules"
```

---

### Task 2: Self-hosted UI face and custom checkboxes

**Files:**
- Create: `public/fonts/ui.woff2`
- Modify: `public/app.css`

**Interfaces:**
- Produces: CSS custom property `--sans` repointed at the self-hosted face; classes `.check` (custom checkbox) available to Tasks and Habits.

> **Blocking check before starting:** this task needs a font binary committed to the repo. Confirm the face and the acquisition source with Samuel before downloading anything. The spec requires it be self-hosted, subset to Latin, `woff2`, ≤25KB, and **not** a convergent AI-default (no Inter, no Poppins, no Montserrat). Space Grotesk stays reserved for the greeting and must not be reused here.

- [ ] **Step 1: Add the face and repoint `--sans`**

```css
@font-face {
  font-family: "SamuelOS UI";
  src: url("/fonts/ui.woff2") format("woff2");
  font-weight: 400 600;
  font-display: swap;
}
```

Then in `:root`, replace the existing `--sans` line:

```css
--sans: "SamuelOS UI", system-ui, -apple-system, "Segoe UI", sans-serif;
```

`font-display: swap` here, not `block` as the greeting uses: body text must never be invisible while a font loads.

- [ ] **Step 2: Draw the checkbox**

Replaces the browser default on both cards. `appearance: none` plus a drawn checkmark:

```css
.check {
  appearance: none;
  width: 1.05rem; height: 1.05rem;
  border: 1px solid var(--line);
  border-radius: 0.25rem;
  background: transparent;
  cursor: pointer;
  display: grid; place-content: center;
  flex: none;
}
.check:hover { border-color: var(--accent); }
.check:checked { background: var(--accent); border-color: var(--accent); }
.check:checked::after {
  content: "";
  width: 0.3rem; height: 0.55rem;
  border: solid var(--bg);
  border-width: 0 2px 2px 0;
  transform: translateY(-1px) rotate(45deg);
}
.check:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
```

- [ ] **Step 3: Apply the class**

In `client/ui/tasks.js` and `client/ui/habits.js`, every `input type="checkbox"` gets `className = "check"`. Search both files for `type = "checkbox"` and confirm you caught all of them.

- [ ] **Step 4: Verify**

Run: `npx vitest run` → 358 passed (this task is CSS plus a class name; nothing should move).
Run: `npm run build` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: self-hosted UI face and custom checkboxes"
```

---

### Task 3: Collapse the stacked action buttons into one overflow control

The EDIT/DELETE column on tasks and EDIT/ARCHIVE on habits is what makes rows ~90px tall, and it is what squeezes the quantity-habit row at 390px.

**Files:**
- Modify: `client/ui/tasks.js` (`buildRow`), `client/ui/habits.js` (`buildRow`), `public/app.css`

**Interfaces:**
- Produces: `.row-menu` markup pattern — a `⋯` button plus a `<ul class="row-menu-items">` toggled by the `hidden` property.

- [ ] **Step 1: Replace the task row's two buttons**

In `client/ui/tasks.js`'s `buildRow`, delete the `EDIT` and `DELETE` buttons and their container. Add:

```js
const menuWrap = document.createElement("div");
menuWrap.className = "row-menu";

const menuButton = document.createElement("button");
menuButton.type = "button";
menuButton.className = "row-menu-button";
menuButton.textContent = "⋯";           // MIDLINE HORIZONTAL ELLIPSIS
menuButton.setAttribute("aria-label", `Actions for ${task.title}`);
menuButton.setAttribute("aria-expanded", "false");

const menu = document.createElement("ul");
menu.className = "row-menu-items";
menu.hidden = true;

function addItem(label, onClick) {
  const li = document.createElement("li");
  const b = document.createElement("button");
  b.type = "button";
  b.className = "row-menu-item";
  b.textContent = label;
  b.addEventListener("click", onClick);
  li.append(b);
  menu.append(li);
}

menuButton.addEventListener("click", () => {
  menu.hidden = !menu.hidden;
  menuButton.setAttribute("aria-expanded", String(!menu.hidden));
});

menuWrap.append(menuButton, menu);
```

Then wire the two existing handlers through `addItem("Edit", ...)` and `addItem("Delete", ...)`, reusing the exact bodies that were attached to the old buttons.

- [ ] **Step 2: Do the same on the habit row**

Same pattern in `client/ui/habits.js`'s `buildRow`, with `addItem("Edit", ...)` and `addItem("Archive", ...)`. **Keep the archive confirmation** added in the last fix wave — it guards the headline streak number and must survive this refactor. Keep its `try/finally`.

- [ ] **Step 3: Style it**

```css
.row-menu { position: relative; flex: none; }
.row-menu-button {
  background: transparent; border: 1px solid transparent;
  color: var(--dim); cursor: pointer;
  width: 1.75rem; height: 1.75rem; border-radius: 0.25rem;
  font-size: 1rem; line-height: 1;
}
.row-menu-button:hover { color: var(--ink); border-color: var(--line); }
.row-menu-items {
  position: absolute; right: 0; top: 100%; z-index: 5;
  margin: 0; padding: 0.25rem; list-style: none;
  background: var(--panel); border: 1px solid var(--line);
  border-radius: 0.35rem; min-width: 7rem;
}
.row-menu-item {
  display: block; width: 100%; text-align: left;
  background: transparent; border: 0; cursor: pointer;
  color: var(--ink); font-family: var(--mono);
  font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.1em;
  padding: 0.4rem 0.5rem; border-radius: 0.25rem;
}
.row-menu-item:hover { background: var(--line); }
```

- [ ] **Step 4: Verify**

Run: `npx vitest run` → 358 passed.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: replace stacked row buttons with a single overflow menu"
```

---

### Task 4: New sectioning rules

**Files:**
- Modify: `client/core/sort-tasks.js`
- Modify: `tests/client/sort-tasks.test.js`

**Interfaces:**
- Produces: `sectionTasks(tasks, today)` returning `{ overdue, dueToday, scheduledToday, upcoming, projects }`. The Phase 1 key `scheduled` is **renamed** `upcoming` and now holds only future-**due** tasks. Future-**scheduled** tasks are returned in no section at all.

- [ ] **Step 1: Write the failing tests**

Add to `tests/client/sort-tasks.test.js`:

```js
it("HIDES a future scheduled date -- it belongs to no section", () => {
  const out = sectionTasks([t("a", { scheduled: "2026-08-20" })], TODAY);
  for (const section of Object.values(out)) expect(ids(section)).toEqual([]);
});

it("keeps a future due date visible, in upcoming", () => {
  const out = sectionTasks([t("a", { due: "2026-08-20" })], TODAY);
  expect(ids(out.upcoming)).toEqual(["a"]);
});

it("shows a task with BOTH future dates in upcoming -- the deadline wins", () => {
  const out = sectionTasks(
    [t("a", { due: "2026-08-25", scheduled: "2026-08-20" })],
    TODAY,
  );
  expect(ids(out.upcoming)).toEqual(["a"]);
});

it("excludes subtasks from every top-level section", () => {
  const out = sectionTasks(
    [t("parent"), t("child", { parentId: "parent", due: "2026-08-01" })],
    TODAY,
  );
  expect(ids(out.overdue)).toEqual([]);
  expect(ids(out.projects)).toEqual(["parent"]);
});
```

Then update the two existing tests that reference the old `scheduled` key (`"puts a future scheduled date in scheduled"` and `"sorts scheduled soonest first"`) and the partition test, whose invariant changes from "exactly one section" to "at most one section." Rewrite the partition test's loop:

```js
it("places each task in at most one section, and hides future-scheduled", () => {
  const tasks = [
    t("a", { due: "2026-08-01" }),        // overdue
    t("b", { due: TODAY }),                // dueToday
    t("c", { scheduled: TODAY }),          // scheduledToday
    t("d", { due: "2026-09-01" }),         // upcoming
    t("e"),                                // projects
    t("f", { scheduled: "2026-09-01" }),   // HIDDEN
  ];
  const out = sectionTasks(tasks, TODAY);

  const counts = {};
  const where = {};
  for (const [name, section] of Object.entries(out)) {
    for (const task of section) {
      counts[task.id] = (counts[task.id] || 0) + 1;
      where[task.id] = name;
    }
  }

  for (const id of ["a", "b", "c", "d", "e"]) expect(counts[id]).toBe(1);
  expect(counts["f"]).toBeUndefined();

  expect(where["a"]).toBe("overdue");
  expect(where["b"]).toBe("dueToday");
  expect(where["c"]).toBe("scheduledToday");
  expect(where["d"]).toBe("upcoming");
  expect(where["e"]).toBe("projects");
});
```

- [ ] **Step 2: Run to verify RED**

Run: `npx vitest run --project client sort-tasks`
Expected: FAIL — `out.upcoming` is undefined, and future-scheduled tasks still land in `out.scheduled`.

- [ ] **Step 3: Implement**

Replace `client/core/sort-tasks.js` entirely:

```js
import { compare } from "./civil.js";

// Evaluation order is load-bearing and matches the spec's section 4.1.
// In particular a FUTURE DUE date is checked before a future scheduled date:
// a task with both appears in upcoming, because a deadline is the fact worth
// surfacing and "hide scheduled" is about tasks whose only date is a plan to
// start.
export function sectionTasks(tasks, today) {
  const out = { overdue: [], dueToday: [], scheduledToday: [], upcoming: [], projects: [] };

  for (const task of tasks) {
    // Subtasks render only under their parent -- never in a dated section.
    // Samuel's explicit choice: an overdue subtask does NOT appear in
    // Overdue. Do not "fix" this.
    if (task.parentId) continue;
    if (task.completedAt) continue;

    // A due date is a deadline and outranks a scheduled date.
    if (task.due) {
      const c = compare(task.due, today);
      if (c < 0) { out.overdue.push(task); continue; }
      if (c === 0) { out.dueToday.push(task); continue; }
      // Future due date: visible regardless of any scheduled date.
      out.upcoming.push(task);
      continue;
    }

    // A scheduled date never goes overdue: a past one rolls forward to today.
    // A FUTURE one is hidden entirely until its day.
    if (task.scheduled) {
      if (compare(task.scheduled, today) <= 0) out.scheduledToday.push(task);
      continue;
    }

    out.projects.push(task);
  }

  const by = (key) => (a, b) => compare(a[key] || "", b[key] || "");
  out.overdue.sort(by("due"));
  out.dueToday.sort(by("due"));
  out.upcoming.sort(by("due"));

  return out;
}
```

- [ ] **Step 4: Run to verify GREEN**

Run: `npx vitest run`
Expected: all pass. `client/ui/tasks.js` still references `out.scheduled` — if the build or a test breaks on that, fix the reference to `out.upcoming`; do not reintroduce the old key.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: hide future-scheduled tasks, rename scheduled to upcoming, exclude subtasks"
```

---

### Task 5: Conditional sections, bare untagged tasks, New project button

**Files:**
- Modify: `client/ui/tasks.js` (`buildSection`, `buildProjectsSection`, `mountTasks`)
- Modify: `public/app.css`

**Interfaces:**
- Consumes: `sectionTasks` from Task 4, returning the `upcoming` key.
- Produces: `buildSection(heading, tasks, ctx)` returns `null` when `tasks` is empty.

- [ ] **Step 1: Make empty sections render nothing**

In `buildSection`, first line:

```js
function buildSection(heading, tasks, ctx) {
  // An empty section renders NOTHING -- no heading, no "Nothing here."
  // Four consecutive empty blocks above the first real content was the
  // single loudest complaint about this card.
  if (tasks.length === 0) return null;
  // ...existing body unchanged
```

At every call site, skip a null:

```js
for (const [heading, list] of [
  ["Overdue", sections.overdue],
  ["Due today", sections.dueToday],
  ["Scheduled today", sections.scheduledToday],
  ["Upcoming", sections.upcoming],
]) {
  const node = buildSection(heading, list, ctx);
  if (node) wrap.append(node);
}
```

- [ ] **Step 2: Untagged tasks render bare, above the first project**

In `buildProjectsSection`, partition before grouping:

```js
const untagged = tasks.filter((t) => !t.project);
const tagged = tasks.filter((t) => t.project);

// Untagged tasks render as bare rows above the first project group --
// no "No project" heading. They are not a category, they are just tasks.
if (untagged.length > 0) {
  const list = document.createElement("ul");
  list.className = "task-list";
  for (const task of untagged) list.append(buildRow(task, ctx));
  wrap.append(list);
}
```

Then group `tagged` by project as today, ordering groups by each project's `order` field ascending, with `Infinity` for a missing `order` so unordered projects sort last:

```js
const ordered = [...projects].sort(
  (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity),
);
```

- [ ] **Step 3: Add the New project button**

After the last project group, inside `buildProjectsSection`. **Do not use
`window.prompt`** — it is a blocking browser dialog that looks nothing like
the rest of the app and cannot be styled. The button swaps itself for an
inline form:

```js
const newProject = document.createElement("button");
newProject.type = "button";
newProject.className = "tasks-new-project";
newProject.textContent = "+ New project";
wrap.append(newProject);
```

```js
newProject.addEventListener("click", () => {
  const form = document.createElement("form");
  form.className = "tasks-new-project-form";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "tasks-add-input";
  input.placeholder = "Project name";
  input.maxLength = 80;
  input.required = true;
  const save = document.createElement("button");
  save.type = "submit";
  save.className = "tasks-add-submit";
  save.textContent = "Add";
  form.append(input, save);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    await ctx.model.addProject(name);
    await ctx.refresh();
  });
  newProject.replaceWith(form);
  input.focus();
});
```

- [ ] **Step 4: Verify**

Run: `npx vitest run` → all pass.
Run: `npm run build` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: hide empty sections, render untagged tasks bare, add New project"
```

---

### Task 6: Fractional ordering

A pure arithmetic module. No DOM, no store, no imports.

**Files:**
- Create: `client/core/order.js`
- Test: `tests/client/order.test.js`

**Interfaces:**
- Produces: `orderBetween(before, after)` → number. Either argument may be `null` (list end). Throws `OrderPrecisionError` when the gap is exhausted.
- Produces: `OrderPrecisionError` (exported class), and `renormalize(items)` → array of `{ id, order }`.

- [ ] **Step 1: Write the failing tests**

Create `tests/client/order.test.js`:

```js
import { describe, it, expect } from "vitest";
import { orderBetween, renormalize, OrderPrecisionError } from "../../client/core/order.js";

describe("orderBetween", () => {
  it("returns the midpoint between two neighbours", () => {
    expect(orderBetween(1, 2)).toBe(1.5);
  });

  it("steps below the first item when dropping at the top", () => {
    expect(orderBetween(null, 5)).toBe(4);
  });

  it("steps above the last item when dropping at the bottom", () => {
    expect(orderBetween(5, null)).toBe(6);
  });

  it("returns 0 for the first item in an empty list", () => {
    expect(orderBetween(null, null)).toBe(0);
  });

  it("throws when the gap is exhausted rather than silently colliding", () => {
    expect(() => orderBetween(1, 1 + 1e-10)).toThrow(OrderPrecisionError);
  });

  it("survives 40 consecutive midpoint inserts into the same gap", () => {
    // The failure mode this guards: each insert halves the gap, so a naive
    // implementation collides after ~50. Proving 40 is safe means the
    // fallback is genuinely rare rather than routine.
    let lo = 0, hi = 1;
    for (let i = 0; i < 40; i += 1) {
      const mid = orderBetween(lo, hi);
      expect(mid).toBeGreaterThan(lo);
      expect(mid).toBeLessThan(hi);
      hi = mid;
    }
  });
});

describe("renormalize", () => {
  it("respreads to integers in the existing order", () => {
    const out = renormalize([
      { id: "b", order: 1.0000001 },
      { id: "a", order: 1 },
      { id: "c", order: 5 },
    ]);
    expect(out).toEqual([
      { id: "a", order: 0 },
      { id: "b", order: 1 },
      { id: "c", order: 2 },
    ]);
  });

  it("breaks an exact order tie by id, matching shared/merge.js", () => {
    const out = renormalize([
      { id: "z", order: 1 },
      { id: "a", order: 1 },
    ]);
    expect(out.map((x) => x.id)).toEqual(["a", "z"]);
  });
});
```

- [ ] **Step 2: Run to verify RED**

Run: `npx vitest run --project client order`
Expected: FAIL — cannot resolve `client/core/order.js`.

- [ ] **Step 3: Implement**

Create `client/core/order.js`:

```js
// Fractional ordering. A drop writes ONE record -- the midpoint between its
// new neighbours -- instead of renumbering the whole list.
//
// Why this rather than sequential 0..n: on a local-first synced app a
// renumber writes N records per drop, and two devices reordering the same
// list concurrently produce interleaved renumberings that last-write-wins
// cannot sensibly merge. Fractional values from two devices both stay valid
// and merge deterministically (order, then id -- the same tiebreak
// discipline as shared/merge.js's device_id rule).

const MIN_GAP = 1e-9;

export class OrderPrecisionError extends Error {}

export function orderBetween(before, after) {
  if (before === null && after === null) return 0;
  if (before === null) return after - 1;
  if (after === null) return before + 1;
  if (after - before < MIN_GAP) {
    throw new OrderPrecisionError(
      `gap between ${before} and ${after} is exhausted; renormalize first`,
    );
  }
  return before + (after - before) / 2;
}

// The fallback for an exhausted gap: respread one list to integers. Roughly
// 50 consecutive drops into the same gap are needed to reach this, so it
// exists to make the failure impossible rather than merely unlikely.
export function renormalize(items) {
  return [...items]
    .sort((a, b) => (a.order - b.order) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((item, index) => ({ id: item.id, order: index }));
}
```

- [ ] **Step 4: Run to verify GREEN**

Run: `npx vitest run --project client order`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: fractional ordering helper"
```

---

### Task 7: Subtask model

**Files:**
- Modify: `client/core/tasks-model.js`
- Test: `tests/client/tasks-model.test.js`

**Interfaces:**
- Consumes: `orderBetween` from `client/core/order.js` (Task 6).
- Produces: `model.add(fields, today)` accepts `parentId`; `model.subtasksOf(parentId)`; `model.complete(id, today)` cascades to children. `model.add` throws `Error` when the named parent itself has a `parentId`.

- [ ] **Step 1: Write the failing tests**

Add to `tests/client/tasks-model.test.js`:

```js
it("rejects a subtask of a subtask -- nesting is one level", async () => {
  const { model } = await freshModel();
  const parent = await model.add({ title: "P" }, TODAY);
  const child = await model.add({ title: "C", parentId: parent }, TODAY);
  await expect(
    model.add({ title: "G", parentId: child }, TODAY),
  ).rejects.toThrow(/one level/i);
});

it("completing a parent completes its open children", async () => {
  const { model } = await freshModel();
  const parent = await model.add({ title: "P" }, TODAY);
  const a = await model.add({ title: "A", parentId: parent }, TODAY);
  const b = await model.add({ title: "B", parentId: parent }, TODAY);

  await model.complete(parent, TODAY);

  const rows = await model.load();
  expect(rows.find((r) => r.id === a).completedAt).toBeTruthy();
  expect(rows.find((r) => r.id === b).completedAt).toBeTruthy();
});

it("un-completing a parent does NOT re-open its children", async () => {
  // A child finished on its own merits must survive an accidental parent
  // tick being reversed. Cascading down but never up is the whole rule.
  const { model } = await freshModel();
  const parent = await model.add({ title: "P" }, TODAY);
  const child = await model.add({ title: "C", parentId: parent }, TODAY);

  await model.complete(parent, TODAY);
  await model.uncomplete(parent);

  const rows = await model.load();
  expect(rows.find((r) => r.id === parent).completedAt).toBeFalsy();
  expect(rows.find((r) => r.id === child).completedAt).toBeTruthy();
});

it("completing the last child does NOT complete the parent", async () => {
  const { model } = await freshModel();
  const parent = await model.add({ title: "P" }, TODAY);
  const child = await model.add({ title: "C", parentId: parent }, TODAY);

  await model.complete(child, TODAY);

  const rows = await model.load();
  expect(rows.find((r) => r.id === parent).completedAt).toBeFalsy();
});

it("resets subtasks to unchecked when a repeating parent rolls over", async () => {
  const { model } = await freshModel();
  const parent = await model.add(
    { title: "Newsletter", due: TODAY, repeat: { kind: "daily", n: 1, anchor: "date" } },
    TODAY,
  );
  const child = await model.add({ title: "Write", parentId: parent }, TODAY);
  await model.complete(child, TODAY);

  await model.complete(parent, TODAY);   // rolls the parent forward

  const rows = await model.load();
  expect(rows.find((r) => r.id === parent).completedAt).toBeFalsy(); // rescheduled
  expect(rows.find((r) => r.id === child).completedAt).toBeFalsy();  // reset
});

it("ignores a repeat rule on a subtask -- the parent's rollover owns it", async () => {
  const { model } = await freshModel();
  const parent = await model.add({ title: "P" }, TODAY);
  const child = await model.add(
    { title: "C", parentId: parent, repeat: { kind: "daily", n: 1, anchor: "date" } },
    TODAY,
  );
  const rows = await model.load();
  expect(rows.find((r) => r.id === child).repeat).toBeNull();
});
```

- [ ] **Step 2: Run to verify RED**

Run: `npx vitest run --project client tasks-model`
Expected: FAIL — `parentId` is not persisted, `subtasksOf` and `uncomplete` do not exist.

- [ ] **Step 3: Implement**

In `createTasksModel`'s `add`, before writing:

```js
// One level only, enforced in the model so no caller -- including a future
// import or sync path -- can write a three-deep tree.
if (fields.parentId) {
  const parent = (await readTasks()).find((t) => t.id === fields.parentId);
  if (!parent) throw new Error("parent task not found");
  if (parent.parentId) throw new Error("subtasks nest one level only");
}

// A subtask never carries its own repeat: the parent's rollover resets its
// children, and two mechanisms owning one checkbox is a contradiction.
const repeat = fields.parentId ? null : (fields.repeat ?? null);
```

Add:

```js
async subtasksOf(parentId) {
  const tasks = await readTasks();
  return tasks
    .filter((t) => t.parentId === parentId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
},
```

In `complete`, after the existing `completeTask` call, cascade:

```js
// Down, never up. Completing a parent closes out its open children so none
// are orphaned; completing the last child does NOT complete the parent,
// because a parent usually has work of its own beyond its listed children.
const children = await this.subtasksOf(id);
for (const child of children) {
  if (!child.completedAt) await completeTask(store, child, today);
}
```

For a **repeating** parent, `completeTask` reschedules rather than completing. In that branch, reset children instead of completing them:

```js
if (rescheduled) {
  for (const child of children) {
    if (child.completedAt) {
      const { id: cid, ...body } = child;
      await store.put("task", cid, { ...body, completedAt: null });
    }
  }
}
```

Add `uncomplete(id)`, which clears only that record's `completedAt` and touches no children.

- [ ] **Step 4: Run to verify GREEN**

Run: `npx vitest run`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: subtasks -- one level, cascade down only, reset on repeat"
```

---

### Task 8: Render subtasks

**Files:**
- Modify: `client/ui/tasks.js` (`buildRow`), `public/app.css`

**Interfaces:**
- Consumes: `model.subtasksOf(parentId)` from Task 7.
- Produces: a nested `<ul class="subtask-list">` inside a parent's row, and a `2/5` count on the parent.

- [ ] **Step 1: Render children under their parent**

In `buildRow`, after the main row content, when `ctx.subtasksByParent` has children for this task:

```js
const children = ctx.subtasksByParent.get(task.id) || [];
if (children.length > 0) {
  const done = children.filter((c) => c.completedAt).length;

  const count = document.createElement("span");
  count.className = "subtask-count";
  count.textContent = `${done}/${children.length}`;
  meta.append(count);

  const list = document.createElement("ul");
  list.className = "subtask-list";
  for (const child of children) list.append(buildRow(child, ctx));
  row.append(list);
}
```

`mountTasks` builds `subtasksByParent` once per render — a `Map` from `parentId` to its sorted children — rather than each row querying the store.

- [ ] **Step 2: Add an "add subtask" action**

Add a third item to the parent row's overflow menu from Task 3. Only on rows
that are not themselves subtasks — nesting is one level:

```js
if (!task.parentId) {
  addItem("Add subtask", () => {
    menu.hidden = true;
    const form = document.createElement("form");
    form.className = "subtask-add-form";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "tasks-add-input";
    input.placeholder = "Subtask title";
    input.maxLength = 200;
    input.required = true;

    const save = document.createElement("button");
    save.type = "submit";
    save.className = "tasks-add-submit";
    save.textContent = "Add";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "tasks-add-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => form.remove());

    form.append(input, save, cancel);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      save.disabled = true;
      try {
        await ctx.model.add({ title, parentId: task.id }, ctx.today);
        await ctx.refresh();
      } finally {
        save.disabled = false;
      }
    });

    row.append(form);
    input.focus();
  });
}
```

A subtask is created with a title only. Its dates and notes are set afterwards via Edit, which already works because a subtask is a normal task record.

- [ ] **Step 3: Style the nesting**

```css
.subtask-list {
  list-style: none;
  margin: 0.35rem 0 0 1.6rem;
  padding: 0 0 0 0.75rem;
  border-left: 1px solid var(--line);
}
.subtask-count {
  font-family: var(--mono);
  font-size: 0.65rem;
  color: var(--dim);
}
```

- [ ] **Step 4: Verify**

Run: `npx vitest run` → all pass.
Run: `npm run build` → clean.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: render subtasks nested under their parent"
```

---

### Task 9: The drag-and-drop module

**Files:**
- Create: `client/ui/dnd.js`
- Test: `tests/client/dnd.test.js`

**Interfaces:**
- Produces: `makeSortable(container, { group, onReorder, onDropInto })`, and the pure exported helper `neighboursAfterDrop(ids, movedId, targetIndex)` → `{ beforeId, afterId }`.

**The module never touches the store and never computes an order value.** It reports where a row landed; the caller derives the fraction via `orderBetween` and persists. That boundary is what makes it testable without a DOM and swappable for the deferred pointer-events rewrite.

- [ ] **Step 1: Write the failing tests**

The DOM half has no jsdom here, so test the pure decision function. Create `tests/client/dnd.test.js`:

```js
import { describe, it, expect } from "vitest";
import { neighboursAfterDrop } from "../../client/ui/dnd.js";

describe("neighboursAfterDrop", () => {
  it("reports both neighbours for a drop in the middle", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "a", 2))
      .toEqual({ beforeId: "b", afterId: "c" });
  });

  it("reports a null before-neighbour at the top", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "c", 0))
      .toEqual({ beforeId: null, afterId: "a" });
  });

  it("reports a null after-neighbour at the bottom", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "a", 3))
      .toEqual({ beforeId: "c", afterId: null });
  });

  it("excludes the moved row from its own neighbours", () => {
    // The bug this pins: computing neighbours against the ORIGINAL list
    // makes a row its own neighbour, and orderBetween(x, x) then throws.
    const out = neighboursAfterDrop(["a", "b", "c"], "b", 2);
    expect(out.beforeId).not.toBe("b");
    expect(out.afterId).not.toBe("b");
  });

  it("is a no-op position when a row is dropped back where it started", () => {
    expect(neighboursAfterDrop(["a", "b", "c"], "b", 1))
      .toEqual({ beforeId: "a", afterId: "c" });
  });
});
```

- [ ] **Step 2: Run to verify RED**

Run: `npx vitest run --project client dnd`
Expected: FAIL — cannot resolve `client/ui/dnd.js`.

- [ ] **Step 3: Implement**

Create `client/ui/dnd.js`:

```js
// Drag-and-drop wiring, extracted so tasks, projects, habits and subtasks
// share one implementation.
//
// The reason it is a module rather than three copies: touch support is
// DEFERRED, not cancelled. HTML5 drag-and-drop has no touch equivalent, so
// nothing here works on the iPhone. When the pointer-events rewrite lands it
// must change THIS FILE and nothing else.
//
// This module never touches the store and never computes an order value.

export function neighboursAfterDrop(ids, movedId, targetIndex) {
  const without = ids.filter((id) => id !== movedId);
  const from = ids.indexOf(movedId);
  const index = from < targetIndex ? targetIndex - 1 : targetIndex;
  return {
    beforeId: without[index - 1] ?? null,
    afterId: without[index] ?? null,
  };
}

export function makeSortable(container, { group, onReorder, onDropInto }) {
  container.dataset.dndGroup = group;

  for (const row of container.children) {
    row.draggable = true;

    row.addEventListener("dragstart", (event) => {
      event.dataTransfer.setData("text/plain", row.dataset.id);
      event.dataTransfer.setData("application/x-dnd-group", group);
      event.dataTransfer.effectAllowed = "move";
      row.classList.add("dragging");
    });

    row.addEventListener("dragend", () => row.classList.remove("dragging"));
  }

  container.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  });

  container.addEventListener("drop", (event) => {
    event.preventDefault();
    const movedId = event.dataTransfer.getData("text/plain");
    const fromGroup = event.dataTransfer.getData("application/x-dnd-group");
    if (!movedId) return;

    // A habit must never land in a project. Groups scope what accepts what.
    if (fromGroup !== group) {
      if (onDropInto) onDropInto(movedId, container.dataset.targetId || null);
      return;
    }

    const rows = [...container.children];
    const ids = rows.map((r) => r.dataset.id);
    const targetIndex = rows.findIndex((r) => {
      const box = r.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });

    const { beforeId, afterId } = neighboursAfterDrop(
      ids,
      movedId,
      targetIndex === -1 ? ids.length : targetIndex,
    );
    onReorder(movedId, beforeId, afterId);
  });
}
```

- [ ] **Step 4: Run to verify GREEN**

Run: `npx vitest run --project client dnd`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: shared drag-and-drop module"
```

---

### Task 10: Wire drag-and-drop into tasks, projects and habits

**Files:**
- Modify: `client/ui/tasks.js`, `client/ui/habits.js`, `client/core/tasks-model.js`, `client/core/habits-model.js`, `public/app.css`

**Interfaces:**
- Consumes: `makeSortable` (Task 9), `orderBetween` / `renormalize` / `OrderPrecisionError` (Task 6).
- Produces: `model.reorder(id, beforeId, afterId)` on both models; `model.moveToProject(taskId, projectId)`; `model.reorderProject(id, beforeId, afterId)`.

- [ ] **Step 1: Add `reorder` to the tasks model**

A task's sibling group is "same project AND same parent" — that is the list
the user actually sees as one column of rows, and the only list an `order`
value is comparable within.

```js
// Two tasks' order values are only comparable within one sibling group:
// same project, same parent. A subtask of A and a subtask of B both having
// order 1 is correct and means nothing across groups.
function sameGroup(a, b) {
  return (a.project ?? null) === (b.project ?? null)
      && (a.parentId ?? null) === (b.parentId ?? null);
}

async reorder(id, beforeId, afterId) {
  const tasks = await readTasks();
  const moved = tasks.find((t) => t.id === id);
  if (!moved) return;

  const orderOf = (list, otherId) =>
    otherId === null ? null : (list.find((t) => t.id === otherId)?.order ?? null);

  let next;
  try {
    next = orderBetween(orderOf(tasks, beforeId), orderOf(tasks, afterId));
  } catch (err) {
    if (!(err instanceof OrderPrecisionError)) throw err;

    // Gap exhausted. Respread THIS sibling group only, then retry once.
    // Roughly 50 consecutive drops into one gap are needed to reach here.
    const siblings = tasks.filter((t) => sameGroup(t, moved));
    for (const { id: sid, order } of renormalize(siblings)) {
      const row = tasks.find((t) => t.id === sid);
      const { id: _drop, ...body } = row;
      await store.put("task", sid, { ...body, order });
    }

    const fresh = await readTasks();
    next = orderBetween(orderOf(fresh, beforeId), orderOf(fresh, afterId));
  }

  const { id: _drop, ...body } = moved;
  await store.put("task", id, { ...body, order: next });
},
```

Add a test pinning the group boundary, since it is the subtle part:

```js
it("renormalizes only the moved task's own sibling group", async () => {
  const { model } = await freshModel();
  const p1 = await model.addProject("One");
  const p2 = await model.addProject("Two");
  const a = await model.add({ title: "A", project: p1 }, TODAY);
  const b = await model.add({ title: "B", project: p1 }, TODAY);
  const other = await model.add({ title: "C", project: p2 }, TODAY);

  // Force the gap in p1 to be unusable.
  await model.setOrderForTest(a, 1);
  await model.setOrderForTest(b, 1 + 1e-12);
  await model.setOrderForTest(other, 1);

  await model.reorder(b, a, null);

  const rows = await model.load();
  // The other project's task was NOT touched by p1's renormalization.
  expect(rows.find((r) => r.id === other).order).toBe(1);
});
```

`setOrderForTest(id, order)` is a test-only helper on the model that writes
an `order` directly — the production path can never produce an exhausted gap
in a test-sized list, so the failure has to be constructed.

- [ ] **Step 2: Add `moveToProject`**

```js
// Dragging a task onto a project group is how assignment happens -- the add
// form no longer has a project field at all.
async moveToProject(taskId, projectId) {
  const tasks = await readTasks();
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return;
  const siblings = tasks.filter((t) => t.project === projectId && t.id !== taskId);
  const last = siblings.reduce((max, t) => Math.max(max, t.order ?? 0), -1);
  const { id: _drop, ...body } = task;
  await store.put("task", taskId, { ...body, project: projectId, order: last + 1 });
},
```

- [ ] **Step 3: Add `reorderProject`**

Same shape as Step 1, against `readProjects()` and `store.put("project", ...)`.

- [ ] **Step 4: Migrate habits onto the shared module**

`client/ui/habits.js`'s `buildRow` currently wires `dragstart`/`dragend`/`dragover`/`drop` inline. Delete all four listeners and call `makeSortable(list, { group: "habits", onReorder })` once on the habit list container. The habits model gains the same `reorder` as Step 1, replacing whatever ad-hoc index shuffling exists.

- [ ] **Step 5: Wire the task lists**

Call `makeSortable` on: the untagged list, each project group's list (with `container.dataset.targetId = project.id`), each subtask list, and the project-group container itself. Set `row.dataset.id` on every row so the module can read it.

**Do not** call it on Overdue, Due today, Scheduled today or Upcoming.

- [ ] **Step 6: Style the drag states**

```css
.dragging { opacity: 0.4; }
[data-dnd-group] .task-row { cursor: grab; }
[data-dnd-group] .task-row:active { cursor: grabbing; }
```

- [ ] **Step 7: Verify**

Run: `npx vitest run` → all pass.
Run: `npm run build` → clean.

Then verify a real drag against a running instance:

```bash
npx wrangler dev --port 8787
```

Drag a task between two projects, reload, and confirm it stayed. Report what you saw. Kill strays afterwards: `Get-Process workerd,wrangler | Stop-Process -Force`.

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "feat: drag to reorder tasks, subtasks, projects and habits"
```

---

### Task 11: Rework the add-task form

**Files:**
- Modify: `client/ui/task-form.js`, `client/ui/tasks.js` (`buildAddSection`), `public/app.css`

**Interfaces:**
- Consumes: `buildTaskForm` from Task 1's split.
- Produces: the same `buildTaskForm({ model, initial, projects, submitLabel, onDone, onCancel })` signature, minus the project field. `projects` stays in the signature and is now unused by the form — remove the parameter entirely and update both call sites.

- [ ] **Step 1: Delete the project fields**

Remove the project `<select>` (including its "No project", per-project, and "Unknown project" orphan options) and the "New project (optional)" text input from `buildTaskForm`. Assignment is by drag now, and creation is the button from Task 5.

**Keep** `repeatFormValues`, `repeatFromFormValues`, `RepeatValidationError`, the empty-weekdays guard, and the "a repeating task needs a due or scheduled date" guard. Those are pure functions with their own tests and this is a layout change.

- [ ] **Step 2: Lay the date fields out horizontally**

```css
.tasks-add-dates {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.5rem;
}
@media (max-width: 520px) {
  .tasks-add-dates { grid-template-columns: 1fr; }
}
```

Wrap Due, Scheduled and Repeat in a `div.tasks-add-dates`. Title stays full-width above; Notes full-width below at 2 rows.

- [ ] **Step 3: Make the collapsed control a textbox**

In `buildAddSection`, replace the `+ ADD TASK` button with an input styled like a row that expands the form on focus:

```js
const stub = document.createElement("input");
stub.type = "text";
stub.className = "tasks-add-stub";
stub.placeholder = "Add a task…";
stub.readOnly = true;                 // it is a button that looks like a field
stub.addEventListener("focus", openForm);
stub.addEventListener("click", openForm);
```

`readOnly` rather than `disabled`: a disabled input is not focusable and would not open on keyboard tab.

- [ ] **Step 4: Verify**

Run: `npx vitest run` → all pass. If a test referenced the project select, update it to reflect that assignment moved to drag — do not delete the test's other assertions.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: short horizontal add-task form, no project field"
```

---

### Task 12: Dock tiles explain themselves

**Files:**
- Modify: `client/ui/shell.js`, `client/main.js`, `public/app.css`

**Interfaces:**
- Consumes: the `DOCK` array in `client/main.js`, whose entries gain a `phase` number.

- [ ] **Step 1: Add the phase to each tile**

```js
const DOCK = [
  { id: "notes", label: "Notes", icon: "NT", enabled: false, phase: 4 },
  { id: "calendar", label: "Calendar", icon: "CA", enabled: false, phase: 3 },
  { id: "tempmail", label: "Temp Mail", icon: "TM", enabled: false, phase: 5 },
  { id: "timer", label: "Timer", icon: "TR", enabled: false, phase: 6 },
  { id: "settings", label: "Settings", icon: "ST", enabled: true },
];
```

- [ ] **Step 2: Make disabled tiles clickable and explanatory**

In `client/ui/shell.js`, replace `button.disabled = !tile.enabled;` with:

```js
// A disabled control that never says why is indistinguishable from a broken
// one. These stay dim but respond, naming the phase that builds them.
if (tile.enabled) {
  button.addEventListener("click", () => onNavigate(tile.id));
} else {
  button.classList.add("tile-pending");
  button.title = `${tile.label} — Phase ${tile.phase}`;
  button.setAttribute("aria-label", `${tile.label}, not built yet, Phase ${tile.phase}`);
  button.addEventListener("click", () => {
    caption.textContent = `${tile.label} — Phase ${tile.phase}`;
  });
}
```

Add a `caption` element (`<p class="dock-caption">`) beneath the tile row, empty by default, cleared when an enabled tile is clicked.

- [ ] **Step 3: Style it**

```css
.tile-pending { opacity: 0.35; cursor: pointer; }
.tile-pending:hover { opacity: 0.6; border-color: var(--line); }
.dock-caption {
  font-family: var(--mono);
  font-size: 0.65rem;
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--dim);
  text-align: center;
  min-height: 1rem;
}
```

Remove the now-unused `.tile:disabled` rule.

- [ ] **Step 4: Verify**

Run: `npx vitest run` → all pass.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: dock tiles name the phase that builds them"
```

---

### Task 13: Screenshot verification, desktop and mobile

**Files:**
- Modify: `docs/screenshots/shell-desktop.png`, `docs/screenshots/shell-mobile.png`

**The mobile capture is mandatory.** Phase 1 shipped its entire build without once looking at its own phone layout, and the first look found a cramped quantity-habit row that had been invisible for the whole project.

- [ ] **Step 1: Seed a state that exercises the new work**

Against a local `wrangler dev` + D1, POST records to `/api/sync` covering: an empty Overdue (proving it renders nothing), a Due Today task, a project with three tasks of which one has two subtasks (one complete, one not), an untagged task above the first project, a future-scheduled task (proving it is hidden), and a future-due task in Upcoming.

- [ ] **Step 2: Capture both**

```bash
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/shell-desktop.png --reload
MSYS_NO_PATHCONV=1 node scripts/shot.mjs "/" docs/screenshots/shell-mobile.png --width=390 --height=844 --reload
```

`MSYS_NO_PATHCONV=1` is required — MSYS mangles a bare `/` route into a Windows path.

- [ ] **Step 3: OPEN BOTH IMAGES AND LOOK AT THEM**

A saved PNG is evidence a file was written, nothing more. Check specifically:
- No empty section headings anywhere
- The future-scheduled task is genuinely absent
- Subtasks are indented under their parent with a `n/m` count
- Row height is visibly reduced versus the previous commit's screenshot
- The new UI face is actually loading, not silently falling back to Segoe UI
- At 390px: the habit row's badge, streak and 30-day grid are no longer squeezed

Report anything that looks wrong rather than committing past it.

- [ ] **Step 4: Commit**

```bash
git add -A
git commit -m "docs: re-capture screenshots for the Phase 1.1 task and habit rework"
```

---

## Self-Review

**Spec coverage:**

| Spec section | Task |
|---|---|
| §3.1 `parentId`, `order` | 7, 10 |
| §3.2 fractional ordering + renormalize | 6, 10 |
| §4.1 evaluation order, hidden future-scheduled | 4 |
| §4.2 conditional sections, bare untagged, New project, nesting | 5, 8 |
| §5.1 shared module | 9 |
| §5.2 what is draggable | 10 |
| §6 add-form rework | 11 |
| §7.1 type | 2 |
| §7.2 controls | 2 |
| §7.3 row chrome | 3 |
| §8 dock | 12 |
| §9 testing | every task; screenshots in 13 |
| §2a no subtask repeat, cascade direction | 7 |

No spec requirement is unassigned. Task 1 is not in the spec — it is a
prerequisite refactor, justified in its own preamble.

**Type consistency:** `orderBetween`/`renormalize`/`OrderPrecisionError` are
defined in Task 6 and used under those exact names in Task 10.
`neighboursAfterDrop`/`makeSortable` are defined in Task 9 and used in Task 10.
`subtasksOf` is defined in Task 7 and used in Task 8. `sectionTasks` returns
`upcoming` from Task 4 onward and Task 5 consumes that key.

**Known follow-up, deliberately not in this plan:** touch drag-and-drop
(spec §5.3). Nothing is draggable on the iPhone after this plan lands,
including habits, which is already true today.
