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
import { createTasksModel } from "../../client/ui/tasks.js";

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
    const scheduled = await model.add({ title: "Scheduled", scheduled: "2026-08-20" });
    const inProjects = await model.add({ title: "Someday" });

    const sections = await model.sections(TODAY);
    expect(sections.overdue.map((t) => t.id)).toEqual([overdue]);
    expect(sections.dueToday.map((t) => t.id)).toEqual([dueToday]);
    expect(sections.scheduledToday.map((t) => t.id)).toEqual([scheduledToday]);
    expect(sections.scheduled.map((t) => t.id)).toEqual([scheduled]);
    expect(sections.projects.map((t) => t.id)).toEqual([inProjects]);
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
