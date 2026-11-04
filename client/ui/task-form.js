import { todayCivil } from "../core/civil.js";

const DAY_BOUNDARY = "00:00";

// The current civil date in the browser's own timezone. Still exported and
// still used -- calendar.js and calendar-card.js both import it -- even
// though the task form itself no longer has a date to compare against.
export function currentToday(now = new Date()) {
  return todayCivil(now, Intl.DateTimeFormat().resolvedOptions().timeZone, DAY_BOUNDARY);
}

// Phase 5 stripped this form back to a title and notes.
//
// It used to carry Due, Scheduled, At, the whole repeat cluster and an alert
// picker. The owner had 22 open tasks and not one used any of them -- what
// he actually wanted was reminders, which are now their own thing. The
// repeat controls were not deleted, only moved: client/ui/repeat-controls.js
// is built by the event form and the reminder form now, which is exactly
// what Phase 4 extracted it for.
function fieldWrap(labelText) {
  const wrap = document.createElement("div");
  wrap.className = "tasks-add-field";
  const label = document.createElement("label");
  label.className = "tasks-add-label";
  label.textContent = labelText;
  wrap.append(label);
  return wrap;
}

// One form builder shared by "add" and "edit": title and notes, in both
// places rather than two slightly-different forms.
//
// Project is NOT a field here. Assignment is by dragging a task onto a
// project group; creation is the "+ New project" button under the list.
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

  const notesField = fieldWrap("Notes");
  const notesInput = document.createElement("textarea");
  notesInput.className = "tasks-add-textarea";
  // Four, not two. Two rows is a slot, not a notes field -- he pasted a
  // paragraph into it and could see a line and a half of what he had written.
  // The panel gives it more still (see .task-detail-form in app.css); this is
  // the floor for the two places the form is still inline.
  notesInput.rows = 4;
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

  form.append(titleField, notesField, actions);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) return;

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
        notes: notesInput.value.trim(),
      });
    } finally {
      submit.disabled = false;
    }
  });

  return { form, titleInput };
}
