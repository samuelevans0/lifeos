import { lineIcon } from "./line-icon.js";

const dayKey = date => date.toISOString().slice(0, 10);
const monthTitle = new Intl.DateTimeFormat("en-US", {month:"long",year:"numeric",timeZone:"UTC"});
const dayTitle = new Intl.DateTimeFormat("en-US", {dateStyle:"long",timeZone:"UTC"});

export function freezeRange(today, onRange) {
  const controls = document.createDocumentFragment();
  const open = document.createElement("button");
  open.type = "button";
  open.className = "settings-action";
  open.textContent = "Freeze habits";
  open.setAttribute("aria-haspopup", "dialog");
  const picker = document.createElement("dialog");
  picker.className = "freeze-range";
  picker.setAttribute("aria-label", "Freeze habits");
  const header = document.createElement("div");
  header.className = "freeze-header";
  const label = document.createElement("strong");
  label.setAttribute("aria-live", "polite");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Cancel";
  close.onclick = () => picker.close();
  header.append(label, close);
  controls.append(open, picker);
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
  picker.append(header, bar, grid);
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
        picker.close();
        onRange(from,to);
      };
      grid.append(day);
      date.setUTCDate(date.getUTCDate()+1);
    }
  }
  open.onclick = () => {
    start = null;
    month.setTime(Date.parse(today.slice(0, 7) + "-01T00:00:00Z"));
    label.textContent = "Freeze habits";
    paint();
    picker.showModal();
    grid.querySelector("[aria-current]").focus({preventScroll:true});
  };
  picker.onkeydown = event => {
    if (event.key === "Escape") event.stopPropagation();
  };
  picker.onclick = event => {
    if (event.target !== picker) return;
    const rect = picker.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) picker.close();
  };
  return controls;
}
