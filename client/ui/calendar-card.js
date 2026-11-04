// The Calendar dashboard card: agenda only. A month grid in a column this
// narrow would be seven columns of about 30px, which is neither readable nor
// tappable -- the grid lives in the dock app, where there is room.
//
// Same model/view split as habits.js and tasks.js: upcomingRows is pure and
// tested; mountCalendarCard holds no selection logic of its own.

import { addDays } from "../core/civil.js";
import { buildAgendaIndex } from "../core/expand.js";
import { createEventsModel } from "../core/events-model.js";
import { createRemindersModel, sectionReminders, badgeCount } from "../core/reminders-model.js";
import { createFeedClient } from "../core/feed.js";
import { applyBadge, combinedBadgeCount } from "../core/badge.js";
import { currentToday } from "./task-form.js";

// EVENTS run today and tomorrow. REMINDERS run overdue and today, and stop --
// the owner's call, and the two windows are deliberately different because the
// two things are. An event tomorrow is worth knowing about in advance; a
// reminder tomorrow is not actionable today and only makes the list longer,
// while an overdue one is the single most worth showing and sits before today
// so a "today and tomorrow" window misses it entirely.
const DAYS_AHEAD = 1;
const ROW_LIMIT = 12;

// A reminder record in the shape the agenda draws, so reminder rows share
// every line of rendering with the dated ones instead of growing a second
// branch in paint().
function reminderRow(reminder) {
  return {
    kind: "reminder",
    id: reminder.id,
    title: reminder.title,
    start: reminder.at || "",
    allDay: !reminder.at,
    notes: reminder.notes || "",
  };
}

// ONE reminders group, not an Overdue section and a Today section.
//
// Splitting them put a heading between two rows that read as one list, and the
// heading carried the only thing that distinguished them -- so a row said
// nothing about itself and you had to look upward to find out what it was.
// Overdue rows now carry their due date, in red, on the row. The heading
// becomes redundant and goes.
//
// `reminders` arrives already ordered: overdue first, oldest at the top, then
// today's. That is sectionReminders' own sort, not a second opinion about it.
export function upcomingRows(index, { today, days = DAYS_AHEAD, limit = ROW_LIMIT, reminders = [] }) {
  const rows = [];
  let total = reminders.length;

  for (let i = 0; i < reminders.length; i += 1) {
    if (rows.length < limit) {
      rows.push({
        date: reminders[i].due,
        row: reminderRow(reminders[i]),
        firstOfDay: i === 0,
        group: "reminders",
        overdue: reminders[i].due < today,
      });
    }
  }

  // Events keep their day headings. "Today" and "Tomorrow" are genuinely
  // about WHEN, which is the thing an event is organised by; a reminder is
  // organised by whether it is done.
  for (let offset = 0; offset <= days; offset += 1) {
    const date = offset === 0 ? today : addDays(today, offset);
    const dayRows = index.get(date) || [];
    total += dayRows.length;
    for (let i = 0; i < dayRows.length; i += 1) {
      if (rows.length < limit) {
        rows.push({ date, row: dayRows[i], firstOfDay: i === 0, group: "day" });
      }
    }
  }

  return { rows, overflow: Math.max(0, total - rows.length) };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function dayHeading(date, today) {
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  return date;
}

// A reminder is removed by ticking it and by NOTHING else -- that is the whole
// design of the feature. So every surface that shows one has to offer the tick,
// and this card was the last one that did not.
//
// It is also the one that mattered most. The Calendar app has had checkboxes
// in the day, week and month views since the last pass, but this card is the
// first thing on the dashboard (order: -1 on mobile) and is where a reminder is
// actually SEEN. Putting the control only where he would have to go looking for
// it is the same mistake as the last round, one surface further out.
function reminderCheck(row, onComplete) {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "calendar-card-check check";
  box.setAttribute("aria-label", `Done: ${row.title}`);
  box.addEventListener("change", () => {
    box.disabled = true;
    onComplete(row);
  });
  return box;
}

export function mountCalendarCard(root, { store }) {
  const eventsModel = createEventsModel(store);
  const remindersModel = createRemindersModel(store);
  const feedClient = createFeedClient({ store });

  let feed = null;
  let offline = false;

  function paint({ events, reminders, today, unreadMail }) {
    root.textContent = "";

    // Overdue then today, and nothing further out: a reminder due tomorrow is
    // not actionable today and only lengthens the list. sectionReminders sorts
    // overdue oldest-first, so the longer something has been sitting there the
    // higher it rides.
    const sections = sectionReminders(reminders, today);
    const cardReminders = [...sections.overdue, ...sections.today];

    // Here rather than in main.js because this is the one place in the app
    // that already reloads reminders on every trigger that matters: mount, a
    // sync pull that wrote rows, and the Calendar app closing after an edit.
    // Ticking a reminder off updates the icon before the phone is back in a
    // pocket, instead of waiting for the next push to correct it. Unread
    // Inbox messages belong in the same total; archived and trashed mail do
    // not, because the folder endpoint reports Inbox's count specifically.
    applyBadge(combinedBadgeCount(badgeCount(reminders, today, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone), unreadMail));

    // Events only. Reminders are their own group above, built straight from
    // the records -- a reminder's stored `due` IS its current occurrence
    // (complete() rolls it forward), so there is nothing for the expander to
    // work out, and routing them through it would only put them back into day
    // buckets this card no longer has.
    const index = buildAgendaIndex({
      from: today,
      to: addDays(today, DAYS_AHEAD),
      events,
      reminders: [],
      feedEvents: feed ? feed.events : [],
    });

    if (feed && (offline || feed.lastError)) {
      root.append(el(
        "p", "calendar-card-notice",
        offline ? "Offline. Last known calendar." : "Subscribed calendar isn't updating.",
      ));
    }

    const { rows, overflow } = upcomingRows(index, { today, reminders: cardReminders });

    // Nothing at all rather than a sentence saying so. An empty card is
    // already legible as empty, and on a phone -- where cards size to their
    // content now -- a placeholder line is a row of dead space pretending to
    // be information.
    if (!rows.length) return;

    const list = el("ul", "calendar-card-rows");
    for (const entry of rows) {
      if (entry.firstOfDay) {
        list.append(el(
          "li", "calendar-card-day",
          entry.group === "reminders" ? "Reminders" : dayHeading(entry.date, today),
        ));
      }
      const item = el("li", `calendar-card-row calendar-card-row-${entry.row.kind}`);
      if (entry.overdue) item.classList.add("calendar-card-row-overdue");
      if (entry.row.kind === "reminder") item.append(reminderCheck(entry.row, completeReminder));

      // The left column, and the rule is: put something there or put nothing
      // there. It used to render an em dash for anything untimed, which is a
      // character that means nothing plus a reserved 2.1rem column holding it
      // -- the indent he circled. An untimed reminder is not "no time", it is
      // a thing with no time, and the honest way to draw that is to leave the
      // space out entirely rather than fill it with a placeholder.
      //
      // Events keep the dash. A day's events are read as a column of times and
      // the alignment is doing real work there; a reminders list is not.
      const when = entry.overdue
        ? entry.date.slice(5)
        : (entry.row.allDay ? (entry.group === "day" ? "—" : null) : entry.row.start);
      if (when !== null) item.append(el("span", "calendar-card-time", when));

      item.append(el("span", "calendar-card-title", entry.row.title));
      list.append(item);
    }
    root.append(list);

    if (overflow > 0) root.append(el("p", "calendar-card-more", `+${overflow} more`));
  }

  // Repaints from local data rather than calling refresh(): the reminder is
  // already written, and refresh() would also re-fetch the subscribed feed over
  // the network for a change that cannot possibly have altered it. Repainting
  // is what puts the new count on the app icon, since paint() sets the badge.
  //
  // A repeating reminder does not vanish here -- complete() rolls it to its
  // next occurrence, which may well be today again. That is the model's call,
  // not this card's, and it is the same behaviour as ticking one in the app.
  async function completeReminder(row) {
    try {
      await remindersModel.complete(row.id, currentToday());
      paint(await readLocal());
    } catch (err) {
      console.error("couldn't tick that reminder off:", err);
      paint(await readLocal());
    }
  }

  async function readLocal() {
    const today = currentToday();
    const [events, reminders, unreadMail] = await Promise.all([
      eventsModel.list(),
      remindersModel.list(),
      readUnreadMailCount(),
    ]);
    return { events, reminders, today, unreadMail };
  }

  // Mail is server-backed while reminders are local-first. A failed mail
  // request should never make the calendar card fail to paint, so retain the
  // most recently known Inbox count until the next successful refresh.
  let unreadMailCount = 0;
  async function readUnreadMailCount() {
    try {
      const res = await fetch("/api/mail/folders");
      if (!res.ok) return unreadMailCount;
      const { folders } = await res.json();
      const inbox = Array.isArray(folders) && folders.find((folder) => folder.id === "inbox");
      unreadMailCount = Number.isFinite(inbox?.unreadCount) ? Math.max(0, inbox.unreadCount) : 0;
    } catch {
      // Offline preserves the last badge rather than erasing unread mail.
    }
    return unreadMailCount;
  }

  // Two triggers, not one. A card that mounts once from local storage shows an
  // empty week on a new device -- the empty-dashboard-labelled-Synced bug.
  // refresh() is the third: main.js calls it after every sync pull that
  // actually wrote rows.
  async function refresh() {
    const local = await readLocal();
    const cached = await feedClient.cached();
    feed = cached.feed;
    paint(local);

    const fresh = await feedClient.load();
    feed = fresh.feed;
    offline = fresh.offline;
    paint(local);
  }

  refresh().catch((err) => {
    console.error("calendar card failed:", err);
    root.textContent = "";
    root.append(el("p", "calendar-card-empty", "Couldn't load the calendar."));
  });

  const onMailChange = () => {
    refresh().catch((err) => console.error("calendar card mail refresh failed:", err));
  };
  if (typeof window !== "undefined") window.addEventListener("samuelos:mail-change", onMailChange);

  return {
    refresh,
    destroy() {
      if (typeof window !== "undefined") window.removeEventListener("samuelos:mail-change", onMailChange);
    },
  };
}
