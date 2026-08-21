// The multi-select offset control, built once for the event form, the task
// form, and the bell on a subscribed-calendar row.
//
// Toggle chips rather than checkboxes. Ten checkboxes is a wall of boxes in a
// form that is already six fields tall; ten chips is one line that wraps. They
// are <button aria-pressed> rather than styled <input type=checkbox>, because
// that is what a toggle is and it needs no label-for plumbing.

import { offsetsFor, normaliseReminders } from "../core/reminders.js";

export function buildReminderPicker({
  initial = [],
  allDay = false,
  classes,
}) {
  const { field, label, chips: chipsClass, chip: chipClass } = classes;

  const wrap = document.createElement("div");
  wrap.className = field;
  const labelEl = document.createElement("label");
  labelEl.className = label;
  labelEl.textContent = "Remind me";
  wrap.append(labelEl);

  const chips = document.createElement("div");
  chips.className = chipsClass;
  wrap.append(chips);

  let mode = Boolean(allDay);
  // Kept as a Set rather than read back off the DOM, so setAllDay can decide
  // what survives a unit change without the buttons it is about to destroy.
  let chosen = new Set(normaliseReminders(initial, mode));

  function paint() {
    chips.textContent = "";
    for (const option of offsetsFor(mode)) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = chipClass;
      chip.dataset.offset = String(option.value);
      chip.textContent = option.label;
      const on = chosen.has(option.value);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
      if (on) chip.classList.add(`${chipClass}-on`);
      chip.addEventListener("click", () => {
        if (chosen.has(option.value)) chosen.delete(option.value);
        else chosen.add(option.value);
        paint();
      });
      chips.append(chip);
    }
  }
  paint();

  return {
    field: wrap,

    read() {
      return normaliseReminders([...chosen], mode);
    },

    applyValues(values, nextAllDay = mode) {
      mode = Boolean(nextAllDay);
      chosen = new Set(normaliseReminders(values, mode));
      paint();
    },

    // Swaps the menu AND drops any chosen offset that is not on the new one.
    // Without the drop, ticking "All day" after choosing "5 minutes before"
    // leaves a value in the form that the model will refuse on save -- a
    // rejection caused by a control the owner can no longer even see.
    setAllDay(nextAllDay) {
      const next = Boolean(nextAllDay);
      if (next === mode) return;
      mode = next;
      const allowed = new Set(offsetsFor(mode).map((o) => o.value));
      chosen = new Set([...chosen].filter((v) => allowed.has(v)));
      paint();
    },
  };
}
