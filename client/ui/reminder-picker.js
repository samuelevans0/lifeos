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
  // The three seams a REMINDER uses and an event does not. Defaulted to the
  // event behaviour, so event-form.js and the feed bell are untouched.
  //
  //   options -- the clickable menu.
  //   locked  -- offsets that are ALWAYS on: drawn pressed, not clickable,
  //              and never part of read(). A reminder's due moment is one.
  //   note    -- the sentence shown when the menu is empty, so a control that
  //              vanishes still says what happens instead.
  options = offsetsFor,
  locked = () => [],
  note = () => "",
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

  const noteEl = document.createElement("p");
  noteEl.className = "picker-note";
  wrap.append(noteEl);

  let mode = Boolean(allDay);
  // Kept as a Set rather than read back off the DOM, so setAllDay can decide
  // what survives a unit change without the buttons it is about to destroy.
  //
  // Filtered to what is actually on OFFER, not merely to what is a legal
  // offset for the unit. An untimed reminder saved before this rule existed
  // carries "1 day before"; that value is still legal for an all-day EVENT, so
  // normaliseReminders keeps it, and without this filter read() would hand it
  // straight back and re-save the behaviour he asked to be rid of.
  const offered = () => new Set(options(mode).map((o) => o.value));
  let chosen = new Set([...normaliseReminders(initial, mode)].filter((v) => offered().has(v)));

  function paint() {
    chips.textContent = "";

    // Before the choices, because it is the thing that happens first.
    for (const option of locked(mode)) {
      const fixed = document.createElement("span");
      fixed.className = `${chipClass} ${chipClass}-on ${chipClass}-fixed`;
      fixed.textContent = option.label;
      // Not a <button aria-pressed>: it is not a control, and offering one
      // that refuses to toggle is the same lie in a different shape.
      fixed.title = "Always on — the due moment is the thing being announced.";
      chips.append(fixed);
    }

    const menu = options(mode);
    noteEl.textContent = menu.length === 0 ? note(mode) : "";
    noteEl.hidden = noteEl.textContent === "";

    for (const option of menu) {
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
      chosen = new Set([...normaliseReminders(values, mode)].filter((v) => offered().has(v)));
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
      chosen = new Set([...chosen].filter((v) => offered().has(v)));
      paint();
    },
  };
}
