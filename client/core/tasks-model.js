// The Tasks card -- the second card on the dashboard, below Habits
// (client/main.js), and the most-looked-at list in the app. Same
// deliberate split as Task 14's habits.js: createTasksModel(store) is
// store-backed but DOM-free, so tests/client/tasks-model.test.js can
// exercise it directly; mountTasks(el, model) is the view and holds no
// business logic of its own.
//
// Sectioning is never re-derived here -- sectionTasks (client/core/
// sort-tasks.js, Task 5) is the one place that decides which of the five
// buckets a task belongs in. This file only composes it, the same
// direct-composition discipline habits.js uses for streak.js.
//
// Two semantics the owner drew a hard line on:
//   - A due date is a hard deadline that can go overdue. A scheduled date
//     never goes overdue -- a past one rolls forward to "scheduled today".
//     (Both live entirely inside sort-tasks.js; nothing here re-checks a
//     date against `today`.)
//   - Repeat anchoring is a genuine fork in complete(), not a detail:
//     `anchor: "date"` reschedules from the task's own due/scheduled date
//     (rent stays on the 1st even if paid late); `anchor: "completion"`
//     reschedules from the moment it was actually done (water the plants
//     three days after you last did). Swapping them produces a task that
//     either drifts forward every late completion, or one that never moves.
import { sectionTasks } from "./sort-tasks.js";
import { nextOccurrence } from "./repeat.js";

function toRecord(row) {
  return { id: row.id, ...row.body };
}

// Thrown for repeat input that is well-formed enough to reach validation
// but must never be persisted -- a distinct class from a plain Error so
// callers (the form's submit handler, tests) can tell "this is a
// validation failure to show the user" apart from anything unexpected.
// Defined once, used by both assertValidRepeat (the model's own guard,
// below) and repeatFromFormValues (the view's guard, further down).
export class RepeatValidationError extends Error {}

// Structural backstop, independent of the view's own guard
// (repeatFromFormValues throwing before the form ever calls model.add/
// update): the model itself refuses to persist a "weekdays" rule with no
// days selected, so no caller -- the editor, a direct test, a future
// import/sync path -- can write the one shape that makes a repeating task
// silently stop repeating forever (see repeatFromFormValues's comment on
// the same check for the full mechanism). Scoped to exactly this shape,
// not repeat rules generally: it is the one rule shape that turns into a
// silent, unrecoverable failure via nextOccurrence returning null: every
// other kind is normalized to a safe default at the repeat.js engine
// layer itself (`Number(rule.n) > 0 ? Number(rule.n) : 1`).
function assertValidRepeat(repeat) {
  if (repeat && repeat.kind === "weekdays" && (!Array.isArray(repeat.weekdays) || repeat.weekdays.length === 0)) {
    throw new RepeatValidationError("A weekdays repeat rule needs at least one day selected.");
  }
}

// Review finding (final whole-branch review, item 4 -- IMPORTANT): with
// both due and scheduled null, completeTask's `due: body.due ? next :
// null, scheduled: body.scheduled ? next : null` writes null right back
// out even though nextOccurrence computed a real date -- each ternary only
// ever rolls forward a field that was ALREADY populated. So ticking the
// checkbox on a repeating task with no dates leaves completedAt null and
// both date fields null, forever: the row reappears completely unchanged,
// with no error at any step. Reachable in one step from the add form: pick
// "Every N days," leave both Due and Scheduled blank.
//
// Fix chosen: block the save (this guard), the same way assertValidRepeat
// above blocks the empty-weekdays shape -- not seed a date from `today`.
// Seeding would mean picking FOR the owner which of due/scheduled to
// populate, and the two are not interchangeable (due is a hard deadline
// that can go overdue; scheduled never does) -- a save button silently
// making that call is its own kind of surprise. Structural backstop,
// independent of the view's own guard (buildTaskForm's submit handler
// checks this synchronously before any side-effecting work, same as its
// existing repeatFromFormValues try/catch) -- see that guard's comment for
// the full mechanism.
function assertRepeatHasAnchorDate(repeat, due, scheduled) {
  if (repeat && !due && !scheduled) {
    throw new RepeatValidationError("A repeating task needs a due or scheduled date to repeat from.");
  }
}

// completeTask(store, task, today) -- the one piece of real logic this card
// has. `task` is a store row ({id, body, ...}), the shape store.get(id)
// returns, not a flattened record -- kept as a standalone export (not
// folded into the model closure) so the brief's reference implementation
// and this file's actual implementation are checkable against each other
// line for line.
// Returns "completed" or "rescheduled". The caller needs to know which,
// because a parent's subtasks are handled differently in each case: a
// completed parent closes its children out, a rescheduled one resets them
// to unchecked for the next occurrence. Previously this returned store.put's
// value, which told the caller nothing.
export async function completeTask(store, task, today) {
  const body = task.body;
  if (!body.repeat) {
    await store.put("task", task.id, { ...body, completedAt: Date.now() });
    return "completed";
  }

  const anchorDate = body.repeat.anchor === "completion" ? today : (body.due || body.scheduled || today);
  const next = nextOccurrence(body.repeat, anchorDate);

  // An unrecognised repeat rule must complete the task, not loop or strand
  // it -- nextOccurrence returns null here, never throws.
  if (!next) {
    await store.put("task", task.id, { ...body, completedAt: Date.now() });
    return "completed";
  }

  await store.put("task", task.id, {
    ...body,
    completedAt: null,
    due: body.due ? next : null,
    scheduled: body.scheduled ? next : null,
  });
  return "rescheduled";
}

export function createTasksModel(store) {
  async function readTasks() {
    const rows = await store.list("task");
    return rows.map(toRecord);
  }

  async function readProjects() {
    const rows = await store.list("project");
    return rows.map(toRecord).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  return {
    // The full raw task list -- not sectioned, not filtered by completion.
    // The view uses this to look up a task's current fields when opening
    // the editor on an existing row (the interface has no separate
    // get(id), and sections()/projects() alone don't cover "give me task X
    // as-is").
    async load() {
      return readTasks();
    },

    async add(fields) {
      const parentId = fields.parentId || null;

      // A subtask never carries its own repeat rule. A repeating PARENT
      // resets its children to unchecked on rollover, so a child with its
      // own rule would put two mechanisms in charge of the same checkbox.
      // Stripped here rather than rejected: the caller asked for a subtask,
      // and silently honouring the part that makes sense beats an error the
      // UI would have to explain.
      const repeat = parentId ? null : (fields.repeat || null);

      if (parentId) {
        // One level only, enforced in the MODEL rather than just the view,
        // so no caller -- including a future import or sync path -- can
        // write a three-deep tree.
        const parent = (await readTasks()).find((t) => t.id === parentId);
        if (!parent) throw new Error("parent task not found");
        if (parent.parentId) throw new Error("subtasks nest one level only");
      }

      assertValidRepeat(repeat);
      assertRepeatHasAnchorDate(repeat, fields.due, fields.scheduled);
      const id = crypto.randomUUID();
      await store.put("task", id, {
        title: String(fields.title || "").trim(),
        notes: fields.notes || "",
        due: fields.due || null,
        scheduled: fields.scheduled || null,
        project: fields.project || null,
        parentId,
        order: fields.order ?? null,
        repeat,
        completedAt: null,
        createdAt: Date.now(),
      });
      return id;
    },

    // Sorted by manual order. A subtask's order is only comparable within
    // its own parent -- two parents' children can both start at 0.
    async subtasksOf(parentId) {
      const tasks = await readTasks();
      return tasks
        .filter((t) => t.parentId === parentId)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    },

    async update(id, fields) {
      if ("repeat" in fields) assertValidRepeat(fields.repeat);
      const row = await store.get(id);
      if (!row) return;
      const merged = { ...row.body, ...fields };
      // Checked against the MERGED result, not just the incoming `fields` --
      // an update that only touches `repeat` (adding one to an already-dated
      // task) or only touches `due`/`scheduled` (clearing the one date a
      // repeating task depended on) must both be caught, and neither is
      // visible from `fields` alone.
      assertRepeatHasAnchorDate(merged.repeat, merged.due, merged.scheduled);
      await store.put("task", id, merged);
    },

    // Completion cascades DOWN, never up, and never un-cascades:
    //
    //   - completing a parent closes out its open children, so none are
    //     left orphaned-open under a task that has left the list;
    //   - completing the last child does NOT complete the parent, because a
    //     parent usually has work of its own beyond the steps it lists;
    //   - un-completing a parent does NOT reopen its children (see
    //     uncomplete) -- a child finished on its own merits must survive
    //     someone reversing an accidental tick on the parent.
    //
    // A REPEATING parent is the interesting case: it does not complete, it
    // rolls forward. Its children are reset to unchecked rather than closed,
    // which is the whole reason to hang a checklist off a repeating task.
    async complete(id, today) {
      const row = await store.get(id);
      if (!row) return;

      const verdict = await completeTask(store, row, today);

      const children = await this.subtasksOf(id);
      for (const child of children) {
        if (verdict === "rescheduled") {
          if (child.completedAt) {
            const { id: childId, ...body } = child;
            await store.put("task", childId, { ...body, completedAt: null });
          }
        } else if (!child.completedAt) {
          const { id: childId, ...body } = child;
          await store.put("task", childId, { ...body, completedAt: Date.now() });
        }
      }

      return verdict;
    },

    // Clears completedAt on this record ONLY. Deliberately does not touch
    // children -- see the cascade note on complete().
    async uncomplete(id) {
      const row = await store.get(id);
      if (!row) return;
      await store.put("task", id, { ...row.body, completedAt: null });
    },

    async remove(id) {
      await store.remove(id);
    },

    async sections(today) {
      const tasks = await readTasks();
      return sectionTasks(tasks, today);
    },

    async projects() {
      return readProjects();
    },

    async addProject(name) {
      const projects = await readProjects();
      const order = projects.reduce((max, p) => Math.max(max, p.order ?? -1), -1) + 1;
      const id = crypto.randomUUID();
      await store.put("project", id, { name: String(name || "").trim(), order });
      return id;
    },

    // Tombstones the project record only. A task's `project` field is
    // never touched, never cleared -- it keeps carrying the (now stale) id.
    // Projects are labels, not containers (spec §2.5): a task's existence
    // never depends on the label existing. The view treats an id that no
    // longer resolves to any project the same as "no project."
    async removeProject(id) {
      await store.remove(id);
    },
  };
}
