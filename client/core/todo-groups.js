// How the To-do card (client/ui/todo.js) orders and labels its rows. Pure,
// so tests/client/todo-groups.test.js can pin it without a DOM.
import { addDays } from "./civil.js";
import { sectionReminders } from "./reminders-model.js";
import { orderBetween, OrderPrecisionError } from "./order.js";

export const WEEK_DAYS = 7;
const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

// The To-do card's list: his to-dos, then the recurring tasks (reminder
// records) that are due today or overdue, always at the bottom (his call,
// 2026-11-26). Each kind keeps the order he dragged it into; anything never
// dragged has no `todoOrder` and sits after the ordered ones, recurring tasks
// by due date. Ones not yet due live only in "Edit recurring tasks".
export function todoList(todos, reminders, today) {
  const { overdue, today: dueToday } = sectionReminders(reminders, today);
  return [
    ...byTodoOrder(todos.map((record) => ({ kind: "task", id: record.id, record }))),
    ...byTodoOrder([...overdue, ...dueToday].map((record) => ({ kind: "reminder", id: record.id, record }))),
  ];
}

// Every active recurring task by date, for the "Edit recurring tasks" sheet.
export function recurringList(reminders, today) {
  const { overdue, today: dueToday, upcoming } = sectionReminders(reminders, today);
  return [...overdue, ...dueToday, ...upcoming];
}

function byTodoOrder(items) {
  const fallback = new Map(items.map((item, i) => [item.id, i]));
  const order = (item) => (Number.isFinite(item.record.todoOrder) ? item.record.todoOrder : null);
  return items.sort((a, b) => {
    const oa = order(a);
    const ob = order(b);
    if (oa !== null && ob !== null) return oa - ob || fallback.get(a.id) - fallback.get(b.id);
    if (oa !== null) return -1;
    if (ob !== null) return 1;
    return fallback.get(a.id) - fallback.get(b.id);
  });
}

// Where a dragged row lands, as the `todoOrder` writes to make. Normally one:
// the moved row, halfway between its new neighbours. The first drag, or one
// that runs out of room between two values, first numbers the whole list in
// its current order (the same healing tasks-model.js reorder does).
export function placeTodo(items, movedId, beforeId, afterId) {
  const valueOf = (values, id) => (id === null || id === undefined ? null : values.get(id) ?? null);
  const numbered = () => new Map(items.filter((i) => i.id !== movedId).map((item, index) => [item.id, index]));

  const current = new Map(items.map((item) => [item.id, item.record.todoOrder]));
  const allOrdered = items.every((item) => Number.isFinite(item.record.todoOrder));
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
