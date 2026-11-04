// Add/edit a reminder. Sibling of event-form.js and deliberately the same
// shape: two pure functions that are the single source of truth for what the
// controls mean, tested directly, and a DOM builder that only wires them up --
// so a populate-then-submit round trip is testable with no DOM at all.
//
// The repeat cluster and the alert picker are IMPORTED, not reimplemented.
// Phase 4 extracted them so two forms could share them; Phase 5 made the two
// forms events and reminders.

import { buildRepeatControls, repeatFormValues, repeatFromFormValues } from "./repeat-controls.js";
import { buildReminderPicker } from "./reminder-picker.js";
import { reminderOptionsFor, reminderLockedFor, reminderAlertNote } from "../core/reminders.js";
import { RepeatValidationError } from "../core/tasks-model.js";
import { assertValidReminder, ReminderRecordError } from "../core/reminders-model.js";

export function reminderFormValues(reminder = {}) {
  return {
    title: reminder.title || "",
    notes: reminder.notes || "",
    due: reminder.due || "",
    at: reminder.at || "",
    timed: Boolean(reminder.at),
    alerts: Array.isArray(reminder.alerts) ? reminder.alerts : [],
    ...repeatFormValues(reminder.repeat),
  };
}

export function reminderFromFormValues(values) {
  // The checkbox wins over whatever is left sitting in the time input, the
  // same rule the event form applies to its all-day box. Reading the input
  // directly would save an all-day reminder still carrying 18:00 the moment
  // someone unticks the box.
  const timed = Boolean(values.timed);

  let repeat = null;
  if (values.repeatKind) {
    try {
      repeat = repeatFromFormValues({
        ...values,
        kind: values.repeatKind,
        // A reminder reschedules from its DUE date, never from the day it was
        // ticked -- the owner's explicit choice. There is no completion anchor
        // to offer, so it is forced rather than passed through.
        anchor: "date",
      });
    } catch (err) {
      if (err instanceof RepeatValidationError) throw new ReminderRecordError(err.message);
      throw err;
    }
  }

  const body = {
    title: String(values.title || "").trim(),
    notes: String(values.notes || ""),
    due: values.due || null,
    at: timed ? (values.at || null) : null,
    repeat,
    // Untimed means ON THE DAY AND NOTHING ELSE. Enforced here as well as in
    // the picker, because this function is the tested one -- a caller that
    // builds values by hand must not be able to smuggle "1 day before" back
    // in through a form that no longer offers it.
    alerts: timed && Array.isArray(values.alerts) ? values.alerts : [],
    completedAt: values.completedAt ?? null,
    createdAt: values.createdAt || Date.now(),
  };

  // Throws before the caller does anything, which is what lets the submit
  // handler show a message without having created a thing first.
  assertValidReminder(body);
  return body;
}

function fieldWrap(labelText) {
  const wrap = document.createElement("div");
  wrap.className = "event-field";
  const label = document.createElement("label");
  label.className = "event-label";
  label.textContent = labelText;
  wrap.append(label);
  return wrap;
}

export function buildReminderForm({ initial = {}, submitLabel = "Save", onDone, onCancel }) {
  const values = reminderFormValues(initial);

  const form = document.createElement("form");
  form.className = "event-form";

  const titleField = fieldWrap("Remind me to");
  const titleInput = document.createElement("input");
  titleInput.type = "text";
  titleInput.className = "event-input";
  titleInput.maxLength = 200;
  titleInput.required = true;
  titleInput.value = values.title;
  titleInput.placeholder = "Wash the sleepmask";
  titleField.append(titleInput);

  const dueField = fieldWrap("On");
  const dueInput = document.createElement("input");
  dueInput.type = "date";
  dueInput.className = "event-input";
  dueInput.required = true;
  dueInput.value = values.due;
  dueField.append(dueInput);

  const timedRow = document.createElement("label");
  timedRow.className = "event-toggle-row";
  const timedBox = document.createElement("input");
  timedBox.type = "checkbox";
  timedBox.className = "event-checkbox check";
  timedBox.checked = values.timed;
  const timedText = document.createElement("span");
  timedText.textContent = "At a particular time";
  timedRow.append(timedBox, timedText);

  const atField = fieldWrap("Time");
  const atInput = document.createElement("input");
  atInput.type = "time";
  atInput.className = "event-input";
  atInput.value = values.at;
  atField.append(atInput);

  const notesField = fieldWrap("Notes");
  const notesInput = document.createElement("textarea");
  notesInput.className = "event-input";
  notesInput.rows = 2;
  notesInput.value = values.notes;
  notesField.append(notesInput);

  const repeat = buildRepeatControls({
    initial: initial.repeat,
    // No completion anchor: a reminder always reschedules from its due date.
    showAnchor: false,
    classes: {
      field: "event-field",
      fieldWide: "event-field-wide",
      label: "event-label",
      select: "event-select",
      input: "event-input",
      error: "event-error",
      summary: "event-summary",
      weekdays: "event-weekdays",
      weekdayOption: "event-weekday-option",
      detail: "event-repeat-detail",
    },
  });

  const alerts = buildReminderPicker({
    initial: values.alerts,
    allDay: !values.timed,
    // A reminder's menu is not an event's -- see client/core/reminders.js.
    // Untimed: no menu at all, just the sentence saying it fires on the day.
    // Timed: "At the time" locked on, and the menu is the nudges before it.
    options: reminderOptionsFor,
    locked: reminderLockedFor,
    note: reminderAlertNote,
    classes: {
      field: "event-field event-field-wide",
      label: "event-label",
      chips: "event-chips",
      chip: "event-chip",
    },
  });

  const status = document.createElement("p");
  status.className = "event-error";
  status.hidden = true;

  const actions = document.createElement("div");
  actions.className = "event-actions";
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "event-submit";
  submit.textContent = submitLabel;
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "event-cancel";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => onCancel && onCancel());
  actions.append(submit, cancel);

  // Unticking "At a particular time" empties the alert menu, which is the
  // whole of the new rule and would otherwise look like a rendering fault --
  // hence the sentence the picker paints in its place.
  function syncEnabled() {
    atField.hidden = !timedBox.checked;
    alerts.setAllDay(!timedBox.checked);
  }
  timedBox.addEventListener("change", syncEnabled);
  syncEnabled();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    status.hidden = true;

    const repeatValues = repeat.values();

    let body;
    try {
      body = reminderFromFormValues({
        title: titleInput.value,
        notes: notesInput.value,
        due: dueInput.value,
        at: atInput.value,
        timed: timedBox.checked,
        alerts: alerts.read(),
        ...repeatValues,
        repeatKind: repeatValues.kind,
        completedAt: initial.completedAt ?? null,
        createdAt: initial.createdAt,
      });
    } catch (err) {
      if (!(err instanceof ReminderRecordError)) throw err;
      // Nothing has been created or written at this point, and nothing he
      // typed is cleared -- the Phase 1.1 rule for a rejected save.
      status.textContent = err.message;
      status.hidden = false;
      return;
    }

    submit.disabled = true;
    try {
      await onDone(body);
    } finally {
      submit.disabled = false;
    }
  });

  form.append(
    titleField, dueField, timedRow, atField, notesField,
    repeat.kindField, repeat.detail, alerts.field, status, actions,
  );

  return { form, titleInput };
}
