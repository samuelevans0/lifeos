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

  it("HIDES a future scheduled date -- it belongs to no section at all", () => {
    // The owner's rule: a scheduled date is "I'll do it then", so it should
    // not clutter a list about today until then.
    const out = sectionTasks([t("a", { scheduled: "2026-08-20" })], TODAY);
    for (const section of Object.values(out)) expect(ids(section)).toEqual([]);
  });

  it("NEVER makes a past scheduled date overdue -- it rolls forward to scheduledToday", () => {
    const out = sectionTasks([t("a", { scheduled: "2026-08-01" })], TODAY);
    expect(ids(out.overdue)).toEqual([]);
    expect(ids(out.scheduledToday)).toEqual(["a"]);
  });

  it("lets due beat scheduled when a task has both", () => {
    const out = sectionTasks([t("a", { due: "2026-08-09", scheduled: "2026-08-20" })], TODAY);
    expect(ids(out.overdue)).toEqual(["a"]);
    expect(ids(out.upcoming)).toEqual([]);
  });

  it("shows a task with BOTH dates in the future in upcoming -- the deadline wins", () => {
    // Rule 6 is evaluated before rule 7 deliberately. "Hide scheduled"
    // applies to tasks whose ONLY date is a plan to start; a deadline is
    // the fact worth surfacing either way.
    const out = sectionTasks([t("a", { due: "2026-08-25", scheduled: "2026-08-20" })], TODAY);
    expect(ids(out.upcoming)).toEqual(["a"]);
  });

  it("excludes subtasks from every top-level section", () => {
    // A subtask renders only under its parent. Samuel's explicit choice:
    // an overdue subtask does NOT appear in Overdue.
    const out = sectionTasks(
      [t("parent"), t("child", { parentId: "parent", due: "2026-08-01" })],
      TODAY,
    );
    expect(ids(out.overdue)).toEqual([]);
    expect(ids(out.projects)).toEqual(["parent"]);
  });

  it("keeps a future due date visible, in upcoming", () => {
    // A due date is a deadline. Hiding it until the day it is already due
    // means finding out too late -- so only SCHEDULED dates get hidden.
    const out = sectionTasks([t("a", { due: "2026-08-20" })], TODAY);
    expect(ids(out.upcoming)).toEqual(["a"]);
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

  it("sorts upcoming soonest first", () => {
    const out = sectionTasks(
      [t("far", { due: "2026-09-01" }), t("near", { due: "2026-08-12" })],
      TODAY,
    );
    expect(ids(out.upcoming)).toEqual(["near", "far"]);
  });

  it("places each task in AT MOST one section, and hides future-scheduled", () => {
    const tasks = [
      t("a", { due: "2026-08-01" }),         // overdue
      t("b", { due: TODAY }),                 // dueToday
      t("c", { scheduled: TODAY }),           // scheduledToday
      t("d", { due: "2026-09-01" }),          // upcoming
      t("e"),                                 // projects
      t("f", { scheduled: "2026-09-01" }),    // HIDDEN -- belongs nowhere
      t("g", { parentId: "e" }),              // HIDDEN -- renders under its parent
    ];
    const out = sectionTasks(tasks, TODAY);

    // Count appearances across all sections. Catches duplication AND
    // dropping, which a plain length check would let cancel each other out.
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
    expect(counts["g"]).toBeUndefined();

    expect(where["a"]).toBe("overdue");
    expect(where["b"]).toBe("dueToday");
    expect(where["c"]).toBe("scheduledToday");
    expect(where["d"]).toBe("upcoming");
    expect(where["e"]).toBe("projects");
  });

  it("scheduled-today beats a FUTURE due date -- it is what you meant to do today", () => {
    // Branching on due first made this land in upcoming, so a task you
    // planned to start today disappeared from today's list because it also
    // had a deadline later in the week. Spec section 4.1 rule 5 before 6.
    const out = sectionTasks([t("a", { scheduled: TODAY, due: "2026-08-14" })], TODAY);
    expect(ids(out.scheduledToday)).toEqual(["a"]);
    expect(ids(out.upcoming)).toEqual([]);
  });

  it("a PAST scheduled date with a future due date still rolls forward to today", () => {
    const out = sectionTasks([t("a", { scheduled: "2026-08-01", due: "2026-08-14" })], TODAY);
    expect(ids(out.scheduledToday)).toEqual(["a"]);
  });

  it("overdue still beats a scheduled date that has arrived", () => {
    const out = sectionTasks([t("a", { scheduled: TODAY, due: "2026-08-01" })], TODAY);
    expect(ids(out.overdue)).toEqual(["a"]);
    expect(ids(out.scheduledToday)).toEqual([]);
  });
});
