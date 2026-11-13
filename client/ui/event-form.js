// Add/edit an event. Same split as task-form.js: the two pure functions
// below are the single source of truth for what the controls mean, tested
// directly, and the DOM builder just wires them up -- so a populate-then-
// submit round trip is testable without a DOM environment.
//
// The repeat controls are IMPORTED from repeat-controls.js, not reimplemented.
// They are the one place that decides how a repeat rule serialises, and a
// local copy is exactly the "chassis component or local imitation?" mistake
// the Console build kept catching.
//
// Phase 4 deleted EVENT_REPEAT_KINDS, which used to filter this form down to
// four of the six kinds. The reasoning behind that filter was sound -- a kind
// shipped without its control produces a rule with an empty weekdays array,
// which is the shape that made a repeating task stop repeating forever -- but
// the fix was to build the control, not to hide the kind.

import { buildRepeatControls, repeatFormValues, repeatFromFormValues } from "./repeat-controls.js";
import { RepeatValidationError } from "../core/tasks-model.js";
import { assertValidEvent, EventValidationError } from "../core/events-model.js";
import { buildReminderPicker } from "./reminder-picker.js";

export function eventFormValues(event = {}) {
  return {
    title: event.title || "",
    notes: event.notes || "",
    date: event.date || "",
    endDate: event.endDate || "",
    start: event.start || "",
    end: event.end || "",
    location: event.location || "",
    alerts: Array.isArray(event.alerts) ? event.alerts : [],
    allDay: !event.start,
    multiDay: Boolean(event.endDate && event.endDate !== event.date),
    ...repeatFormValues(event.repeat),
  };
}

export function eventFromFormValues(values) {
  // The checkboxes win over whatever is left sitting in the inputs they
  // disable. Reading the inputs directly would save an "all day" event that
  // still carries 14:30 the moment someone unticks a box.
  const allDay = Boolean(values.allDay);
  const multiDay = Boolean(values.multiDay);

  let repeat = null;
  if (values.repeatKind) {
    try {
      repeat = repeatFromFormValues({
        ...values,
        kind: values.repeatKind,
        // An event is never "completed", so a completion anchor has no
        // meaning here. Forced rather than passed through.
        anchor: "date",
      });
    } catch (err) {
      // repeatFromFormValues throws its own error class, which the form's
      // submit handler would not otherwise catch. Translated so there is
      // exactly one error type to handle.
      if (err instanceof RepeatValidationError) throw new EventValidationError(err.message);
      throw err;
    }
  }

  const body = {
    title: String(values.title || "").trim(),
    notes: String(values.notes || ""),
    date: values.date || null,
    endDate: multiDay && values.endDate ? values.endDate : null,
    start: allDay ? null : (values.start || null),
    end: allDay ? null : (values.end || null),
    location: String(values.location || ""),
    repeat,
    // The unit follows the all-day checkbox, not whatever is left in the
    // control -- the same reason the times above are read from `allDay`
    // rather than straight off the inputs.
    alerts: Array.isArray(values.alerts) ? values.alerts : [],
    createdAt: values.createdAt || Date.now(),
  };

  // Throws before the caller does anything, which is what lets the submit
  // handler show a message without having created a thing first.
  assertValidEvent(body);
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

function textInput(type, value, { maxLength } = {}) {
  const input = document.createElement("input");
  input.type = type;
  input.className = "event-input";
  input.value = value || "";
  if (maxLength) input.maxLength = maxLength;
  return input;
}

function checkboxRow(labelText, checked) {
  const row = document.createElement("label");
  row.className = "event-toggle-row";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "event-checkbox check";
  box.checked = checked;
  const text = document.createElement("span");
  text.textContent = labelText;
  row.append(box, text);
  return { row, box };
}

export function buildEventForm({ initial = {}, submitLabel = "Save", onDone, onCancel }) {
  const values = eventFormValues(initial);

  const form = document.createElement("form");
  form.className = "event-form";

  const titleField = fieldWrap("Title");
  const titleInput = textInput("text", values.title, { maxLength: 200 });
  titleInput.required = true;
  titleField.append(titleInput);

  const dateField = fieldWrap("Date");
  const dateInput = textInput("date", values.date);
  dateInput.required = true;
  dateField.append(dateInput);

  const { row: allDayRow, box: allDayBox } = checkboxRow("All day", values.allDay);

  const timesField = fieldWrap("Time");
  const startInput = textInput("time", values.start);
  const endInput = textInput("time", values.end);
  const timesRow = document.createElement("div");
  timesRow.className = "event-times";
  timesRow.append(startInput, endInput);
  timesField.append(timesRow);

  const { row: multiDayRow, box: multiDayBox } = checkboxRow("Runs over several days", values.multiDay);

  const endDateField = fieldWrap("Last day");
  const endDateInput = textInput("date", values.endDate);
  endDateField.append(endDateInput);

  const locationField = fieldWrap("Location");
  const locationInput = textInput("text", values.location, { maxLength: 200 });
  locationField.append(locationInput);

  const notesField = fieldWrap("Notes");
  const notesInput = document.createElement("textarea");
  notesInput.className = "event-input";
  notesInput.rows = 2;
  notesInput.value = values.notes;
  notesField.append(notesInput);

  // All six kinds, with the weekday and nth clusters that make two of them
  // meaningful. showAnchor is false: repeatFromFormValues is called below with
  // anchor forced to "date", because an event is never completed.
  const repeat = buildRepeatControls({
    initial: initial.repeat,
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
  const repeatField = repeat.kindField;

  const alerts = buildReminderPicker({
    initial: values.alerts,
    allDay: values.allDay,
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

  function syncEnabled() {
    timesField.hidden = allDayBox.checked;
    // An all-day event has no start to count minutes back from, so the
    // whole menu changes units. setAllDay drops anything not on the new one.
    alerts.setAllDay(allDayBox.checked);
    endDateField.hidden = !multiDayBox.checked;
    // A repeating multi-day event is refused by the model, so take the
    // control away here rather than letting him fill the whole form and be
    // rejected on save.
    repeat.select.disabled = multiDayBox.checked;
    if (multiDayBox.checked) repeat.applyValues(repeatFormValues(null));
  }
  allDayBox.addEventListener("change", syncEnabled);
  multiDayBox.addEventListener("change", syncEnabled);
  syncEnabled();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    status.hidden = true;

    // Read once: values() walks the DOM, and the spread below plus the
    // repeatKind alias must describe the SAME reading of the controls.
    const repeatValues = repeat.values();

    let body;
    try {
      body = eventFromFormValues({
        title: titleInput.value,
        notes: notesInput.value,
        date: dateInput.value,
        endDate: endDateInput.value,
        start: startInput.value,
        end: endInput.value,
        location: locationInput.value,
        allDay: allDayBox.checked,
        multiDay: multiDayBox.checked,
        ...repeatValues,
        repeatKind: repeatValues.kind,
        alerts: alerts.read(),
        createdAt: initial.createdAt,
      });
    } catch (err) {
      if (!(err instanceof EventValidationError)) throw err;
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
    titleField, dateField, allDayRow, timesField,
    multiDayRow, endDateField, locationField, notesField,
    repeatField, repeat.detail, alerts.field, status, actions,
  );

  return { form, titleInput };
}
