// THE ONLY server-side code permitted to read inside a record body.
// See spec section 2.3a: everywhere else the server treats `body` as opaque,
// which is what keeps a future end-to-end-encryption retrofit cheap. If this
// file grows a second responsibility, split it rather than relaxing that rule.
//
// Phase 3 (2026-08-20) changed what the brief SAYS, at the owner's request:
// it lists every event and every outstanding task by name, where it used to
// report counts. Two consequences he was told about and accepted:
//   - Habits are gone from it entirely. The streak is on the first card of
//     the app; it does not need to be on the lock screen. So a day where only
//     habits are outstanding now sends no push at all.
//   - The body carries titles from a SUBSCRIBED calendar, which is text he
//     did not write. Hence cleanTitle() below.

import { sectionTasks } from "../client/core/sort-tasks.js";
import { buildAgendaIndex } from "../client/core/expand.js";
import { todayCivil } from "../shared/civil.js";

// A push body is not a tweet -- iOS collapses it to a few lines and expands on
// long-press -- but it is not unbounded either. 600 is roughly a dozen lines,
// which is more than any real day, and the cap exists so one absurd feed title
// cannot eat the whole notification.
const MAX_BODY = 600;
const MAX_TITLE = 48;
const MAX_EVENTS = 8;
const MAX_TASKS = 8;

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

// Not a record read: the subscribed feed lives in its own plaintext table
// precisely because the Worker has to be able to read it. Wrapped because a
// database that has not had the Phase 3 migration applied has no such table,
// and a missing calendar must never stop the 9 AM push -- the same rule
// src/api/tick.js applies to refreshing it.
async function loadFeedEvents(db) {
  try {
    const row = await db
      .prepare("SELECT events_json FROM calendar_feeds ORDER BY created_at ASC LIMIT 1")
      .first();
    if (!row) return [];
    const parsed = JSON.parse(row.events_json);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Titles reach this from two places the owner did not necessarily write: a
// subscribed calendar, and his own records. Collapse to one line so a title
// containing a newline cannot fake extra rows in the notification, and cap the
// length so one long title cannot crowd out everything else.
function cleanTitle(raw) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "(untitled)";
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text;
}

// Lists up to `max` names, then says how many it left out. Returns null for an
// empty list so the caller can drop the whole line.
function namedList(label, titles, max = MAX_TASKS) {
  if (titles.length === 0) return null;
  const shown = titles.slice(0, max).map(cleanTitle);
  const hidden = titles.length - shown.length;
  const tail = hidden > 0 ? `, +${hidden} more` : "";
  return `${label}: ${shown.join(", ")}${tail}`;
}

// dayBoundary defaults to "00:00" and every current caller (src/api/tick.js)
// leaves it at that default -- a configurable day boundary was considered and
// removed from Settings in the final whole-branch review rather than wired all
// the way through here too (see client/ui/settings.js's file-level comment).
// The parameter stays as the seam a later pass would use.
export async function composeDebrief(db, { now, timezone, dayBoundary = "00:00" }) {
  const today = todayCivil(now, timezone, dayBoundary);

  const [tasks, events, feedEvents] = await Promise.all([
    loadByType(db, "task"),
    loadByType(db, "event"),
    loadFeedEvents(db),
  ]);

  const sections = sectionTasks(tasks, today);

  // The same function the Calendar app and card use, over a one-day window --
  // so the push agrees with what he sees when he opens it, including repeat
  // expansion and multi-day spans. Tasks are passed empty on purpose: they are
  // listed below under their own labels, and having them appear twice would
  // make the brief read as though there were more to do than there is.
  const index = buildAgendaIndex({
    from: today, to: today, events, feedEvents, tasks: [],
  });
  const dayRows = index.get(today) || [];

  const lines = [];

  for (const row of dayRows.slice(0, MAX_EVENTS)) {
    lines.push(row.allDay
      ? `${cleanTitle(row.title)}, all day`
      : `${cleanTitle(row.title)} at ${row.start}`);
  }
  if (dayRows.length > MAX_EVENTS) {
    lines.push(`+${dayRows.length - MAX_EVENTS} more`);
  }

  const overdue = namedList("Overdue", sections.overdue.map((t) => t.title));
  // Due-today first, then scheduled-today: both are "on today", and the order
  // matches the card. A due date is a deadline and a scheduled one is not, so
  // the deadline goes first.
  const todayTitles = [
    ...sections.dueToday.map((t) => t.title),
    ...sections.scheduledToday.map((t) => t.title),
  ];
  const todayLine = namedList("Today", todayTitles);

  if (overdue) lines.push(overdue);
  if (todayLine) lines.push(todayLine);

  // Nothing outstanding is not worth a notification.
  if (lines.length === 0) return null;

  return { title: "GM, Samuel", body: lines.join("\n").slice(0, MAX_BODY) };
}
