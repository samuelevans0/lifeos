import { compare } from "./civil.js";

// Evaluation order is load-bearing. First match wins, and two of the rules
// are ordered against each other deliberately:
//
//   1. parentId present  -> excluded entirely (renders under its parent)
//   2. completedAt       -> excluded
//   3. due in the past   -> overdue
//   4. due today         -> dueToday
//   5. scheduled <= today-> scheduledToday   (a past one rolls forward)
//   6. due in the future -> upcoming
//   7. scheduled future  -> HIDDEN, no section
//   8. otherwise         -> projects
//
// Rule 6 before rule 7: a task carrying both a future due date and a future
// scheduled date appears in upcoming. "Hide scheduled" is about tasks whose
// ONLY date is a plan to start; a deadline is worth surfacing either way.
//
// Rule 1: subtasks render only under their parent -- never in a dated
// section. That is the owner's explicit choice and it means an overdue
// subtask does NOT appear in Overdue. Do not "fix" this.
//
// The Phase 1 bucket named `scheduled` is now `upcoming` and holds only
// future-DUE tasks. The rename is the point: the old bucket mixed "I plan to
// start this later" with "this is due later", which are different facts.
export function sectionTasks(tasks, today) {
  const out = { overdue: [], dueToday: [], scheduledToday: [], upcoming: [], projects: [] };

  for (const task of tasks) {
    if (task.parentId) continue;
    if (task.completedAt) continue;

    // Overdue and due-today outrank everything.
    if (task.due) {
      const c = compare(task.due, today);
      if (c < 0) { out.overdue.push(task); continue; }
      if (c === 0) { out.dueToday.push(task); continue; }
    }

    // Rule 5 BEFORE rule 6, per the spec. Branching on `due` first -- which
    // this did -- made a future due date silently outrank "I planned to
    // start this today", so a task scheduled for today with a deadline on
    // Friday vanished from today's list into Upcoming. A scheduled date that
    // has arrived is the more urgent fact: it is what you meant to do today.
    // A past scheduled date still rolls forward rather than going overdue.
    if (task.scheduled && compare(task.scheduled, today) <= 0) {
      out.scheduledToday.push(task);
      continue;
    }

    // A future due date is worth surfacing even with nothing scheduled.
    if (task.due) { out.upcoming.push(task); continue; }

    // A purely future scheduled date is hidden until its day.
    if (task.scheduled) continue;

    out.projects.push(task);
  }

  const by = (key) => (a, b) => compare(a[key] || "", b[key] || "");
  out.overdue.sort(by("due"));
  out.dueToday.sort(by("due"));
  out.upcoming.sort(by("due"));

  return out;
}
