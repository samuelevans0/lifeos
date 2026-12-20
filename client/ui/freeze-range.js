import { lineIcon } from "./line-icon.js";

const dayKey = date => date.toISOString().slice(0, 10);
const monthTitle = new Intl.DateTimeFormat("en-US", {month:"long",year:"numeric",timeZone:"UTC"});
const dayTitle = new Intl.DateTimeFormat("en-US", {dateStyle:"long",timeZone:"UTC"});

export function freezeRange(today, onRange) {
  const picker = document.createElement("details");
  picker.className = "freeze-range";
  const label = document.createElement("summary");
  label.textContent = "Freeze dates";
  const bar = document.createElement("div");
  bar.className = "freeze-month";
  const title = document.createElement("strong");
  title.setAttribute("aria-live","polite");
  const grid = document.createElement("div");
  grid.className = "freeze-days";
  const month = new Date(today.slice(0, 7) + "-01T00:00:00Z");
  let start = null;

  function step(delta) {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("aria-label", delta < 0 ? "Previous month" : "Next month");
    button.append(lineIcon("back",18));
    button.onclick = () => {
      month.setUTCMonth(month.getUTCMonth() + delta);
      paint();
    };
    return button;
  }
  const previous = step(-1);
  bar.append(previous, title, step(1));
  picker.append(label, bar, grid);
  function paint() {
    title.textContent = monthTitle.format(month);
    previous.disabled = dayKey(month).slice(0,7) === today.slice(0,7);
    grid.replaceChildren();
    for (const name of ["Su","Mo","Tu","We","Th","Fr","Sa"]) {
      const heading = document.createElement("span");
      heading.textContent = name;
      grid.append(heading);
    }
    const date = new Date(month);
    while (date.getUTCMonth() === month.getUTCMonth()) {
      const value = dayKey(date);
      const day = document.createElement("button");
      day.type = "button";
      day.textContent = date.getUTCDate();
      day.disabled = value < today;
      day.setAttribute("aria-label",dayTitle.format(date));
      day.setAttribute("aria-pressed", String(value === start));
      if (value === today) day.setAttribute("aria-current","date");
      if (date.getUTCDate() === 1) day.style.gridColumnStart = date.getUTCDay() + 1;
      day.onclick = () => {
        if (!start) {
          start = value;
          day.setAttribute("aria-pressed","true");
          label.textContent = dayTitle.format(new Date(value)) + " to …";
          return;
        }
        const [from,to] = [start,value].sort();
        picker.open = false;
        onRange(from,to);
      };
      grid.append(day);
      date.setUTCDate(date.getUTCDate()+1);
    }
  }
  picker.ontoggle = () => {
    if (picker.open) paint();
    else {
      start = null;
      label.textContent = "Freeze dates";
    }
  };
  return picker;
}
