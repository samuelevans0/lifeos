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
// Phase 5 took every dated field off a task. The owner had 22 open tasks and
// not one carried a due date, a scheduled date, a repeat rule or a time -- he
// had never used any of it. Anything with a WHEN is a reminder now
// (client/core/reminders-model.js); a task is a thing to do, with projects
// and subtasks and no claim about when.
//
// What that deleted from here: assertRepeatHasAnchorDate, assertValidTaskExtras,
// assertValidRepeat, and completeTask's whole reschedule branch. The repeat
// CONTROLS were not deleted -- client/ui/repeat-controls.js moved to the
// reminder form, which is what Phase 4 extracted it for.
import { sectionTasks } from "./sort-tasks.js";
import { orderBetween, renormalize, OrderPrecisionError } from "./order.js";

function toRecord(row) {
  return { id: row.id, ...row.body };
}

// Thrown for repeat input that is well-formed enough to reach validation
// but must never be persisted -- a distinct class from a plain Error so
// callers (the form's submit handler, tests) can tell "this is a
// validation failure to show the user" apart from anything unexpected.
// Still exported and still used: repeat-controls.js throws it from
// repeatFromFormValues, and the reminder form catches it. The model-side
// guards that also used it are gone with the dated task fields.
export class RepeatValidationError extends Error {}

// completeTask(store, task). `task` is a store row ({id, body, ...}), the
// shape store.get(id) returns, not a flattened record.
export async function completeTask(store, task) {
  // A task no longer repeats, so this no longer forks. The return value stays
  // -- mountTasks branches on it to decide what to do with a parent's
  // subtasks, and "rescheduled" is simply never returned any more.
  await store.put("task", task.id, { ...task.body, completedAt: Date.now() });
  return "completed";
}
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

      const id = crypto.randomUUID();
      await store.put("task", id, {
        title: String(fields.title || "").trim(),
        notes: fields.notes || "",
        project: fields.project || null,
        parentId,
        // A real position, never null. Every task Phase 1 and Phase 1.1
        // created had order: null, which made all siblings tie -- dragging a
        // row to the bottom landed it at the top, because orderBetween read
        // a null neighbour as "no neighbour". New rows land at the end of
        // their own group.
        order: fields.order ?? (await nextOrderIn(fields.project ?? null, parentId)),
        repeat,
        // On the To-do card rather than the Tasks list. Subtasks follow their
        // parent and never carry the flag themselves.
        todo: parentId ? false : Boolean(fields.todo),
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
      const row = await store.get(id);
      if (!row) return;
      const merged = { ...row.body, ...fields };
      // Checked against the MERGED result, not just the incoming `fields` --
      // an update that only touches `repeat` (adding one to an already-dated
      // task) or only touches `due`/`scheduled` (clearing the one date a
      // repeating task depended on) must both be caught, and neither is
      // visible from `fields` alone.
      await store.put("task", id, merged);
    },

    // Moves a top-level task between the Tasks list and the To-do card. It
    // keeps its project and order, so sending it back puts it where it was.
    async setTodo(id, todo) {
      const row = await store.get(id);
      if (!row || row.type !== "task" || row.body.parentId) return false;
      // Every drop onto a Tasks list calls this, so skip the no-op write.
      // Returns whether anything changed.
      if (Boolean(row.body.todo) === Boolean(todo)) return false;
      await store.put("task", id, { ...row.body, todo: Boolean(todo) });
      return true;
    },

    // The To-do card's list: every open top-level task (2026-12-15: the Tasks
    // card is gone, its tasks joined the bottom of this list). Flagged ones
    // first, then the rest in the order the Tasks card showed them: no project,
    // then each project in its order.
    async todos() {
      const projectRank = new Map((await readProjects()).map((p, i) => [p.id, i + 1]));
      const rank = (t) => (t.project ? projectRank.get(t.project) ?? Infinity : 0);
      return (await readTasks())
        .filter((t) => !t.parentId && !t.completedAt)
        .sort((a, b) => Number(!a.todo) - Number(!b.todo)
          || (a.todo ? 0 : rank(a) - rank(b))
          || (a.order ?? 0) - (b.order ?? 0)
          || (a.createdAt ?? 0) - (b.createdAt ?? 0));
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

      const verdict = await completeTask(store, row);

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
      // -- and no repeat rule, since the parent's rollover resets it. Nor a
      // To-do flag: a to-do dragged onto a task leaves the To-do card.
      await store.put("task", taskId, {
        ...body, parentId, project: null, repeat: null, order, todo: false,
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
