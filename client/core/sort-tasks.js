// Tasks have no dates since Phase 5.
//
// They used to carry due/scheduled and this file sorted them into five
// buckets: overdue, dueToday, scheduledToday, upcoming, projects. Every one
// of those rules is gone, and the reason is worth recording: the owner had
// 22 open tasks and NOT ONE of them had a due date, a scheduled date, a
// repeat rule or a time. He never used any of it. Anything with a WHEN is a
// reminder now (client/core/reminders-model.js), and a task is a thing to do
// with no claim about when.
//
// Two rules survive, both of which were always about structure rather than
// dates:
//   - a subtask renders only under its parent, never at the top level
//   - a completed task leaves the list
//
// The shape of the return value is unchanged so the view did not have to be
// rewritten around it -- the dated buckets are simply always empty, and
// tasks.js skips empty sections already.
export function sectionTasks(tasks) {
  const out = { overdue: [], dueToday: [], scheduledToday: [], upcoming: [], projects: [] };

  for (const task of tasks) {
    // The owner's explicit choice, unchanged from Phase 1: subtasks render
    // only under their parent. Do not "fix" this.
    if (task.parentId) continue;
    if (task.completedAt) continue;
    // Moved to the To-do card (client/ui/todo.js), which lists it instead.
    if (task.todo) continue;
    out.projects.push(task);
  }

  return out;
}
