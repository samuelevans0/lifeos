import { describe, it, expect } from "vitest";
import { sectionTasks } from "../../client/core/sort-tasks.js";

const t = (id, extra = {}) => ({
  id, title: id, due: null, scheduled: null, project: null, completedAt: null, ...extra,
});
const ids = (arr) => arr.map((x) => x.id);
const TODAY = "2026-08-10";

describe("sectionTasks", () => {
  it("puts a past due date in overdue", () => {
    const out = sectionTasks([t("a", { due: "2026-08-09" })], TODAY);
    expect(ids(out.overdue)).toEqual(["a"]);
  });

  it("puts today's due date in dueToday", () => {
    const out = sectionTasks([t("a", { due: TODAY })], TODAY);
    expect(ids(out.dueToday)).toEqual(["a"]);
  });

  it("puts today's scheduled date in scheduledToday", () => {
    const out = sectionTasks([t("a", { scheduled: TODAY })], TODAY);
    expect(ids(out.scheduledToday)).toEqual(["a"]);
  });

  it("puts a future scheduled date in scheduled", () => {
    const out = sectionTasks([t("a", { scheduled: "2026-08-20" })], TODAY);
    expect(ids(out.scheduled)).toEqual(["a"]);
  });

  it("NEVER makes a past scheduled date overdue -- it rolls forward to scheduledToday", () => {
    const out = sectionTasks([t("a", { scheduled: "2026-08-01" })], TODAY);
    expect(ids(out.overdue)).toEqual([]);
    expect(ids(out.scheduledToday)).toEqual(["a"]);
  });

  it("lets due beat scheduled when a task has both", () => {
    const out = sectionTasks([t("a", { due: "2026-08-09", scheduled: "2026-08-20" })], TODAY);
    expect(ids(out.overdue)).toEqual(["a"]);
    expect(ids(out.scheduled)).toEqual([]);
  });

  it("puts a future due date with no scheduled date in scheduled", () => {
    const out = sectionTasks([t("a", { due: "2026-08-20" })], TODAY);
    expect(ids(out.scheduled)).toEqual(["a"]);
  });

  it("puts an undated task with a project in projects", () => {
    const out = sectionTasks([t("a", { project: "p1" })], TODAY);
    expect(ids(out.projects)).toEqual(["a"]);
  });

  it("puts an undated task with NO project in projects too", () => {
    const out = sectionTasks([t("a")], TODAY);
    expect(ids(out.projects)).toEqual(["a"]);
  });

  it("lifts a dated project task out of projects into its date section", () => {
    const out = sectionTasks([t("a", { project: "p1", due: TODAY })], TODAY);
    expect(ids(out.dueToday)).toEqual(["a"]);
    expect(ids(out.projects)).toEqual([]);
  });

  it("excludes completed tasks from every section", () => {
    const out = sectionTasks([t("a", { due: "2026-08-01", completedAt: 123 })], TODAY);
    expect(ids(out.overdue)).toEqual([]);
    expect(ids(out.projects)).toEqual([]);
  });

  it("sorts overdue oldest first", () => {
    const out = sectionTasks(
      [t("new", { due: "2026-08-09" }), t("old", { due: "2026-08-01" })],
      TODAY,
    );
    expect(ids(out.overdue)).toEqual(["old", "new"]);
  });

  it("sorts scheduled soonest first", () => {
    const out = sectionTasks(
      [t("far", { scheduled: "2026-09-01" }), t("near", { scheduled: "2026-08-12" })],
      TODAY,
    );
    expect(ids(out.scheduled)).toEqual(["near", "far"]);
  });

  it("places each task in exactly one section", () => {
    const tasks = [
      t("a", { due: "2026-08-01" }), // overdue
      t("b", { due: TODAY }),         // dueToday
      t("c", { scheduled: TODAY }),   // scheduledToday
      t("d", { scheduled: "2026-09-01" }), // scheduled
      t("e"),                         // projects
    ];
    const out = sectionTasks(tasks, TODAY);

    // Count how many times each task id appears across all sections.
    // Catches both duplication and dropping.
    const taskIdCounts = {};
    const taskToSection = {};
    for (const [sectionName, section] of Object.entries(out)) {
      for (const task of section) {
        taskIdCounts[task.id] = (taskIdCounts[task.id] || 0) + 1;
        taskToSection[task.id] = sectionName;
      }
    }

    // Every input task must appear exactly once.
    for (const task of tasks) {
      expect(taskIdCounts[task.id]).toBe(1);
    }

    // Assert each task lands in the correct section.
    expect(taskToSection["a"]).toBe("overdue");
    expect(taskToSection["b"]).toBe("dueToday");
    expect(taskToSection["c"]).toBe("scheduledToday");
    expect(taskToSection["d"]).toBe("scheduled");
    expect(taskToSection["e"]).toBe("projects");

    // Total count verification (redundant but harmless).
    const total = out.overdue.length + out.dueToday.length + out.scheduledToday.length
      + out.scheduled.length + out.projects.length;
    expect(total).toBe(5);
  });
});
