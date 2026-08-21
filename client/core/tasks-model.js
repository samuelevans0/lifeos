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
import { orderBetween, renormalize, OrderPrecisionError } from "./order.js";
import { nextOccurrence } from "./repeat.js";
// normaliseReminders throws ReminderValidationError, which extends Error but is
// NOT RepeatValidationError -- assertValidTaskExtras re-throws it as the latter
// so the task form still has exactly one class to catch.
import { normaliseReminders, ReminderValidationError } from "./reminders.js";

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

const TASK_TIME_RE = /^\d{2}:\d{2}$/;

// Phase 4. A task may carry a time, which is what makes "remind me at the time
// of" mean anything for a task at all -- without one there is nothing to count
// back from. It attaches to whichever date the task shows on (due beats
// scheduled), the same rule buildAgendaIndex applies.
//
// Same family as assertRepeatHasAnchorDate above, and blocked the same way: a
// task with reminders and no date can never fire one, and would sit there
// looking configured forever.
function assertValidTaskExtras(body) {
  if (body.at && !TASK_TIME_RE.test(body.at)) {
    throw new RepeatValidationError("That time isn't a time.");
  }
  if (body.at && !body.due && !body.scheduled) {
    throw new RepeatValidationError("A task needs a due or scheduled date before it can have a time.");
  }
  if (Array.isArray(body.reminders) && body.reminders.length > 0) {
    if (!body.due && !body.scheduled) {
      throw new RepeatValidationError("A task needs a due or scheduled date to be reminded about.");
    }
    try {
      normaliseReminders(body.reminders, !body.at);
    } catch (err) {
      if (err instanceof ReminderValidationError) throw new RepeatValidationError(err.message);
      throw err;
    }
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

// Two tasks' order values are only comparable within one sibling group:
// same project AND same parent. A subtask of A and a subtask of B can both
// legitimately sit at order 0, and that means nothing across the two.
// Two tasks' order values are only comparable within one sibling group:
// same project AND same parent. A subtask of A and a subtask of B can both
// legitimately sit at order 0, and that means nothing across the two.
function sameGroup(a, b) {
  return (a.project ?? null) === (b.project ?? null)
      && (a.parentId ?? null) === (b.parentId ?? null);
}

export function createTasksModel(store) {
  async function readTasks() {
    const rows = await store.list("task");
    return rows.map(toRecord);
  }

  // The order a new row should take at the end of a group.
  async function nextOrderIn(project, parentId) {
    const tasks = await readTasks();
    const siblings = tasks.filter(
      (t) => (t.project ?? null) === (project ?? null) && (t.parentId ?? null) === (parentId ?? null),
    );
    return siblings.reduce((max, t) => Math.max(max, t.order ?? 0), -1) + 1;
  }

  // Every task this app created before today has order: null. Rather than a
  // migration that rewrites the store on read, a group heals itself the
  // first time you drag inside it: if any sibling is missing an order, the
  // whole group is numbered from its current displayed order first.
  async function healGroup(tasks, moved) {
    const siblings = tasks.filter((t) => sameGroup(t, moved));
    if (siblings.every((t) => typeof t.order === "number")) return false;
    const ordered = [...siblings].sort(
      (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || (a.createdAt ?? 0) - (b.createdAt ?? 0),
    );
    for (let i = 0; i < ordered.length; i += 1) {
      const { id, ...body } = ordered[i];
      await store.put("task", id, { ...body, order: i });
    }
    return true;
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
      assertValidTaskExtras(fields);
      const id = crypto.randomUUID();
      await store.put("task", id, {
        title: String(fields.title || "").trim(),
        notes: fields.notes || "",
        due: fields.due || null,
        scheduled: fields.scheduled || null,
        at: fields.at || null,
        reminders: Array.isArray(fields.reminders) ? fields.reminders : [],
        project: fields.project || null,
        parentId,
        // A real position, never null. Every task Phase 1 and Phase 1.1
        // created had order: null, which made all siblings tie -- dragging a
        // row to the bottom landed it at the top, because orderBetween read
        // a null neighbour as "no neighbour". New rows land at the end of
        // their own group.
        order: fields.order ?? (await nextOrderIn(fields.project ?? null, parentId)),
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
      // Merged, not `fields`, for the same reason as the line above: clearing
      // the one date a reminder depended on is only visible in the result.
      assertValidTaskExtras(merged);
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

    // Deleting a parent deletes its checklist. Without this the children
    // survive as records that nothing can ever render again -- sectionTasks
    // skips anything with a parentId, and the view only draws children
    // beneath a parent that is itself rendered. They would be invisible and
    // undeletable, exactly the trap removeProject's "Unknown project" group
    // was written to avoid.
    async remove(id) {
      for (const child of await this.subtasksOf(id)) await store.remove(child.id);
      await store.remove(id);
    },

    // Drag a task onto another task to make it a subtask of it.
    async nestUnder(taskId, parentId) {
      if (taskId === parentId) return;
      const tasks = await readTasks();
      const moved = tasks.find((t) => t.id === taskId);
      const parent = tasks.find((t) => t.id === parentId);
      if (!moved || !parent) return;
      // One level only: a task that already has children cannot become a
      // child itself, and a subtask cannot take children.
      if (parent.parentId) return;
      if (tasks.some((t) => t.parentId === taskId)) return;

      const order = await nextOrderIn(null, parentId);
      const { id: _drop, ...body } = moved;
      // A subtask carries no project of its own -- it belongs to its parent
      // -- and no repeat rule, since the parent's rollover resets it.
      await store.put("task", taskId, {
        ...body, parentId, project: null, repeat: null, order,
      });
    },

    // Drag a subtask out of its parent to promote it back to a top-level
    // task, optionally into a project.
    async unnest(taskId, projectId = null) {
      const tasks = await readTasks();
      const moved = tasks.find((t) => t.id === taskId);
      if (!moved || !moved.parentId) return;
      const order = await nextOrderIn(projectId, null);
      const { id: _drop, ...body } = moved;
      await store.put("task", taskId, { ...body, parentId: null, project: projectId, order });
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
    // Persists a manual position as a fraction between the row's new
    // neighbours -- ONE record written per drag. See client/core/order.js
    // for why a renumber would be wrong on a synced, local-first app.
    async reorder(id, beforeId, afterId) {
      let tasks = await readTasks();
      let moved = tasks.find((t) => t.id === id);
      if (!moved) return;

      // Legacy rows carry no order at all; number the group before trying to
      // find a midpoint in it.
      if (await healGroup(tasks, moved)) {
        tasks = await readTasks();
        moved = tasks.find((t) => t.id === id);
        if (!moved) return;
      }

      const orderOf = (list, otherId) =>
        otherId === null || otherId === undefined
          ? null
          : (list.find((t) => t.id === otherId)?.order ?? null);

      let next;
      try {
        next = orderBetween(orderOf(tasks, beforeId), orderOf(tasks, afterId));
      } catch (err) {
        if (!(err instanceof OrderPrecisionError)) throw err;

        // Gap exhausted. Respread THIS sibling group only, then retry once.
        // Roughly 30 consecutive drops into the same gap are needed to get
        // here, so this is a correctness backstop rather than a hot path.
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

    // Dragging a task onto a project group is how assignment happens -- the
    // add form no longer has a project field at all. Lands at the end of the
    // target group.
    async moveToProject(taskId, projectId) {
      const tasks = await readTasks();
      const moved = tasks.find((t) => t.id === taskId);
      if (!moved) return;
      // A subtask belongs to its parent, not to a project directly.
      if (moved.parentId) return;

      const target = projectId || null;
      const siblings = tasks.filter(
        (t) => t.id !== taskId && !t.parentId && (t.project ?? null) === target,
      );
      const last = siblings.reduce((max, t) => Math.max(max, t.order ?? 0), -1);

      const { id: _drop, ...body } = moved;
      await store.put("task", taskId, { ...body, project: target, order: last + 1 });
    },

    // Same fractional scheme as reorder, over the project records.
    async reorderProject(id, beforeId, afterId) {
      const projects = await readProjects();
      const moved = projects.find((p) => p.id === id);
      if (!moved) return;

      const orderOf = (list, otherId) =>
        otherId === null || otherId === undefined
          ? null
          : (list.find((p) => p.id === otherId)?.order ?? null);

      let next;
      try {
        next = orderBetween(orderOf(projects, beforeId), orderOf(projects, afterId));
      } catch (err) {
        if (!(err instanceof OrderPrecisionError)) throw err;
        for (const { id: pid, order } of renormalize(projects)) {
          const row = projects.find((p) => p.id === pid);
          const { id: _drop, ...body } = row;
          await store.put("project", pid, { ...body, order });
        }
        const fresh = await readProjects();
        next = orderBetween(orderOf(fresh, beforeId), orderOf(fresh, afterId));
      }

      const { id: _drop, ...body } = moved;
      await store.put("project", id, { ...body, order: next });
    },

    async removeProject(id) {
      await store.remove(id);
    },
  };
}
