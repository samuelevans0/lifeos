// THE ONLY server-side code permitted to read inside a record body.
// See spec section 2.3a: everywhere else the server treats `body` as opaque,
// which is what keeps a future end-to-end-encryption retrofit cheap. If this
// file grows a second responsibility, split it rather than relaxing that rule.

import { sectionTasks } from "../client/core/sort-tasks.js";
import { isComplete, isPaused } from "../client/core/streak.js";
import { todayCivil } from "../client/core/civil.js";

const MAX_BODY = 120;

async function loadByType(db, type) {
  const { results } = await db
    .prepare("SELECT id, body FROM records WHERE type = ? AND deleted = 0")
    .bind(type)
    .all();

  const out = [];
  for (const row of results) {
    try {
      out.push({ id: row.id, ...JSON.parse(row.body) });
    } catch {
      // A malformed row must not stop the notification going out.
    }
  }
  return out;
}

// dayBoundary defaults to "00:00" and every current caller (src/api/tick.js)
// leaves it at that default -- a configurable day boundary was considered
// and removed from Settings in the final whole-branch review rather than
// wired all the way through here too (see client/ui/settings.js's
// file-level comment). The parameter stays as the seam a Phase 2 pass
// would use.
export async function composeDebrief(db, { now, timezone, dayBoundary = "00:00" }) {
  const today = todayCivil(now, timezone, dayBoundary);

  const [tasks, habits, entries, pauses] = await Promise.all([
    loadByType(db, "task"),
    loadByType(db, "habit"),
    loadByType(db, "habit_entry"),
    loadByType(db, "habit_pause"),
  ]);

  const sections = sectionTasks(tasks, today);

  const byKey = new Map(entries.map((e) => [`${e.habitId}|${e.date}`, e]));
  const habitsLeft = habits.filter(
    (h) =>
      !h.archived &&
      h.createdOn <= today &&
      !isPaused(pauses, h.id, today) &&
      !isComplete(h, byKey.get(`${h.id}|${today}`)),
  ).length;

  const parts = [];
  if (sections.overdue.length) parts.push(`${sections.overdue.length} overdue`);
  if (sections.dueToday.length) parts.push(`${sections.dueToday.length} due today`);
  if (sections.scheduledToday.length) parts.push(`${sections.scheduledToday.length} scheduled`);
  if (habitsLeft) parts.push(`${habitsLeft} habit${habitsLeft === 1 ? "" : "s"} left`);

  // Nothing outstanding is not worth a notification.
  if (parts.length === 0) return null;

  return { title: "GM, Samuel", body: parts.join(" · ").slice(0, MAX_BODY) };
}
