// The Today timeline. Renders what layoutDay computed and decides nothing
// itself -- the same model/view split as calendar-card.js and habits.js, so
// the geometry stays testable and this file stays a painter.
//
// Every string reaching the DOM goes through textContent. Feed titles are
// written by whoever owns the subscribed calendar.

import { layoutDay } from "../core/day-timeline.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function hourLabel(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:00`;
}

function timeLabel(row) {
  if (row.allDay) return "all-day";
  return row.end ? `${row.start}-${row.end}` : row.start;
}

// The blocks carry their position in MINUTES and never in pixels; app.css
// multiplies by --minute. That is what makes the whole view's zoom one number
// in the stylesheet rather than a constant duplicated in here.
function positionBlock(node, block) {
  node.style.setProperty("--top", String(block.topMinutes));
  node.style.setProperty("--height", String(block.heightMinutes));
  node.style.setProperty("--col", String(block.column));
  node.style.setProperty("--cols", String(block.columns));
}

export function buildDayView({
  rows = [],
  nowMinutes = null,
  onEdit,
  onDelete,
  onRemind,
}) {
  const { blocks, allDay, range } = layoutDay(rows);
  const wrap = el("div", "day-view");

  // All-day rows and untimed tasks first, in a strip that does not scroll with
  // the clock. They have no position on it.
  if (allDay.length) {
    const strip = el("ul", "day-allday");
    for (const row of allDay) {
      const item = el("li", `day-allday-row day-allday-row-${row.kind}`);
      item.append(el("span", "day-allday-title", row.title));
      if (row.kind === "feed") item.append(el("span", "calendar-tag", "SUB"));
      if (row.kind === "task") item.append(el("span", "calendar-tag", "TASK"));
      strip.append(item);
    }
    wrap.append(strip);
  }

  const grid = el("div", "day-grid");
  const span = range.endMinutes - range.startMinutes;
  grid.style.setProperty("--span", String(span));

  // One rule per hour, on the hour, from the first whole hour inside the range.
  const firstHour = Math.ceil(range.startMinutes / 60) * 60;
  for (let m = firstHour; m <= range.endMinutes; m += 60) {
    const line = el("div", "day-hour");
    line.style.setProperty("--top", String(m - range.startMinutes));
    line.append(el("span", "day-hour-label", hourLabel(m)));
    grid.append(line);
  }

  for (const block of blocks) {
    const { row } = block;
    const node = el("article", `day-block day-block-${row.kind}`);
    positionBlock(node, block);

    node.append(el("span", "day-block-time", timeLabel(row)));
    node.append(el("span", "day-block-title", row.title));
    if (row.location) node.append(el("span", "day-block-place", row.location));

    if (row.kind === "feed") {
      node.append(el("span", "calendar-tag", "SUB"));
      if (onRemind) {
        const bell = el("button", "calendar-remind", "Remind");
        bell.type = "button";
        bell.addEventListener("click", (e) => { e.stopPropagation(); onRemind(row); });
        node.append(bell);
      }
    } else if (row.kind === "event" && onEdit) {
      // The whole block is the edit target here, not a separate button: a
      // block can be twenty pixels tall, and a button inside one of those is
      // not a control anybody can hit.
      node.classList.add("day-block-editable");
      node.tabIndex = 0;
      node.setAttribute("role", "button");
      node.setAttribute("aria-label", `Edit ${row.title}`);
      const open = () => onEdit(row);
      node.addEventListener("click", open);
      node.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
      });
      if (onDelete) {
        const del = el("button", "day-block-delete", "×");
        del.type = "button";
        del.setAttribute("aria-label", `Delete ${row.title}`);
        // Two-step, matching the agenda and the project delete in tasks.js:
        // one tap arms, the next confirms.
        let armed = false;
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!armed) {
            armed = true;
            del.textContent = "?";
            del.classList.add("calendar-delete-armed");
            return;
          }
          onDelete(row);
        });
        node.append(del);
      }
    }

    grid.append(node);
  }

  // Only when the selected day IS today, and only when the time actually falls
  // inside the visible range. A now line pinned to the top of a view that
  // starts at 07:00 while it is 05:00 is a lie about where you are in the day.
  if (nowMinutes !== null
    && nowMinutes >= range.startMinutes
    && nowMinutes <= range.endMinutes) {
    const line = el("div", "day-now");
    line.style.setProperty("--top", String(nowMinutes - range.startMinutes));
    line.setAttribute("aria-hidden", "true");
    grid.append(line);
  }

  wrap.append(grid);

  if (blocks.length === 0 && allDay.length === 0) {
    wrap.append(el("p", "calendar-empty", "Nothing on this day."));
  }

  return wrap;
}
