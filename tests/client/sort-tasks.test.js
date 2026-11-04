// Tasks have no dates since Phase 5, so this file lost most of what it used
// to pin -- five dated buckets and the precedence rules between them.
//
// It is kept rather than deleted because two rules SURVIVED, both of which
// were always about structure rather than dates, and both of which are easy to
// break by accident:
//   - a subtask renders only under its parent, never at the top level
//   - a completed task leaves the list
//
// The dated buckets are still in the return shape and are permanently empty.
// That is deliberate: the view already skips empty sections, so keeping the
// shape meant tasks.js did not have to be rewritten around a new one.
import { describe, it, expect } from "vitest";
import { sectionTasks } from "../../client/core/sort-tasks.js";

const task = (over = {}) => ({
  id: "t", title: "A task", project: null, parentId: null, completedAt: null, ...over,
});

describe("sectionTasks", () => {
  it("puts every open top-level task in projects", () => {
    const out = sectionTasks([task({ id: "a" }), task({ id: "b", project: "p1" })]);
    expect(out.projects.map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("excludes subtasks -- they render under their parent", () => {
    // The owner's explicit choice from Phase 1. Do not "fix" this.
    const out = sectionTasks([task({ id: "parent" }), task({ id: "child", parentId: "parent" })]);
    expect(out.projects.map((t) => t.id)).toEqual(["parent"]);
  });

  it("excludes completed tasks", () => {
    const out = sectionTasks([task({ id: "done", completedAt: 1 }), task({ id: "open" })]);
    expect(out.projects.map((t) => t.id)).toEqual(["open"]);
  });

  it("leaves every dated bucket permanently empty", () => {
    // If one of these ever fills again, something has quietly reintroduced
    // dated tasks -- which is the thing Phase 5 removed.
    const out = sectionTasks([
      task({ id: "a", due: "2020-01-01" }),
      task({ id: "b", scheduled: "2020-01-01" }),
    ]);
    expect(out.overdue).toEqual([]);
    expect(out.dueToday).toEqual([]);
    expect(out.scheduledToday).toEqual([]);
    expect(out.upcoming).toEqual([]);
    // A leftover date on an old record is ignored, not honoured.
    expect(out.projects.map((t) => t.id)).toEqual(["a", "b"]);
  });

  it("returns every bucket even for no tasks at all", () => {
    const out = sectionTasks([]);
    expect(Object.keys(out).sort())
      .toEqual(["dueToday", "overdue", "projects", "scheduledToday", "upcoming"]);
  });

  it("keeps the given order -- the view sorts by its own manual order", () => {
    const out = sectionTasks([task({ id: "z" }), task({ id: "a" })]);
    expect(out.projects.map((t) => t.id)).toEqual(["z", "a"]);
  });
});
