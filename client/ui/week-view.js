// The desktop week view: today on the left, the next five days to its right.
//
// It exists because the Calendar app was a narrow column floating in the
// middle of a 1900px screen with empty space either side -- the owner drew
// arrows at both margins. A day at a time is the right shape for a phone and
// the wrong one for a desktop.
//
// Renders what layoutWeek computed and decides nothing itself, the same split
// day-view.js follows. Every string reaching the DOM goes through textContent.

import { layoutWeek } from "../core/day-timeline.js";

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function hourLabel(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:00`;
}

// Same box as the day view's, and for the same reason: a reminder is removed
// by ticking it and by nothing else, so every surface that shows one has to
// offer the tick.
// NO BOX ON A PROJECTED OCCURRENCE (row.projected, set by expand.js when a
// repeating reminder is drawn on a date it has not reached yet). Ticking one
// would roll the reminder forward from its REAL due date, so the row he
// pressed would stay put and a different one would move -- a box that lies
// about what it does is worse than no box at all.
function reminderCheck(row, onComplete) {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "overdue-check check";
  box.setAttribute("aria-label", `Done: ${row.title}`);
  box.addEventListener("click", (e) => e.stopPropagation());
  box.addEventListener("change", () => {
    box.disabled = true;
    onComplete(row);
  });
  return box;
}

function weekdayOfIso(iso) {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

export function buildWeekView({
  days = [],
  today,
  nowMinutes = null,
  onEdit,
  onPickDay,
  onCompleteReminder,
  onEditReminder,
}) {
  const { columns, range } = layoutWeek(days);
  const span = range.endMinutes - range.startMinutes;

  const wrap = el("div", "week-view");
  wrap.style.setProperty("--days", String(Math.max(1, columns.length)));

  // --- the pinned header: one cell per day, plus its all-day rows ---------
  //
  // Sticky rather than a separate scroll container. The owner asked for
  // all-day items at the top; they must stay there while the clock scrolls,
  // and they must stay aligned with their own column, which a second element
  // outside this grid could not guarantee.
  const header = el("div", "week-head");
  header.append(el("div", "week-gutter-cell"));

  for (const col of columns) {
    const cell = el("div", "week-head-cell");
    if (col.date === today) cell.classList.add("week-head-today");

    const label = el("button", "week-head-day");
    label.type = "button";
    label.append(el("span", "week-head-name", WEEKDAY_SHORT[weekdayOfIso(col.date)]));
    label.append(el("span", "week-head-num", String(Number(col.date.slice(8, 10)))));
    label.setAttribute("aria-label", `Show ${col.date}`);
    if (onPickDay) label.addEventListener("click", () => onPickDay(col.date));
    cell.append(label);

    if (col.allDay.length) {
      const strip = el("ul", "week-allday");
      for (const row of col.allDay) {
        const item = el("li", `week-allday-row week-allday-row-${row.kind}`);
        if (row.projected) item.classList.add("is-projected");
        if (row.kind === "reminder" && !row.projected && onCompleteReminder) {
          item.append(reminderCheck(row, onCompleteReminder));
        }
        item.append(el("span", "week-allday-text", row.title));
        item.title = row.title;
        if (row.kind === "reminder" && onEditReminder) {
          item.classList.add("week-allday-editable");
          item.addEventListener("click", (e) => {
            if (e.target.type === "checkbox") return;
            onEditReminder(row);
          });
        }
        strip.append(item);
      }
      cell.append(strip);
    }
    header.append(cell);
  }
  wrap.append(header);

  // --- the clock ----------------------------------------------------------
  const body = el("div", "week-body");
  body.style.setProperty("--span", String(span));

  const gutter = el("div", "week-gutter");
  const firstHour = Math.ceil(range.startMinutes / 60) * 60;
  for (let m = firstHour; m <= range.endMinutes; m += 60) {
    const label = el("span", "week-hour-label", hourLabel(m));
    label.style.setProperty("--top", String(m - range.startMinutes));
    gutter.append(label);
  }
  body.append(gutter);

  for (const col of columns) {
    const dayCol = el("div", "week-col");
    if (col.date === today) dayCol.classList.add("week-col-today");

    for (let m = firstHour; m <= range.endMinutes; m += 60) {
      const line = el("div", "week-hour");
      line.style.setProperty("--top", String(m - range.startMinutes));
      dayCol.append(line);
    }

    for (const block of col.blocks) {
      const { row } = block;
      const node = el("article", `day-block day-block-${row.kind}`);
      if (row.projected) node.classList.add("is-projected");
      node.style.setProperty("--top", String(block.topMinutes));
      node.style.setProperty("--height", String(block.heightMinutes));
      node.style.setProperty("--col", String(block.column));
      node.style.setProperty("--cols", String(block.columns));

      node.append(el("span", "day-block-time", row.end ? `${row.start}-${row.end}` : row.start));
      node.append(el("span", "day-block-title", row.title));
      if (row.location) node.append(el("span", "day-block-place", row.location));
      // The full text on hover, since a week column is narrow enough that a
      // block often shows only its first line.
      node.title = [row.title, row.location, row.notes].filter(Boolean).join(" · ");

      if (row.kind === "reminder") {
        if (!row.projected && onCompleteReminder) node.prepend(reminderCheck(row, onCompleteReminder));
        if (onEditReminder) {
          node.classList.add("day-block-editable");
          node.tabIndex = 0;
          node.setAttribute("role", "button");
          node.setAttribute("aria-label", `Edit ${row.title}`);
          const open = () => onEditReminder(row);
          node.addEventListener("click", open);
          node.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
          });
        }
      } else if (row.kind === "feed") {
        node.append(el("span", "calendar-tag", "SUB"));
      } else if (row.kind === "event" && onEdit) {
        node.classList.add("day-block-editable");
        node.tabIndex = 0;
        node.setAttribute("role", "button");
        node.setAttribute("aria-label", `Edit ${row.title}`);
        const open = () => onEdit(row);
        node.addEventListener("click", open);
        node.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
        });
      }
      dayCol.append(node);
    }

    // Only on today's column, and only when the time is actually inside the
    // visible range -- same rule as the day view.
    if (col.date === today
      && nowMinutes !== null
      && nowMinutes >= range.startMinutes
      && nowMinutes <= range.endMinutes) {
      const line = el("div", "day-now");
      line.style.setProperty("--top", String(nowMinutes - range.startMinutes));
      line.setAttribute("aria-hidden", "true");
      dayCol.append(line);
    }

    body.append(dayCol);
  }

  wrap.append(body);

  // Scroll the interesting part of the week into view, same reasoning as the
  // day view: opening at 07:00 when it is half past four means the first thing
  // you do every time is scroll.
  const anchor = nowMinutes !== null
    && nowMinutes >= range.startMinutes
    && nowMinutes <= range.endMinutes
    ? nowMinutes - range.startMinutes
    : null;

  if (anchor !== null) {
    requestAnimationFrame(() => {
      const scroller = wrap.closest(".calendar-body");
      if (!scroller) return;
      const perMinute = body.getBoundingClientRect().height / Math.max(1, span);
      scroller.scrollTop = Math.max(0, body.offsetTop + anchor * perMinute - scroller.clientHeight / 3);
    });
  }

  return wrap;
}
