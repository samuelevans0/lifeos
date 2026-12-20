// The 9 AM brief. Lists every reminder that wants attention, by name.
//
// This directory is the ONLY server-side code permitted to read inside a
// record body -- see src/brief/README.md.
//
// Phase 3 made it list rather than count, and dropped habits: the streak is
// the first card in the app and does not need to be on a lock screen too.
// The consequence, which the owner accepted, is that a day where only habits
// are outstanding sends no push at all.
//
// Phase 5 swapped tasks for REMINDERS. A task has no date any more, so it has
// nothing to say at 9 AM; a reminder has a due moment and stays until it is
// ticked, which is exactly what a morning brief is for. The owner asked for
// ALL of the day's reminders here, not only the overdue ones.
//
// The calendar (own events and the subscribed feed) was removed 2026-11-25,
// so the brief no longer lists events.
import { sectionReminders, remindersDueNow } from "../../client/core/reminders-model.js";
import { todayCivil } from "../../shared/civil.js";
import { cleanTitle } from "./text.js";
// A push body is not a tweet -- iOS collapses it to a few lines and expands on
// long-press -- but it is not unbounded either. 600 is roughly a dozen lines,
// which is more than any real day, and the cap exists so one absurd title
// cannot eat the whole notification.
const MAX_BODY = 600;
const MAX_REMINDERS = 8;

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

// Lists up to `max` names, then says how many it left out. Returns null for an
// empty list so the caller can drop the whole line.
function namedList(label, titles, max = MAX_REMINDERS) {
  if (titles.length === 0) return null;
  // `.map((t) => cleanTitle(t))`, NOT `.map(cleanTitle)`. Array.map passes
  // (value, index, array), and cleanTitle's second parameter is its length cap
  // -- so the bare reference truncated the first title to 0 characters, the
  // second to 1, and so on. It read as a mangling bug in the notification and
  // was actually an arity bug at the call site.
  const shown = titles.slice(0, max).map((title) => cleanTitle(title));
  const hidden = titles.length - shown.length;
  const tail = hidden > 0 ? `, +${hidden} more` : "";
  return `${label}: ${shown.join(", ")}${tail}`;
}

// dayBoundary defaults to "00:00" and every current caller (src/api/tick.js)
// leaves it at that default -- a configurable day boundary was considered and
// removed from Settings in the final whole-branch review rather than wired all
// the way through here too (see client/ui/settings.js's file-level comment).
// The parameter stays as the seam a later pass would use.
export async function composeDebrief(db, { now, timezone, dayBoundary = "00:00", ownerName = "Samuel" }) {
  const today = todayCivil(now, timezone, dayBoundary);

  const reminders = await loadByType(db, "reminder");

  const sections = sectionReminders(reminders, today);
  const due = remindersDueNow(reminders, today, now.getTime(), timezone);
  const dueIds = new Set(due.map((reminder) => reminder.id));

  const lines = [];

  // Timed reminders appear when their moment arrives, never earlier in the
  // morning brief or its notification bubble. Untimed reminders still appear
  // on their due day.
  const overdue = namedList("Overdue", sections.overdue.map((r) => r.title));
  const todayLine = namedList("Reminders", sections.today.filter((r) => dueIds.has(r.id)).map((r) => r.title));
  if (overdue) lines.push(overdue);
  if (todayLine) lines.push(todayLine);

  // Nothing outstanding is not worth a notification.
  if (lines.length === 0) return null;

  // The reminder portion of the home-screen icon. sendAndRecord() adds unread
  // Inbox mail before delivering the push, so the notification body and this
  // piece still agree while the final badge reflects both apps.
  const badge = due.length;

  return { title: "GM, " + ownerName, body: lines.join("\n").slice(0, MAX_BODY), badge };
}
