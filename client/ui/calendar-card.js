// The Calendar dashboard card: agenda only. A month grid in a column this
// narrow would be seven columns of about 30px, which is neither readable nor
// tappable -- the grid lives in the dock app, where there is room.
//
// Same model/view split as habits.js and tasks.js: upcomingRows is pure and
// tested; mountCalendarCard holds no selection logic of its own.

import { addDays } from "../core/civil.js";
import { buildAgendaIndex } from "../core/expand.js";
import { createEventsModel } from "../core/events-model.js";
import { createRemindersModel } from "../core/reminders-model.js";
import { createFeedClient } from "../core/feed.js";
import { currentToday } from "./task-form.js";

// Today and tomorrow, and nothing else. The owner's call: a dashboard card
// listing the next seven days is a second calendar, and what he wants from a
// glance at the dashboard is what is left today and what is coming tomorrow.
// Everything further out is what the Calendar app is for.
const DAYS_AHEAD = 1;
const ROW_LIMIT = 12;

export function upcomingRows(index, { today, days = DAYS_AHEAD, limit = ROW_LIMIT }) {
  const rows = [];
  let total = 0;

  for (let offset = 0; offset <= days; offset += 1) {
    const date = offset === 0 ? today : addDays(today, offset);
    const dayRows = index.get(date) || [];
    total += dayRows.length;
    for (let i = 0; i < dayRows.length; i += 1) {
      if (rows.length < limit) {
        rows.push({ date, row: dayRows[i], firstOfDay: i === 0 });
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

export function mountCalendarCard(root, { store }) {
  const eventsModel = createEventsModel(store);
  const remindersModel = createRemindersModel(store);
  const feedClient = createFeedClient({ store });

  let feed = null;
  let offline = false;

  function paint({ events, reminders, today }) {
    root.textContent = "";

    const index = buildAgendaIndex({
      from: today,
      to: addDays(today, DAYS_AHEAD),
      events,
      reminders,
      feedEvents: feed ? feed.events : [],
    });

    if (feed && (offline || feed.lastError)) {
      root.append(el(
        "p", "calendar-card-notice",
        offline ? "Offline. Last known calendar." : "Subscribed calendar isn't updating.",
      ));
    }

    const { rows, overflow } = upcomingRows(index, { today });

    // Nothing at all rather than a sentence saying so. An empty card is
    // already legible as empty, and on a phone -- where cards size to their
    // content now -- a placeholder line is a row of dead space pretending to
    // be information.
    if (!rows.length) return;

    const list = el("ul", "calendar-card-rows");
    for (const entry of rows) {
      if (entry.firstOfDay) {
        list.append(el("li", "calendar-card-day", dayHeading(entry.date, today)));
      }
      const item = el("li", `calendar-card-row calendar-card-row-${entry.row.kind}`);
      item.append(el("span", "calendar-card-time", entry.row.allDay ? "—" : entry.row.start));
      item.append(el("span", "calendar-card-title", entry.row.title));
      list.append(item);
    }
    root.append(list);

    if (overflow > 0) root.append(el("p", "calendar-card-more", `+${overflow} more`));
  }

  async function readLocal() {
    const today = currentToday();
    const events = await eventsModel.list();
    const reminders = await remindersModel.list();
    return { events, reminders, today };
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

  return { refresh };
}
