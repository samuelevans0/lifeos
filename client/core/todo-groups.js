// How the To-do card (client/ui/todo.js) groups and labels reminders. Pure,
// so tests/client/todo-groups.test.js can pin it without a DOM.
import { addDays } from "./civil.js";
import { sectionReminders } from "./reminders-model.js";

export const WEEK_DAYS = 7;
const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" });

// Overdue and today together, then the next seven days, then everything
// further out (behind "Show all"). Order inside each is sectionReminders'.
export function reminderGroups(reminders, today) {
  const { overdue, today: dueToday, upcoming } = sectionReminders(reminders, today);
  const weekEnd = addDays(today, WEEK_DAYS);
  return {
    now: [...overdue, ...dueToday],
    week: upcoming.filter((r) => r.due <= weekEnd),
    later: upcoming.filter((r) => r.due > weekEnd),
  };
}

// The short label at the left of a reminder row. Overdue shows the date it was
// due (in red, via CSS), a near one its weekday, a far one its date.
export function whenLabel(reminder, today) {
  const time = reminder.at || "";
  if (reminder.due === today) return time;
  if (reminder.due < today) return reminder.due.slice(5);
  if (reminder.due === addDays(today, 1)) return time ? `Tmrw ${time}` : "Tmrw";
  if (reminder.due <= addDays(today, WEEK_DAYS)) {
    const day = WEEKDAY.format(new Date(`${reminder.due}T00:00:00Z`));
    return time ? `${day} ${time}` : day;
  }
  return reminder.due.slice(5);
}
