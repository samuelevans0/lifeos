// How the To-do card (client/ui/todo.js) orders and labels its rows. Pure,
// so tests/client/todo-groups.test.js can pin it without a DOM.
import { addDays } from "./civil.js";
import { sectionReminders } from "./reminders-model.js";
import { orderBetween, OrderPrecisionError } from "./order.js";

export const WEEK_DAYS = 7;
const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

// The To-do card's one list: recurring tasks (reminder records) due today or
// overdue, and his to-dos. A recurring task starts on top, by due date, until
// a drag gives it a `todoOrder`; from then on that places both kinds together,
// so a to-do can sit above a recurring task (his call, 2026-12-29). To-dos
// with no `todoOrder` sit last. Recurring tasks not yet due live only in
// "Edit recurring tasks".
export function todoList(todos, reminders, today) {
  const { overdue, today: dueToday } = sectionReminders(reminders, today);
  const items = [
    ...[...overdue, ...dueToday].map((record) => ({ kind: "reminder", id: record.id, record })),
    ...todos.map((record) => ({ kind: "task", id: record.id, record })),
  ];
  const rank = (item) => (isPlaced(item) ? 1 : item.kind === "reminder" ? 0 : 2);
  // Sorting is stable, so ties keep the order built above.
  return items.sort((a, b) => rank(a) - rank(b)
    || (isPlaced(a) ? a.record.todoOrder - b.record.todoOrder : 0));
}

function isPlaced(item) {
  return Number.isFinite(item.record.todoOrder);
}

// Every active recurring task by date, for the "Edit recurring tasks" sheet.
export function recurringList(reminders, today) {
  const { overdue, today: dueToday, upcoming } = sectionReminders(reminders, today);
  return [...overdue, ...dueToday, ...upcoming];
}

// Where a dragged row lands, as the `todoOrder` writes to make. Normally one:
// the moved row, halfway between its new neighbours. The first drag, or one
// that runs out of room between two values, first numbers the whole list in
// its current order (the same healing tasks-model.js reorder does). Recurring
// tasks still on top by default, above the drop, need no number.
export function placeTodo(all, movedId, beforeId, afterId) {
  const rest = all.filter((item) => item.id !== movedId);
  const dropAt = rest.findIndex((item) => item.id === beforeId) + 1;
  let skip = 0;
  while (skip < dropAt && rest[skip].kind === "reminder" && !isPlaced(rest[skip])) skip += 1;
  const items = rest.slice(skip);

  const valueOf = (values, id) => (id === null || id === undefined ? null : values.get(id) ?? null);
  const numbered = () => new Map(items.map((item, index) => [item.id, index]));

  const current = new Map(items.map((item) => [item.id, item.record.todoOrder]));
  const allOrdered = items.every(isPlaced);
  if (allOrdered) {
    try {
      return [{ id: movedId, todoOrder: orderBetween(valueOf(current, beforeId), valueOf(current, afterId)) }];
    } catch (err) {
      if (!(err instanceof OrderPrecisionError)) throw err;
    }
  }
  const healed = numbered();
  const writes = [...healed]
    .filter(([id, value]) => current.get(id) !== value)
    .map(([id, todoOrder]) => ({ id, todoOrder }));
  writes.push({ id: movedId, todoOrder: orderBetween(valueOf(healed, beforeId), valueOf(healed, afterId)) });
  return writes;
}

// The short label on a recurring task's row: its time today, a near one's
// weekday, a far one's date. Overdue shows nothing (his call, 2026-11-25).
export function whenLabel(reminder, today) {
  const time = reminder.at || "";
  if (reminder.due === today) return time;
  if (reminder.due < today) return "";
  if (reminder.due === addDays(today, 1)) return time ? `Tmrw ${time}` : "Tmrw";
  if (reminder.due <= addDays(today, WEEK_DAYS)) {
    const day = WEEKDAY.format(new Date(`${reminder.due}T00:00:00Z`));
    return time ? `${day} ${time}` : day;
  }
  return reminder.due.slice(5);
}
