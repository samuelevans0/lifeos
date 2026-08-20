// createTasksModel(store) -- the pure-ish, store-backed model behind the
// Tasks card (client/ui/tasks.js). Sectioning is never re-derived here: the
// model composes sectionTasks (client/core/sort-tasks.js) and nextOccurrence
// (client/core/repeat.js), the same two functions the task brief names as
// this file's sole consumption surface for those concerns. Same
// freshStore-per-test pattern as tests/client/habits-model.test.js, so
// fake-indexeddb state from one test can never leak into another.
import { describe, it, expect } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createTasksModel, RepeatValidationError } from "../../client/core/tasks-model.js";
import { repeatFormValues, repeatFromFormValues, REPEAT_KINDS } from "../../client/ui/task-form.js";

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

  it("a repeating task is rescheduled, not completed away (completedAt stays null, due advances)", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({
      title: "Water plants",
      due: "2026-08-10",
      repeat: { kind: "days", n: 1, anchor: "date" },
    });

    await model.complete(id, TODAY);

    const row = await store.get(id);
    expect(row.body.completedAt).toBeNull();
    expect(row.body.due).toBe("2026-08-11");
  });

  it("a completion-anchored repeat anchors to today, not to the old due date", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({
      title: "Water plants",
      due: "2026-08-01",
      repeat: { kind: "days", n: 3, anchor: "completion" },
    });

    await model.complete(id, "2026-08-10");

    const row = await store.get(id);
    // completion anchor: today (08-10) + 3 = 08-13, NOT old due (08-01) + 3 = 08-04.
    expect(row.body.due).toBe("2026-08-13");
  });

  it("a scheduled date advances too when there is no due date", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({
      title: "Review budget",
      scheduled: "2026-08-10",
      repeat: { kind: "weeks", n: 1, anchor: "date" },
    });

    await model.complete(id, TODAY);

    const row = await store.get(id);
    expect(row.body.completedAt).toBeNull();
    expect(row.body.due).toBeNull();
    expect(row.body.scheduled).toBe("2026-08-17");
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

describe("sections()", () => {
  it("the five sections order correctly with one task in each", async () => {
    const { model } = await freshModel();
    const overdue = await model.add({ title: "Overdue", due: "2026-08-01" });
    const dueToday = await model.add({ title: "Due today", due: TODAY });
    const scheduledToday = await model.add({ title: "Scheduled today", scheduled: TODAY });
    const upcoming = await model.add({ title: "Upcoming", due: "2026-08-20" });
    const inProjects = await model.add({ title: "Someday" });

    const sections = await model.sections(TODAY);
    expect(sections.overdue.map((t) => t.id)).toEqual([overdue]);
    expect(sections.dueToday.map((t) => t.id)).toEqual([dueToday]);
    expect(sections.scheduledToday.map((t) => t.id)).toEqual([scheduledToday]);
    // Was a future SCHEDULED task; those are now hidden until their day, so
    // the fifth visible section is driven by a future DUE date instead.
    expect(sections.upcoming.map((t) => t.id)).toEqual([upcoming]);
    expect(sections.projects.map((t) => t.id)).toEqual([inProjects]);
  });

  it("a future scheduled task reaches the model but appears in no section", async () => {
    // The behaviour the test above used to assert, kept as an explicit pin
    // rather than silently dropped: the record still exists and syncs, it
    // simply renders nowhere until its day.
    const { model } = await freshModel();
    const hidden = await model.add({ title: "Later", scheduled: "2026-08-20" });

    const all = await model.load();
    expect(all.map((t) => t.id)).toContain(hidden);

    const sections = await model.sections(TODAY);
    for (const section of Object.values(sections)) {
      expect(section.map((t) => t.id)).not.toContain(hidden);
    }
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

  it("a dated project task is lifted into its date section", async () => {
    const { model } = await freshModel();
    const projectId = await model.addProject("Home");
    const id = await model.add({ title: "Mow the lawn", project: projectId, due: TODAY });

    const sections = await model.sections(TODAY);
    expect(sections.dueToday.map((t) => t.id)).toContain(id);
    expect(sections.projects.map((t) => t.id)).not.toContain(id);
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
describe("repeat form round-trip (review fix: editing must not silently drop weekdays/monthlyNth rules)", () => {
  it("every repeat kind spec §3.3 names is reachable from the picker", () => {
    // The exact regression class the review found: a kind implemented by
    // repeat.js but missing from REPEAT_KINDS is unreachable from the
    // product with nothing in the suite catching it.
    const specKinds = ["days", "weekdays", "weeks", "monthlyDate", "monthlyNth", "yearly"];
    const pickerKinds = REPEAT_KINDS.map((k) => k.value).filter(Boolean);
    expect(pickerKinds.sort()).toEqual([...specKinds].sort());
  });

  it("a monthlyNth rule survives populate-then-submit with no changes", () => {
    const rule = { kind: "monthlyNth", n: 1, nth: 2, weekdays: [2], anchor: "date" }; // "2nd Tuesday"
    const values = repeatFormValues(rule); // what buildTaskForm would set the controls to
    expect(repeatFromFormValues(values)).toEqual(rule); // what submitting unchanged would write back
  });

  it("a weekdays rule survives populate-then-submit with no changes", () => {
    const rule = { kind: "weekdays", weekdays: [1, 3, 5], anchor: "completion" };
    const values = repeatFormValues(rule);
    expect(repeatFromFormValues(values)).toEqual(rule);
  });

  it("a days/weeks/monthlyDate/yearly rule still survives the same round trip", () => {
    const rule = { kind: "monthlyDate", n: 1, anchor: "date" };
    const values = repeatFormValues(rule);
    expect(repeatFromFormValues(values)).toEqual(rule);
  });

  it("monthlyNth's weekday select expresses exactly one weekday, matching repeat.js reading only weekdays[0]", () => {
    // If a task somehow arrived with more than one weekday (shouldn't
    // happen via this editor, but a malformed/legacy row could), populating
    // the form must not silently multiply or lose data -- it collapses to
    // the one repeat.js will actually read.
    const rule = { kind: "monthlyNth", n: 1, nth: 1, weekdays: [4, 0, 2], anchor: "date" };
    const values = repeatFormValues(rule);
    expect(values.weekday).toBe(4);
    expect(repeatFromFormValues(values).weekdays).toEqual([4]);
  });
});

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
describe("weekdays repeat validation (review fix round 2: an empty selection must never persist)", () => {
  it("repeatFromFormValues throws rather than producing a rule with an empty weekdays array", () => {
    expect(() =>
      repeatFromFormValues({ kind: "weekdays", n: 1, anchor: "date", weekdays: [], nth: 1, weekday: 0 }),
    ).toThrow(RepeatValidationError);
  });

  it("no code path through the model can persist { kind: 'weekdays', weekdays: [] }", async () => {
    const { model, store } = await freshModel();

    // Creating a task with the invalid shape directly (bypassing the
    // editor entirely, as a future import/sync path or a test might):
    // rejected, and nothing is written.
    await expect(
      model.add({ title: "Take out recycling", repeat: { kind: "weekdays", weekdays: [] } }),
    ).rejects.toThrow(RepeatValidationError);
    expect(await store.list("task")).toHaveLength(0);

    // Editing an existing, validly-repeating task INTO the invalid shape
    // is rejected the same way -- and the task's original rule is left
    // untouched, not partially overwritten.
    const id = await model.add({
      title: "Take out recycling",
      due: TODAY, // required since the anchor-date guard added below
      repeat: { kind: "days", n: 1, anchor: "date" },
    });
    await expect(
      model.update(id, { repeat: { kind: "weekdays", weekdays: [] } }),
    ).rejects.toThrow(RepeatValidationError);
    const row = await store.get(id);
    expect(row.body.repeat).toEqual({ kind: "days", n: 1, anchor: "date" });
  });
});

// Review finding (final whole-branch review, item 4 -- IMPORTANT): with
// both due and scheduled null, completeTask's `due: body.due ? next :
// null, scheduled: body.scheduled ? next : null` writes null right back
// out even though nextOccurrence computed a real date -- each ternary only
// rolls forward a field that was ALREADY populated. Reachable in one step:
// add a task, pick "Every N days," leave both dates blank -- ticking the
// checkbox then leaves completedAt null and both dates null, forever, with
// no error at any step. Fix chosen: block the save (assertRepeatHasAnchorDate
// in client/ui/tasks.js), the same way the empty-weekdays shape above is
// blocked, rather than seeding a date the owner never chose.
describe("a repeating task needs an anchor date (review fix: block, don't silently strand)", () => {
  it("model.add() rejects a repeat rule with neither a due nor a scheduled date", async () => {
    const { model, store } = await freshModel();

    await expect(
      model.add({ title: "Take vitamins", repeat: { kind: "days", n: 1, anchor: "date" } }),
    ).rejects.toThrow(RepeatValidationError);
    expect(await store.list("task")).toHaveLength(0);
  });

  it("model.add() allows a repeat rule when scheduled alone is set (due is not required specifically)", async () => {
    const { model } = await freshModel();

    const id = await model.add({
      title: "Take vitamins",
      scheduled: TODAY,
      repeat: { kind: "days", n: 1, anchor: "date" },
    });
    expect(id).toBeDefined();
  });

  it("model.update() rejects clearing both dates out from under an existing repeat rule", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({
      title: "Take vitamins",
      due: TODAY,
      repeat: { kind: "days", n: 1, anchor: "date" },
    });

    await expect(model.update(id, { due: null, scheduled: null })).rejects.toThrow(RepeatValidationError);

    // Rejected, and the task's original due date is untouched.
    const row = await store.get(id);
    expect(row.body.due).toBe(TODAY);
  });

  it("model.update() rejects adding a repeat rule to a task that has no dates at all", async () => {
    const { model, store } = await freshModel();
    const id = await model.add({ title: "Someday" }); // no due, no scheduled, no repeat

    await expect(
      model.update(id, { repeat: { kind: "days", n: 1, anchor: "date" } }),
    ).rejects.toThrow(RepeatValidationError);

    const row = await store.get(id);
    expect(row.body.repeat).toBeNull();
  });

  // This is the actual bug the guard prevents, demonstrated end to end: if
  // the guard did not exist and this shape were somehow persisted anyway,
  // completing the task would leave it completely unchanged forever. The
  // guard's job is to make sure this shape can never be written in the
  // first place (pinned above); this test documents WHY that matters.
  it("documents the failure the guard prevents: an (hypothetically) undated repeating task would never advance on completion", async () => {
    const { model, store } = await freshModel();
    // Bypass the model's own add() guard to write the bad shape directly to
    // the store, the way a pre-fix client (or a future buggy import path)
    // could have -- this isolates completeTask's own behavior from the
    // guard that now prevents this shape from ever reaching it normally.
    const id = "undated-repeat";
    await store.put("task", id, {
      title: "Take vitamins",
      notes: "",
      due: null,
      scheduled: null,
      project: null,
      repeat: { kind: "days", n: 1, anchor: "date" },
      completedAt: null,
      createdAt: Date.now(),
    });

    await model.complete(id, TODAY);

    const row = await store.get(id);
    // The exact bug: nextOccurrence computed a real date, but both
    // ternaries discarded it because neither field started populated --
    // completedAt stays null and both dates stay null, so the task is
    // indistinguishable from before completion and can never be checked
    // off again with any visible effect.
    expect(row.body.completedAt).toBeNull();
    expect(row.body.due).toBeNull();
    expect(row.body.scheduled).toBeNull();
  });
});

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

  it("resets subtasks to unchecked when a repeating parent rolls over", async () => {
    const { model } = await freshModel();
    const parent = await model.add({
      title: "Newsletter",
      due: TODAY,
      repeat: { kind: "days", n: 1, anchor: "date" },
    });
    const child = await model.add({ title: "Write", parentId: parent });
    await model.complete(child, TODAY);

    await model.complete(parent, TODAY);

    const rows = await model.load();
    expect(rows.find((r) => r.id === parent).completedAt).toBeFalsy(); // rolled forward
    expect(rows.find((r) => r.id === child).completedAt).toBeFalsy();  // reset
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
