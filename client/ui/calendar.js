// The Calendar dock app. An OVERLAY, like Settings and for the same reason
// (client/main.js's comment on settingsMount): re-rendering the shell tears
// down the exact node wireSync()'s closures point at, and the sync-status
// line silently stops updating from then on.
//
// Every string that reaches the DOM here goes through textContent. Feed
// titles are written by whoever creates events in the subscribed calendar,
// which makes them untrusted input by definition.

import { monthGrid } from "../core/calendar-grid.js";
import { buildAgendaIndex } from "../core/expand.js";
import { createEventsModel } from "../core/events-model.js";
import { createFeedClient } from "../core/feed.js";
import { createFeedReminderModel } from "../core/feed-reminders.js";
import { createRemindersModel } from "../core/reminders-model.js";
import { buildReminderPicker } from "./reminder-picker.js";
import { buildEventForm } from "./event-form.js";
import { buildReminderForm } from "./reminder-form.js";
import { sectionReminders } from "../core/reminders-model.js";
import { buildDayView } from "./day-view.js";
import { buildWeekView } from "./week-view.js";
import { WEEK_DAYS } from "../core/day-timeline.js";
import { currentToday } from "./task-form.js";
import { addDays, weekdayOf, compare } from "../core/civil.js";
import { makeOverallVerdict } from "../core/streak.js";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const WEEKDAY_FULL = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

// How many named chips fit in a month cell before it starts clipping one
// mid-row, which looks broken. TWO, not three: a cell is about 60px and a day
// number plus three chips overflows it. Two names plus "+N more" tells you
// more than three names with the third sliced in half.
const MAX_MARKERS = 2;

// Local wall-clock minutes past midnight, for the timeline's now line. Reads
// the real clock deliberately -- it is the one thing on this screen that is
// about the instant rather than the civil date.
function minutesNow(now = new Date()) {
  return now.getHours() * 60 + now.getMinutes();
}
const DAY_MS = 24 * 60 * 60 * 1000;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// The agenda's heading is the one line here he reads every time he opens
// this, so it is a date a person says out loud, not the ISO string the code
// happens to key on.
function agendaHeading(date, today) {
  const day = Number(date.slice(8, 10));
  const month = MONTHS[Number(date.slice(5, 7)) - 1];
  if (date === today) return `Today, ${day} ${month}`;
  if (date === addDays(today, 1)) return `Tomorrow, ${day} ${month}`;
  if (date === addDays(today, -1)) return `Yesterday, ${day} ${month}`;
  return `${WEEKDAY_FULL[weekdayOf(date)]}, ${day} ${month}`;
}

// The signature element. A month grid is the most conventional component in
// this whole app; a month grid that shows the shape of his habit run is
// something no off-the-shelf calendar does, and it costs one class per cell.
//
// The verdict comes from streak.js's own classifier -- see makeOverallVerdict
// there for why a local reimplementation would be wrong. Three-way in, but
// only two of the three get a colour: a paused day is neither a hit nor a
// miss, and tinting it either way would be a claim about a day he
// deliberately stepped out of.
export function dayTints(dates, { habits, entries, pauses, today = currentToday() }) {
  const tints = new Map();
  if (!habits || habits.length === 0) {
    for (const date of dates) tints.set(date, null);
    return tints;
  }

  const verdict = makeOverallVerdict({ habits, entries, pauses, today });
  for (const date of dates) {
    // The future has no verdict yet. Without this the whole back half of the
    // month reads as a run of misses.
    if (compare(date, today) > 0) { tints.set(date, null); continue; }
    const v = verdict(date);
    tints.set(date, v === "count" ? "ok" : v === "break" ? "bad" : null);
  }
  return tints;
}

function timeLabel(row) {
  if (row.allDay) return "all-day";
  return row.end ? `${row.start}-${row.end}` : row.start;
}

// "Last fetched three days ago, and the last attempt failed" is the only
// thing that distinguishes a quiet calendar from a broken one.
function stalenessLine(feed, offline) {
  if (!feed) return null;
  if (offline) return "Offline. Showing the last calendar that reached this device.";
  if (feed.lastError) {
    const when = feed.lastSuccessAt
      ? new Date(feed.lastSuccessAt).toLocaleDateString()
      : "never";
    return `Subscribed calendar isn't updating: ${feed.lastError}. Last worked ${when}.`;
  }
  if (feed.lastSuccessAt && Date.now() - feed.lastSuccessAt > DAY_MS) {
    return `Subscribed calendar last updated ${new Date(feed.lastSuccessAt).toLocaleString()}.`;
  }
  return null;
}

export function mountCalendar(root, { store, today = currentToday() } = {}) {
  const eventsModel = createEventsModel(store);
  const feedClient = createFeedClient({ store });
  const feedReminders = createFeedReminderModel(store);
  const remindersModel = createRemindersModel(store);

  let year = Number(today.slice(0, 4));
  let month = Number(today.slice(5, 7));
  let selected = today;
  let editing = null;
  let adding = false;
  // Which kind the sheet is adding. Remembered for the life of the overlay:
  // someone adding three reminders in a row should not have to pick the tab
  // each time.
  let addKind = "event";
  // A reminder being edited, kept apart from `editing` (an event) so the
  // sheet knows which form to build without inspecting the record.
  let editingReminder = null;

  // What opens depends on the screen, because the right answer genuinely
  // differs. On a phone: Day -- he opens this to ask what is left today. On a
  // desktop: Week -- a single day in a narrow column left most of a 1900px
  // screen empty, which is what he drew arrows at.
  //
  // Measured once, at mount. Resizing a desktop window narrow should not
  // silently throw away the view you were looking at.
  const WIDE = typeof window !== "undefined"
    && window.matchMedia("(min-width: 861px)").matches;
  let view = WIDE ? "week" : "day";

  let events = [];
  let reminders = [];
  let habits = [];
  let entries = [];
  let pauses = [];
  let feed = null;
  let offline = false;
  // uid -> offsets, for the subscribed calendar. Reloaded with everything
  // else, because it is an ordinary synced record like any other.
  let feedReminderMap = new Map();
  // The uid whose reminder picker is currently open, if any. One at a time:
  // a column of open pickers down the agenda would be unreadable.
  let remindingUid = null;

  const overlay = el("div", "calendar-overlay");
  const panel = el("section", "calendar-panel");
  // The week view needs room; the other two do not want it. One class rather
  // than a media query, because the view is chosen in JS and the panel has to
  // agree with it.
  if (WIDE) panel.classList.add("calendar-panel-wide");
  // Two rows, created once and refilled by render(). The header must stay put
  // while the body scrolls -- a month you have to scroll back up to page is
  // the difference between a window and a document.
  const head = el("div", "calendar-head");
  const body = el("div", "calendar-body");
  panel.append(head, body);
  overlay.append(panel);
  root.append(overlay);

  function close() {
    location.hash = "";
  }

  // Clicking the scrim (not the panel itself) closes, same convention as
  // Escape -- both just clear the hash; syncOverlaysWithHash does the rest.
  // `event.target === overlay` rather than `!panel.contains(target)`: a click
  // that begins inside the panel and releases outside it must NOT close the
  // app mid-edit, and only the identity check gets that right. Copied
  // deliberately from settings.js, which has had it since Task 16.
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) close();
  });

  function onKey(e) {
    if (e.key === "Escape") close();
  }
  document.addEventListener("keydown", onKey);

  async function loadLocal() {
    const rows = (type) => store.list(type).then((r) => r.map((x) => ({ id: x.id, ...x.body })));
    let map;
    [events, reminders, habits, entries, pauses, map] = await Promise.all([
      eventsModel.list(),
      remindersModel.list(),
      rows("habit"),
      rows("habit_entry"),
      rows("habit_pause"),
      feedReminders.byUid(),
    ]);
    feedReminderMap = map;
  }

  // The heading says what you are looking at, in the words a person uses.
  function titleFor() {
    if (view === "month") return `${MONTHS[month - 1]} ${year}`;
    if (view === "day") return agendaHeading(selected, today);
    const last = addDays(selected, WEEK_DAYS - 1);
    const from = `${Number(selected.slice(8, 10))} ${MONTHS[Number(selected.slice(5, 7)) - 1]}`;
    const to = `${Number(last.slice(8, 10))} ${MONTHS[Number(last.slice(5, 7)) - 1]}`;
    return selected === today ? `This week · ${from} – ${to}` : `${from} – ${to}`;
  }

  // The arrows mean what the current view means: a day in Day, a week in
  // Week, a month in Month. The first two also drag the month grid along, so
  // switching to Month lands on the month you were actually looking at.
  function step(delta) {
    if (view === "day" || view === "week") {
      selected = addDays(selected, view === "week" ? delta * WEEK_DAYS : delta);
      year = Number(selected.slice(0, 4));
      month = Number(selected.slice(5, 7));
      adding = false;
      editing = null;
      render();
      return;
    }
    month += delta;
    if (month < 1) { month = 12; year -= 1; }
    if (month > 12) { month = 1; year += 1; }
    render();
  }

  function buildHeader() {
    const header = el("header", "calendar-header");
    header.append(el("h2", "calendar-title", titleFor()));

    const views = el("div", "calendar-views");
    // Week is offered only where it fits. Six columns on a 390px screen is
    // sixty pixels a day, which is not a calendar.
    const viewOptions = WIDE
      ? [["day", "Day"], ["week", "Week"], ["month", "Month"]]
      : [["day", "Day"], ["month", "Month"]];
    for (const [id, label] of viewOptions) {
      const button = el("button", "calendar-view", label);
      button.type = "button";
      button.dataset.view = id;
      if (view === id) {
        button.classList.add("calendar-view-on");
        button.setAttribute("aria-current", "true");
      }
      button.addEventListener("click", () => {
        if (view === id) return;
        view = id;
        adding = false;
        editing = null;
        render();
      });
      views.append(button);
    }
    header.append(views);

    const nav = el("div", "calendar-nav");

    const prev = el("button", "calendar-step", "‹");
    prev.type = "button";
    prev.dataset.step = "prev";
    prev.setAttribute("aria-label", view === "day" ? "Previous day" : "Previous month");
    prev.addEventListener("click", () => step(-1));

    const todayBtn = el("button", "calendar-today", "Today");
    todayBtn.type = "button";
    todayBtn.addEventListener("click", () => {
      year = Number(today.slice(0, 4));
      month = Number(today.slice(5, 7));
      selected = today;
      adding = false;
      editing = null;
      render();
    });

    const next = el("button", "calendar-step", "›");
    next.type = "button";
    next.dataset.step = "next";
    next.setAttribute("aria-label", view === "day" ? "Next day" : "Next month");
    next.addEventListener("click", () => step(1));

    const done = el("button", "calendar-close", "Close");
    done.type = "button";
    done.addEventListener("click", close);

    nav.append(prev, todayBtn, next, done);
    header.append(nav);
    return header;
  }

  function buildGrid(weeks, index) {
    const grid = el("div", "calendar-grid");
    const tints = dayTints(weeks.flat(), { habits, entries, pauses, today });
    for (const day of WEEKDAYS) grid.append(el("div", "calendar-weekday", day));

    const monthPrefix = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;

    for (const week of weeks) {
      for (const date of week) {
        const cell = el("button", "calendar-day");
        cell.type = "button";
        cell.dataset.date = date;
        if (date.slice(0, 7) !== monthPrefix) cell.classList.add("calendar-day-outside");
        if (date === today) cell.classList.add("calendar-day-today");
        if (date === selected) cell.classList.add("calendar-day-selected");
        const tint = tints.get(date);
        if (tint) cell.classList.add(`calendar-day-${tint}`);

        cell.append(el("span", "calendar-daynum", String(Number(date.slice(8, 10)))));

        const rows = index.get(date) || [];
        if (rows.length) {
          // NAMES, not anonymous coloured bars. The month grid used to show
          // three 3px lines per day, which told you that something existed
          // and nothing about what -- you had to click the day to find out.
          // Now that every view is the same height there is room to say.
          const list = el("span", "calendar-chips");
          for (const row of rows.slice(0, MAX_MARKERS)) {
            const chip = el("span", `calendar-chip calendar-chip-${row.kind}`);
            // A future turn of a repeating reminder. Drawn, because seeing
            // where it lands is the whole point of putting it on a month
            // grid, but drawn quieter than the one that is actually due.
            if (row.projected) chip.classList.add("is-projected");
            // The time first when there is one, so a glance down a week reads
            // as a schedule rather than a list of names.
            if (!row.allDay) chip.append(el("span", "calendar-chip-time", row.start));
            chip.append(el("span", "calendar-chip-title", row.title));
            // The full text on hover, since a month cell is narrow enough
            // that most titles are clipped.
            chip.title = row.title;
            list.append(chip);
          }
          cell.append(list);
          if (rows.length > MAX_MARKERS) {
            cell.append(el("span", "calendar-more", `+${rows.length - MAX_MARKERS} more`));
          }
        }

        cell.setAttribute(
          "aria-label",
          `${date}, ${rows.length} ${rows.length === 1 ? "entry" : "entries"}`,
        );
        cell.addEventListener("click", () => {
          selected = date;
          adding = false;
          editing = null;
          render();
        });

        grid.append(cell);
      }
    }
    return grid;
  }

  function buildRow(row) {
    const item = el("li", `calendar-row calendar-row-${row.kind}`);
    item.append(el("span", "calendar-row-time", timeLabel(row)));

    const body = el("div", "calendar-row-body");
    body.append(el("span", "calendar-row-title", row.title));
    if (row.location) body.append(el("span", "calendar-row-place", row.location));
    // Same fix as the Tasks card: notes were stored and never shown.
    if (row.notes && row.notes.trim()) {
      body.append(el("span", "calendar-row-notes", row.notes.trim()));
    }
    item.append(body);

    if (row.kind === "feed") {
      item.append(el("span", "calendar-tag", "SUB"));

      // A subscribed event stays non-editable and non-deletable -- it is
      // not his event. The REMINDER is his, though, so it gets a control.
      // The opt-in is stored against the event's iCalendar uid in a record
      // of its own; see client/core/feed-reminders.js for why it cannot
      // live on the event.
      const chosen = feedReminderMap.get(row.id) || [];
      const bell = el(
        "button", "calendar-remind",
        chosen.length ? `Remind (${chosen.length})` : "Remind",
      );
      bell.type = "button";
      if (chosen.length) bell.classList.add("calendar-remind-on");
      bell.setAttribute(
        "aria-label",
        `Reminders for ${row.title}`,
      );
      bell.setAttribute("aria-expanded", remindingUid === row.id ? "true" : "false");
      bell.addEventListener("click", () => {
        remindingUid = remindingUid === row.id ? null : row.id;
        render();
      });
      item.append(bell);

      if (remindingUid === row.id) {
        const picker = buildReminderPicker({
          initial: chosen,
          allDay: Boolean(row.allDay),
          classes: {
            field: "calendar-remind-panel",
            label: "event-label",
            chips: "event-chips",
            chip: "event-chip",
          },
        });
        const save = el("button", "event-submit", "Save reminders");
        save.type = "button";
        save.addEventListener("click", async () => {
          save.disabled = true;
          try {
            await feedReminders.set(row.id, picker.read(), { allDay: Boolean(row.allDay) });
            remindingUid = null;
            await loadLocal();
            render();
          } finally {
            save.disabled = false;
          }
        });
        picker.field.append(save);
        item.append(picker.field);
      }
      return item;
    }
    if (row.kind === "reminder") {
      // Tickable in place. The box is the ONLY thing that removes a
      // reminder, so it has to be reachable everywhere one is shown --
      // EXCEPT on a projected occurrence (expand.js sets row.projected when a
      // repeating reminder is drawn on a date it has not reached yet).
      // Ticking one of those would roll the reminder forward from its real due
      // date, leaving the row he pressed exactly where it was.
      if (!row.projected) {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.className = "overdue-check check";
        box.setAttribute("aria-label", `Done: ${row.title}`);
        box.addEventListener("change", async () => {
          box.disabled = true;
          await remindersModel.complete(row.id, today);
          await loadLocal();
          render();
        });
        item.prepend(box);
      }
      if (row.projected) item.classList.add("is-projected");
      item.append(el("span", "calendar-tag", "REM"));

      const edit = el("button", "calendar-edit", "Edit");
      edit.type = "button";
      edit.addEventListener("click", () => {
        editingReminder = row.id;
        editing = null;
        adding = false;
        render();
      });
      const actions = el("div", "calendar-row-actions");
      actions.append(edit);
      item.append(actions);
      return item;
    }

    const edit = el("button", "calendar-edit", "Edit");
    edit.type = "button";
    edit.addEventListener("click", () => { editing = row.id; adding = false; render(); });

    const del = el("button", "calendar-delete", "Delete");
    del.type = "button";
    // Two-step, matching the project delete in tasks.js: one tap arms, the
    // next confirms. An unundoable action sitting next to Edit is not a place
    // for a single tap.
    let armed = false;
    del.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        del.textContent = "Sure?";
        del.classList.add("calendar-delete-armed");
        return;
      }
      await eventsModel.remove(row.id);
      await loadLocal();
      render();
    });

    const actions = el("div", "calendar-row-actions");
    actions.append(edit, del);
    item.append(actions);
    return item;
  }

  // MONTH VIEW ONLY since Phase 4's second pass. The Day view has no list
  // under it any more: the timeline IS the day, and a second copy of the same
  // information below it was something to scroll past to reach the add
  // button. In Month the grid only shows dots, so the list still earns its
  // place -- you need somewhere to read the day you just clicked.
  function buildAgenda(index) {
    const agenda = el("div", "calendar-agenda");

    const head = el("div", "calendar-agenda-head");
    head.append(el("h3", "calendar-agenda-title", agendaHeading(selected, today)));
    agenda.append(head);

    const rows = index.get(selected) || [];

    const list = el("ul", "calendar-rows");
    for (const row of rows) list.append(buildRow(row));
    agenda.append(list);
    return agenda;
  }

  // The one way to add an event, in every view. Floating bottom-right over
  // the panel rather than inline in a list -- reachable without scrolling
  // past a whole day of timeline to find it.
  //
  // Keeps the class name .calendar-add: it is still the add button, and the
  // verification harness drives it by that name.
  // PINNED, in every view, above everything. An overdue reminder is one he
  // has already walked past once; putting it in the flow of the day would let
  // him walk past it again. It clears when the box is ticked and at no other
  // time -- which is the whole feature.
  function buildOverdueStrip() {
    const sections = sectionReminders(reminders, today);
    if (sections.overdue.length === 0) return null;

    const strip = el("div", "overdue-strip");
    strip.append(el(
      "h3", "overdue-strip-title",
      sections.overdue.length === 1
        ? "1 overdue reminder"
        : `${sections.overdue.length} overdue reminders`,
    ));

    const list = el("ul", "overdue-rows");
    for (const r of sections.overdue) {
      const item = el("li", "overdue-row");

      const box = document.createElement("input");
      box.type = "checkbox";
      box.className = "overdue-check check";
      box.setAttribute("aria-label", `Done: ${r.title}`);
      box.addEventListener("change", async () => {
        box.disabled = true;
        await remindersModel.complete(r.id, today);
        await loadLocal();
        render();
      });

      const body = el("div", "overdue-row-body");
      body.append(el("span", "overdue-row-title", r.title));
      body.append(el(
        "span", "overdue-row-when",
        r.at ? `${r.due} at ${r.at}` : r.due,
      ));

      const edit = el("button", "calendar-edit", "Edit");
      edit.type = "button";
      edit.addEventListener("click", () => {
        editingReminder = r.id;
        editing = null;
        adding = false;
        render();
      });

      item.append(box, body, edit);
      list.append(item);
    }
    strip.append(list);
    return strip;
  }

  function buildAddButton() {
    const add = el("button", "calendar-add", "+");
    add.type = "button";
    add.setAttribute("aria-label", `Add an event on ${selected}`);
    add.addEventListener("click", () => { adding = true; editing = null; render(); });
    return add;
  }

  // The event form as a sheet over the panel rather than a block shoved into
  // a list: every option on screen at once, and no scrolling to reach it.
  // The event form and the reminder form as siblings behind one button. The
  // toggle is at the top rather than being two separate + buttons, because
  // they answer the same question -- "put something on this day" -- and which
  // kind it is only becomes clear as you fill it in.
  function buildSheet() {
    const editingEvent = editing ? events.find((e) => e.id === editing) : null;
    const editingRem = editingReminder ? reminders.find((r) => r.id === editingReminder) : null;
    const kind = editingRem ? "reminder" : editingEvent ? "event" : addKind;
    const close = () => { adding = false; editing = null; editingReminder = null; render(); };

    const sheet = el("div", "calendar-sheet");
    // Identity check, never `contains` -- a drag that starts inside the form
    // and releases outside it must not discard what you were typing. Same
    // convention as the app overlay itself.
    sheet.addEventListener("click", (e) => { if (e.target === sheet) close(); });

    const sheetPanel = el("div", "calendar-sheet-panel");
    const sheetHead = el("div", "calendar-sheet-head");

    if (editingEvent || editingRem) {
      sheetHead.append(el(
        "h3", "calendar-sheet-title",
        editingRem ? "Edit reminder" : "Edit event",
      ));
    } else {
      const kinds = el("div", "calendar-views calendar-kinds");
      for (const [id, label] of [["event", "Event"], ["reminder", "Reminder"]]) {
        const button = el("button", "calendar-view", label);
        button.type = "button";
        button.dataset.kind = id;
        if (kind === id) {
          button.classList.add("calendar-view-on");
          button.setAttribute("aria-current", "true");
        }
        button.addEventListener("click", () => {
          if (addKind === id) return;
          addKind = id;
          render();
        });
        kinds.append(button);
      }
      sheetHead.append(kinds);
    }

    const sheetClose = el("button", "calendar-close", "Close");
    sheetClose.type = "button";
    sheetClose.addEventListener("click", close);
    sheetHead.append(sheetClose);
    sheetPanel.append(sheetHead);

    const onDone = async (body) => {
      if (kind === "reminder") {
        if (editingRem) await remindersModel.update(editingReminder, body);
        else await remindersModel.add(body);
      } else if (editingEvent) {
        await eventsModel.update(editing, body);
      } else {
        await eventsModel.add(body);
      }
      adding = false;
      editing = null;
      editingReminder = null;
      await loadLocal();
      render();
    };

    const built = kind === "reminder"
      ? buildReminderForm({
        initial: editingRem || { due: selected },
        submitLabel: editingRem ? "Save" : "Add",
        onCancel: close,
        onDone,
      })
      : buildEventForm({
        initial: editingEvent || { date: selected },
        submitLabel: editingEvent ? "Save" : "Add",
        onCancel: close,
        onDone,
      });

    const scroller = el("div", "calendar-sheet-body");
    scroller.append(built.form);
    sheetPanel.append(scroller);
    sheet.append(sheetPanel);
    // After the caller appends it, so the caret lands somewhere that exists.
    queueMicrotask(() => built.titleInput.focus());
    return sheet;
  }
  // Passed to every view that can show a reminder. One definition of what
  // ticking and editing one means, rather than three.
  async function completeReminder(row) {
    await remindersModel.complete(row.id, today);
    await loadLocal();
    render();
  }
  function editReminder(row) {
    editingReminder = row.id;
    editing = null;
    adding = false;
    render();
  }

  function render() {
    const weeks = monthGrid(year, month);
    const index = buildAgendaIndex({
      from: weeks[0][0],
      to: weeks[5][6],
      events,
      reminders,
      feedEvents: feed ? feed.events : [],
      // A repeating reminder draws its future occurrences HERE and only here.
      // This is the surface that answers "what does my month look like", where
      // a fortnightly reminder appearing once was simply wrong. The dashboard
      // card lists what is outstanding today and the push pass decides what to
      // buzz about -- neither wants a date he has not reached yet.
      expandReminders: true,
    });

    // The panel owns the floating button and the sheet directly, so neither
    // scrolls with the body. render() is the only thing that paints; leaving
    // stragglers behind would stack a second + on every repaint.
    for (const node of panel.querySelectorAll(".calendar-add, .calendar-sheet")) {
      node.remove();
    }

    head.textContent = "";
    head.append(buildHeader());
    const overdue = buildOverdueStrip();
    if (overdue) head.append(overdue);

    body.textContent = "";
    const notice = stalenessLine(feed, offline);
    if (notice) body.append(el("p", "calendar-notice", notice));

    // Day shows the timeline plus the agenda beneath it (the agenda is where
    // add/edit lives, and a form inside an absolutely-positioned block would
    // be unusable). Month shows the grid plus the same agenda -- so the agenda
    // is common to both and only the thing above it changes.
    if (view === "day") {
      body.append(buildDayView({
        rows: index.get(selected) || [],
        nowMinutes: selected === today ? minutesNow() : null,
        onEdit: (row) => { editing = row.id; adding = false; render(); },
        onCompleteReminder: completeReminder,
        onEditReminder: editReminder,
        onDelete: async (row) => {
          await eventsModel.remove(row.id);
          await loadLocal();
          render();
        },
      }));
    } else if (view === "week") {
      body.append(buildWeekView({
        days: Array.from({ length: WEEK_DAYS }, (_, i) => {
          const date = addDays(selected, i);
          return { date, rows: index.get(date) || [] };
        }),
        today,
        nowMinutes: minutesNow(),
        onEdit: (row) => { editing = row.id; adding = false; render(); },
        onCompleteReminder: completeReminder,
        onEditReminder: editReminder,
        onPickDay: (date) => { selected = date; view = "day"; render(); },
      }));
    } else {
      body.append(buildGrid(weeks, index));
      body.append(buildAgenda(index));
    }

    panel.append(buildAddButton());
    if (adding || editing || editingReminder) panel.append(buildSheet());
  }

  // Paint from local data and the cache immediately -- this is a local-first
  // app and the month must not be blank while a fetch is in flight. Then
  // refresh from the server and repaint. Two triggers, not one: the lesson
  // from the empty-dashboard-labelled-Synced bug.
  (async () => {
    await loadLocal();
    const cached = await feedClient.cached();
    feed = cached.feed;
    render();

    const fresh = await feedClient.load();
    feed = fresh.feed;
    offline = fresh.offline;
    render();
  })().catch((err) => {
    console.error("calendar failed to load:", err);
    head.textContent = "";
    body.textContent = "";
    body.append(el("p", "calendar-empty", "Couldn't load the calendar. Reload to try again."));
  });

  return function unmount() {
    document.removeEventListener("keydown", onKey);
    root.textContent = "";
  };
}
