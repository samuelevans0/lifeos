import { compare } from "./civil.js";

export function sectionTasks(tasks, today) {
  const out = { overdue: [], dueToday: [], scheduledToday: [], scheduled: [], projects: [] };

  for (const task of tasks) {
    if (task.completedAt) continue;

    // A due date is a deadline and outranks a scheduled date.
    if (task.due) {
      const c = compare(task.due, today);
      if (c < 0) { out.overdue.push(task); continue; }
      if (c === 0) { out.dueToday.push(task); continue; }
    }

    // A scheduled date never goes overdue: a past one rolls forward to today.
    if (task.scheduled) {
      out[compare(task.scheduled, today) <= 0 ? "scheduledToday" : "scheduled"].push(task);
      continue;
    }

    // A future due date with nothing scheduled is upcoming work.
    if (task.due) { out.scheduled.push(task); continue; }

    out.projects.push(task);
  }

  const by = (key) => (a, b) => compare(a[key] || "", b[key] || "");
  out.overdue.sort(by("due"));
  out.dueToday.sort(by("due"));
  out.scheduled.sort((a, b) => compare(a.scheduled || a.due || "", b.scheduled || b.due || ""));

  return out;
}
