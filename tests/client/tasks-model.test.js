// createTasksModel(store) -- the pure-ish, store-backed model behind the
// Tasks card (client/ui/tasks.js).
//
// Phase 5 took every dated field off a task, so most of what this file used to
// pin is gone with it: repeat rules, anchor dates, the five dated sections and
// the reschedule-on-complete fork. What is left is structure -- projects,
// subtasks, manual ordering, nesting -- which is what a task actually is now.
// The repeat-rule round trip moved to tests/client/repeat-round-trip.test.js,
// which imports from the module that owns it.
//
// Same freshStore-per-test pattern as tests/client/habits-model.test.js, so
// fake-indexeddb state from one test can never leak into another.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createTasksModel } from "../../client/core/tasks-model.js";

let dbCounter = 0;
async function freshModel(deviceId = "dev-a") {
  const db = await openDb(`test-tasks-${dbCounter++}`);
  const store = createStore({ db, deviceId });
  return { model: createTasksModel(store), store };
}

const TODAY = "2026-08-10";

describe("complete()", () => {
  it("a one-time task disappears from every section", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Pay rent", due: TODAY });

    await model.complete(id, TODAY);

    const sections = await model.sections(TODAY);
    for (const [name, tasks] of Object.entries(sections)) {
      expect(tasks.some((t) => t.id === id), `still present in ${name}`).toBe(false);
    }
  });

  it("a repeating task with an unrecognised rule completes rather than looping forever", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({
      title: "Mystery task",
      due: TODAY,
      repeat: { kind: "orbital-decay" },
    });

    await model.complete(id, TODAY);

    const row = await store.get(id);
    expect(row.body.completedAt).not.toBeNull();
    expect(typeof row.body.completedAt).toBe("number");
  });
});

describe("projects as labels", () => {
  it("a project is created by naming it, with no tasks required", async () => {
    const { model } = await freshModel();
    const id = await model.addProject("Home");

    const projects = await model.projects();
    expect(projects.find((p) => p.id === id)?.name).toBe("Home");
  });

  it("an undated project task stays in projects", async () => {
    const { model } = await freshModel();
    const projectId = await model.addProject("Home");
    const id = await model.add({ title: "Fix the fence", project: projectId });

    const sections = await model.sections(TODAY);
    expect(sections.projects.map((t) => t.id)).toContain(id);
  });

  it("deleting a project orphans its tasks rather than deleting them", async () => {
    const { model, store } = await freshModel();
    const projectId = await model.addProject("Home");
    const id = await model.add({ title: "Fix the fence", project: projectId });

    await model.removeProject(projectId);

    const row = await store.get(id);
    expect(row).toBeDefined(); // the task itself still exists
    expect(row.body.project).toBe(projectId); // still carries the (now stale) project id

    const projects = await model.projects();
    expect(projects.find((p) => p.id === projectId)).toBeUndefined(); // the project itself is gone
  });
});

// Beyond the brief's ten -- review round 1 findings. (1) Only four of the
// six spec-§3.3 repeat kinds were reachable from the editor's picker; two
// fix rounds' worth of monthlyNth work in repeat.js was unreachable from
// the product. (2) A sharper consequence the reviewer found: because the
// picker had no <option> for "weekdays"/"monthlyNth", opening the editor
// on a task of either kind and hitting Save with no changes silently wrote
// `repeat: null` -- `select.value = <value with no matching option>`
// resolves to "", and the submit handler treated empty as "no repeat".
// These tests pin the fix at the same pure-function boundary buildTaskForm
// itself now uses for both initializing and serializing the repeat
// controls (repeatFormValues/repeatFromFormValues, client/ui/tasks.js),
// so the round trip is provable without a live DOM (this codebase
// deliberately has no jsdom -- Task 13's documented decision).
describe("load()", () => {
  it("returns the full raw task list -- the editor's source for a task's current fields when opening it for edit", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Draft the newsletter", due: "2026-08-15" });

    const tasks = await model.load();

    expect(tasks.find((t) => t.id === id)?.title).toBe("Draft the newsletter");
  });
});

// Review round 2 finding: the round-1 fix let a "weekdays" repeat rule with
// NO day checked reach repeatFromFormValues, which returned
// {kind:"weekdays", weekdays:[]}. repeat.js's nextOccurrence returns null
// for an empty weekdays array, and completeTask treats a null next
// occurrence as "complete the task, don't reschedule" -- so a task saved
// this way would silently stop repeating forever the first time it's
// checked off, with nothing telling the owner it happened. Same failure
// family as round 1's finding 2 (editing silently drops a repeat rule),
// one layer deeper: this time the picker HAS the right option, but an
// empty selection within it is just as destructive as no option existing.
describe("subtasks", () => {
  it("rejects a subtask of a subtask -- nesting is one level", async () => {
    const { model } = await freshModel();
    const parent = await model.add({ title: "P" });
    const child = await model.add({ title: "C", parentId: parent });
    await expect(model.add({ title: "G", parentId: child })).rejects.toThrow(/one level/i);
  });

  it("rejects a subtask of a task that does not exist", async () => {
    const { model } = await freshModel();
    await expect(model.add({ title: "C", parentId: "nope" })).rejects.toThrow(/not found/i);
  });

  it("strips a repeat rule from a subtask -- the parent's rollover owns it", async () => {
    const { model } = await freshModel();
    const parent = await model.add({ title: "P" });
    const child = await model.add({
      title: "C",
      parentId: parent,
      due: "2026-08-20",
      repeat: { kind: "days", n: 1, anchor: "date" },
    });
    const rows = await model.load();
    expect(rows.find((r) => r.id === child).repeat).toBeNull();
  });

  it("completing a parent closes out its open children", async () => {
    const { model } = await freshModel();
    const parent = await model.add({ title: "P" });
    const a = await model.add({ title: "A", parentId: parent });
    const b = await model.add({ title: "B", parentId: parent });

    await model.complete(parent, TODAY);

    const rows = await model.load();
    expect(rows.find((r) => r.id === a).completedAt).toBeTruthy();
    expect(rows.find((r) => r.id === b).completedAt).toBeTruthy();
  });

  it("un-completing a parent does NOT reopen its children", async () => {
    // A child finished on its own merits must survive someone reversing an
    // accidental tick on the parent. Cascading down but never up is the rule.
    const { model } = await freshModel();
    const parent = await model.add({ title: "P" });
    const child = await model.add({ title: "C", parentId: parent });

    await model.complete(parent, TODAY);
    await model.uncomplete(parent);

    const rows = await model.load();
    expect(rows.find((r) => r.id === parent).completedAt).toBeFalsy();
    expect(rows.find((r) => r.id === child).completedAt).toBeTruthy();
  });

  it("completing the last child does NOT complete the parent", async () => {
    const { model } = await freshModel();
    const parent = await model.add({ title: "P" });
    const child = await model.add({ title: "C", parentId: parent });

    await model.complete(child, TODAY);

    const rows = await model.load();
    expect(rows.find((r) => r.id === parent).completedAt).toBeFalsy();
  });

  it("subtasksOf returns only that parent's children, in manual order", async () => {
    const { model } = await freshModel();
    const p1 = await model.add({ title: "P1" });
    const p2 = await model.add({ title: "P2" });
    const second = await model.add({ title: "second", parentId: p1, order: 1 });
    const first = await model.add({ title: "first", parentId: p1, order: 0 });
    await model.add({ title: "other", parentId: p2, order: 0 });

    const kids = await model.subtasksOf(p1);
    expect(kids.map((k) => k.id)).toEqual([first, second]);
  });
});

describe("manual ordering", () => {
  it("places a reordered task between its new neighbours", async () => {
    const { model } = await freshModel();
    const a = await model.add({ title: "A", order: 0 });
    const b = await model.add({ title: "B", order: 1 });
    const c = await model.add({ title: "C", order: 2 });

    await model.reorder(c, a, b); // drop C between A and B

    const rows = await model.load();
    const orderOf = (id) => rows.find((r) => r.id === id).order;
    expect(orderOf(c)).toBeGreaterThan(orderOf(a));
    expect(orderOf(c)).toBeLessThan(orderOf(b));
  });

  it("writes exactly ONE record per reorder", async () => {
    // The whole point of fractional ordering: a renumber would touch every
    // sibling and, on two devices offline, produce a merge LWW cannot
    // resolve.
    const { model, store } = await freshModel();
    const a = await model.add({ title: "A", order: 0 });
    const b = await model.add({ title: "B", order: 1 });
    const c = await model.add({ title: "C", order: 2 });

    // Compared by BODY, not updated_at: three writes inside one millisecond
    // share a timestamp, so a timestamp check reports "nothing moved" even
    // when everything did.
    const snap = (rows) => new Map(rows.map((r) => [r.id, JSON.stringify(r.body)]));
    const before = snap(await store.list("task"));
    await model.reorder(c, a, b);
    const after = snap(await store.list("task"));

    const changed = [...after].filter(([id, body]) => before.get(id) !== body).map(([id]) => id);
    expect(changed).toEqual([c]);
  });

  it("renormalizes only the moved task's own sibling group", async () => {
    // The previous version of this test asserted the renormalize path and
    // never entered it: it dropped at a list END, and orderBetween(x, null)
    // simply returns x+1 without ever consulting the gap. The branch had
    // ZERO coverage while appearing to be pinned. To reach it the drop must
    // land BETWEEN two neighbours whose gap is already exhausted.
    const { model, store } = await freshModel();
    const p1 = await model.addProject("One");
    const p2 = await model.addProject("Two");
    const a = await model.add({ title: "A", project: p1, order: 1 });
    const b = await model.add({ title: "B", project: p1, order: 1 + 1e-12 });
    const c = await model.add({ title: "C", project: p1, order: 5 });
    const other = await model.add({ title: "Other", project: p2, order: 1 });

    await model.reorder(c, a, b); // between a and b -- gap is 1e-12, unusable

    const rows = await model.load();
    const orderOf = (id) => rows.find((r) => r.id === id).order;

    // The group was respread, and C actually landed between A and B.
    expect(orderOf(c)).toBeGreaterThan(orderOf(a));
    expect(orderOf(c)).toBeLessThan(orderOf(b));
    // The OTHER project was not touched by p1's respread.
    expect(orderOf(other)).toBe(1);
  });

  it("moveToProject files a task at the end of the target group", async () => {
    const { model } = await freshModel();
    const p = await model.addProject("Home");
    await model.add({ title: "existing", project: p, order: 5 });
    const moved = await model.add({ title: "moved" });

    await model.moveToProject(moved, p);

    const rows = await model.load();
    const row = rows.find((r) => r.id === moved);
    expect(row.project).toBe(p);
    expect(row.order).toBe(6);
  });

  it("moveToProject with null un-files a task", async () => {
    const { model } = await freshModel();
    const p = await model.addProject("Home");
    const t = await model.add({ title: "T", project: p });

    await model.moveToProject(t, null);

    const rows = await model.load();
    expect(rows.find((r) => r.id === t).project).toBeNull();
  });

  it("refuses to file a SUBTASK into a project", async () => {
    // A subtask belongs to its parent. Letting it carry a project too would
    // put it in two places in the tree at once.
    const { model } = await freshModel();
    const p = await model.addProject("Home");
    const parent = await model.add({ title: "P" });
    const child = await model.add({ title: "C", parentId: parent });

    await model.moveToProject(child, p);

    const rows = await model.load();
    expect(rows.find((r) => r.id === child).project).toBeNull();
  });
});

describe("order is always a real number", () => {
  it("gives every new task a position instead of null", async () => {
    // The Critical: every task Phase 1 and 1.1 created had order: null, so
    // all siblings tied and orderBetween read a null neighbour as "no
    // neighbour" -- dragging a row to the bottom landed it at the top.
    const { model } = await freshModel();
    const a = await model.add({ title: "A" });
    const b = await model.add({ title: "B" });
    const rows = await model.load();
    expect(typeof rows.find((r) => r.id === a).order).toBe("number");
    expect(rows.find((r) => r.id === b).order)
      .toBeGreaterThan(rows.find((r) => r.id === a).order);
  });

  it("numbers a legacy group with null orders on the first drag", async () => {
    const { model, store } = await freshModel();
    const a = await model.add({ title: "A" });
    const b = await model.add({ title: "B" });
    const c = await model.add({ title: "C" });

    // Simulate live data written before `order` existed. createdAt is given
    // DISTINCT values on purpose: the heal falls back to it when orders tie,
    // and without that this test would depend on IndexedDB iteration order,
    // which is nondeterministic with random UUID keys. (It was written that
    // way first and passed roughly two runs in three.)
    const stamps = { [a]: 1000, [b]: 2000, [c]: 3000 };
    for (const id of [a, b, c]) {
      const row = await store.get(id);
      await store.put("task", id, { ...row.body, order: null, createdAt: stamps[id] });
    }

    await model.reorder(c, null, a); // drag C to the top

    const rows = await model.load();
    const orderOf = (id) => rows.find((r) => r.id === id).order;

    // Every row now carries a real, distinct position.
    const orders = [a, b, c].map(orderOf);
    for (const o of orders) expect(typeof o).toBe("number");
    expect(new Set(orders).size).toBe(3);

    // The heal ordered by createdAt, and C then moved to the front.
    expect(orderOf(c)).toBeLessThan(orderOf(a));
    expect(orderOf(a)).toBeLessThan(orderOf(b));
  });
});

describe("nesting by drag", () => {
  it("nestUnder makes a task a subtask and clears its project", async () => {
    const { model } = await freshModel();
    const proj = await model.addProject("Home");
    const parent = await model.add({ title: "Parent" });
    const child = await model.add({ title: "Child", project: proj });

    await model.nestUnder(child, parent);

    const row = (await model.load()).find((r) => r.id === child);
    expect(row.parentId).toBe(parent);
    // It belongs to its parent now; carrying a project too would put it in
    // two places in the tree at once.
    expect(row.project).toBeNull();
  });

  it("refuses to nest a task that already has children", async () => {
    const { model } = await freshModel();
    const a = await model.add({ title: "A" });
    const b = await model.add({ title: "B" });
    await model.add({ title: "A-child", parentId: a });

    await model.nestUnder(a, b); // would make a three-deep tree

    expect((await model.load()).find((r) => r.id === a).parentId).toBeFalsy();
  });

  it("unnest promotes a subtask back to top level, into a project", async () => {
    const { model } = await freshModel();
    const proj = await model.addProject("Home");
    const parent = await model.add({ title: "Parent" });
    const child = await model.add({ title: "Child", parentId: parent });

    await model.unnest(child, proj);

    const row = (await model.load()).find((r) => r.id === child);
    expect(row.parentId).toBeNull();
    expect(row.project).toBe(proj);
  });
});

describe("deleting a parent", () => {
  it("deletes its children rather than orphaning them invisibly", async () => {
    // sectionTasks skips anything with a parentId and the view only draws
    // children under a rendered parent, so an orphan is a record nothing can
    // ever show or delete again.
    const { model } = await freshModel();
    const parent = await model.add({ title: "P" });
    const child = await model.add({ title: "C", parentId: parent });

    await model.remove(parent);

    const rows = await model.load();
    expect(rows.find((r) => r.id === child)).toBeUndefined();
  });
});

describe("to-do flag", () => {
  it("lists every open top-level task: flagged first, then the rest by project order", async () => {
    const { model } = await freshModel();
    const home = await model.addProject("Home");
    const work = await model.addProject("Work");
    const w = await model.add({ title: "Report", project: work });
    const h = await model.add({ title: "Gutter", project: home });
    const loose = await model.add({ title: "Passport" });
    const flagged = await model.add({ title: "Call bank", todo: true });
    const child = await model.add({ title: "Ladder", parentId: h });
    const done = await model.add({ title: "Old" });
    await model.complete(done, TODAY);
    const ids = (await model.todos()).map((t) => t.id);
    expect(ids).toEqual([flagged, loose, h, w]);
    expect(ids).not.toContain(child);
  });

  it("keeps the project when sent back", async () => {
    const { model } = await freshModel();
    const project = await model.addProject("Home");
    const id = await model.add({ title: "Fix gutter", project });
    await model.setTodo(id, true);
    await model.setTodo(id, false);
    expect((await model.load()).find((t) => t.id === id).project).toBe(project);
  });

  it("adds straight to To-do, and a ticked one leaves it", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Call bank", todo: true });
    expect((await model.todos()).map((t) => t.id)).toEqual([id]);
    await model.complete(id, TODAY);
    expect(await model.todos()).toEqual([]);
  });

  it("reports whether setTodo changed anything", async () => {
    const { model } = await freshModel();
    const id = await model.add({ title: "Renew passport" });
    expect(await model.setTodo(id, false)).toBe(false);
    expect(await model.setTodo(id, true)).toBe(true);
    expect(await model.setTodo(id, true)).toBe(false);
  });

  it("takes a to-do off the To-do list when it is nested under a task", async () => {
    const { model } = await freshModel();
    const parent = await model.add({ title: "Move house" });
    const id = await model.add({ title: "Book van", todo: true });
    await model.nestUnder(id, parent);
    expect((await model.load()).find((t) => t.id === id).todo).toBe(false);
    expect((await model.todos()).map((t) => t.id)).toEqual([parent]);
  });

  it("never flags a subtask", async () => {
    const { model } = await freshModel();
    const parent = await model.add({ title: "Move house" });
    const child = await model.add({ title: "Book van", parentId: parent, todo: true });
    await model.setTodo(child, true);
    expect((await model.load()).find((t) => t.id === child).todo).toBe(false);
  });
});
