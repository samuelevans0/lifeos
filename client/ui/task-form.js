import { todayCivil } from "../core/civil.js";
import { RepeatValidationError } from "../core/tasks-model.js";
import { buildRepeatControls } from "./repeat-controls.js";
import { buildReminderPicker } from "./reminder-picker.js";

const DAY_BOUNDARY = "00:00";

// The current civil date in the browser's own timezone. Deliberately a
// second copy of habits.js's currentToday() rather than an import from it --
// this file stays self-contained the same way habits.js does not reach into
// this one. A configurable day boundary was considered and removed in the
// final whole-branch review (see habits.js's DAY_BOUNDARY comment and
// client/ui/settings.js's file-level comment) -- deferred to Phase 2, so
// there's still no shared value worth centralizing this around yet.
export function currentToday(now = new Date()) {
  return todayCivil(now, Intl.DateTimeFormat().resolvedOptions().timeZone, DAY_BOUNDARY);
}

// The repeat controls -- the kind picker, the interval, the weekday
// checkboxes, the nth cluster and the anchor -- moved to repeat-controls.js in
// Phase 4 so the event form could build the same ones instead of offering a
// filtered-down four kinds. Re-exported here because tests and event-form.js
// already import the pure pair from this path, and a silent move would break
// the round-trip regression that pins the whole thing.
export { REPEAT_KINDS, repeatFormValues, repeatFromFormValues } from "./repeat-controls.js";

function fieldWrap(labelText) {
  const wrap = document.createElement("div");
  wrap.className = "tasks-add-field";
  const label = document.createElement("label");
  label.className = "tasks-add-label";
  label.textContent = labelText;
  wrap.append(label);
  return wrap;
}

// One form builder shared by "add" and "edit": title, due, scheduled,
// repeat (kind + interval + anchor) and notes, in both places rather than
// two slightly-different forms.
//
// Project is NOT a field here. Assignment is by dragging a task onto a
// project group; creation is the "+ New project" button under the list.
// That is what let this form drop from seven stacked fields to three rows.
export function buildTaskForm({ initial, submitLabel, onDone, onCancel }) {
  const form = document.createElement("form");
  form.className = "tasks-add-form";

  const titleField = fieldWrap("Title");
  const titleInput = document.createElement("input");
  titleInput.type = "text";
  titleInput.className = "tasks-add-input";
  titleInput.required = true;
  titleInput.maxLength = 200;
  titleInput.value = initial.title || "";
  titleField.append(titleInput);

  const dueField = fieldWrap("Due");
  const dueInput = document.createElement("input");
  dueInput.type = "date";
  dueInput.className = "tasks-add-input";
  dueInput.value = initial.due || "";
  dueField.append(dueInput);

  const scheduledField = fieldWrap("Scheduled");
  const scheduledInput = document.createElement("input");
  scheduledInput.type = "date";
  scheduledInput.className = "tasks-add-input";
  scheduledInput.value = initial.scheduled || "";
  scheduledField.append(scheduledInput);

  // Phase 4: an optional clock time. Useful on its own ("call the dentist
  // at 14:00" sorts among the day's appointments instead of to the top of
  // the list), and it is what makes "remind me at the time of" mean
  // anything for a task -- without it there is nothing to count back from.
  const atField = fieldWrap("At");
  const atInput = document.createElement("input");
  atInput.type = "time";
  atInput.className = "tasks-add-input";
  atInput.value = initial.at || "";
  atField.append(atInput);

  const reminders = buildReminderPicker({
    initial: initial.reminders,
    allDay: !initial.at,
    classes: {
      field: "tasks-add-field tasks-add-field-wide",
      label: "tasks-add-label",
      chips: "tasks-add-chips",
      chip: "tasks-add-chip",
    },
  });
  // A task with no time is an all-day thing, so its reminders are measured
  // in days. Typing a time switches the menu to minutes.
  atInput.addEventListener("input", () => reminders.setAllDay(!atInput.value));

  // The kind picker, the interval, the weekday checkboxes, the nth cluster and
  // the anchor all come from repeat-controls.js now -- the event form builds
  // the identical set. showAnchor is true here and false there: "repeat from
  // the completion day" is a task concept, and an event is never completed.
  const repeat = buildRepeatControls({
    initial: initial.repeat,
    showAnchor: true,
    classes: {
      field: "tasks-add-field",
      fieldWide: "tasks-add-field-wide",
      label: "tasks-add-label",
      select: "tasks-add-select",
      input: "tasks-add-input",
      error: "tasks-add-error",
      summary: "tasks-add-summary",
      weekdays: "tasks-add-weekdays",
      weekdayOption: "tasks-add-weekday-option",
      detail: "tasks-add-repeat-detail",
    },
  });
  const repeatField = repeat.kindField;
  const repeatDetail = repeat.detail;

  // Review finding (final whole-branch review, item 4): a repeating task
  // with neither a due nor a scheduled date can never surface a next
  // occurrence -- see assertRepeatHasAnchorDate for the full mechanism. This
  // is the view-side half: caught synchronously in the submit handler below,
  // before any side-effecting work (project creation, the actual save), same
  // discipline the repeat-parsing try/catch already follows for the
  // empty-weekdays shape. Cleared whenever the repeat kind or either date
  // field changes, so a stale error from a since-fixed form never lingers.
  //
  // This one stays HERE rather than moving into repeat-controls.js: it is a
  // rule about a task having a date, not a rule about the repeat rule, and
  // the event form has no equivalent (an event always has a date).
  const repeatDateError = document.createElement("p");
  repeatDateError.className = "tasks-add-error";
  repeatDateError.hidden = true;
  repeatField.append(repeatDateError);
  dueInput.addEventListener("input", () => { repeatDateError.hidden = true; });
  scheduledInput.addEventListener("input", () => { repeatDateError.hidden = true; });
  repeat.onKindChange(() => { repeatDateError.hidden = true; });

  const notesField = fieldWrap("Notes");
  const notesInput = document.createElement("textarea");
  notesInput.className = "tasks-add-textarea";
  notesInput.rows = 2;
  notesInput.maxLength = 2000;
  notesInput.value = initial.notes || "";
  notesField.append(notesInput);

  const actions = document.createElement("div");
  actions.className = "tasks-add-actions";

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "tasks-add-submit";
  submit.textContent = submitLabel;

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "tasks-add-cancel";
  cancel.textContent = "Cancel";
  cancel.addEventListener("click", () => onCancel());

  actions.append(submit, cancel);

  // Due, Scheduled and Repeat sit in ONE row rather than stacked. The form
  // was seven fields tall, which is most of the card on a phone; it is now
  // three rows -- title, that row, notes.
  //
  // repeatDetail (interval, weekdays, nth, anchor) stays BELOW the row
  // rather than inside it: it is conditionally visible, and letting it
  // appear inside a three-column grid made the row jump width whenever the
  // repeat kind changed.
  const dateRow = document.createElement("div");
  dateRow.className = "tasks-add-dates";
  dateRow.append(dueField, scheduledField, atField, repeatField);

  form.append(titleField, dateRow, repeatDetail, reminders.field, notesField, actions);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) return;

    // Validated first, synchronously, before any side-effecting work
    // (project creation, the actual save) -- a blocked repeat rule must
    // not still create a new project or touch anything else the user
    // entered. Nothing in the form is cleared or reset on a block; only
    // the error message next to the weekday checkboxes changes.
    let rule;
    try {
      rule = repeat.read();
    } catch (err) {
      if (!(err instanceof RepeatValidationError)) throw err;
      repeat.showError(err.message);
      return;
    }

    // Same synchronous-before-any-side-effect discipline as the try/catch
    // above: a repeating task with neither date can never surface a next
    // occurrence (assertRepeatHasAnchorDate's comment has the full
    // mechanism), so this is blocked here rather than saved and silently
    // stuck forever.
    if (rule && !dueInput.value && !scheduledInput.value) {
      repeatDateError.textContent = "A repeating task needs a due or scheduled date to repeat from.";
      repeatDateError.hidden = false;
      return;
    }

    submit.disabled = true;
    try {
      // No project field any more: assignment happens by dragging a task
      // onto a project group, and creation by the "+ New project" button at
      // the bottom of the list. `project` is deliberately absent from this
      // payload rather than sent as null -- update() merges over the stored
      // body, so sending null would CLEAR the project of any task edited
      // through this form.
      await onDone({
        title,
        due: dueInput.value || null,
        scheduled: scheduledInput.value || null,
        repeat: rule,
        at: atInput.value || null,
        reminders: reminders.read(),
        notes: notesInput.value.trim(),
      });
    } finally {
      submit.disabled = false;
    }
  });

  return { form, titleInput };
}
