import { todayCivil } from "../core/civil.js";
import { RepeatValidationError } from "../core/tasks-model.js";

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

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const NTH_LABELS = ["1st", "2nd", "3rd", "4th", "5th"];

// Order matches spec §3.3's vocabulary list verbatim: "every N days,
// specific weekdays, every N weeks, monthly on a date, monthly on the nth
// weekday, yearly." All six must be reachable from this picker --
// repeat.js (Task 3) implements all six, including the two-fix-round
// monthlyNth search, and none of that may be silently unreachable from the
// product. (Review finding: this list previously had only four -- weekdays
// and monthlyNth were missing, which also meant editing an existing task
// of either kind silently dropped its repeat rule on save, since the
// picker had no matching <option> to select. See repeatFormValues/
// repeatFromFormValues below.)
export const REPEAT_KINDS = [
  { value: "", label: "Does not repeat" },
  { value: "days", label: "Every N days" },
  { value: "weekdays", label: "Specific weekdays" },
  { value: "weeks", label: "Every N weeks" },
  { value: "monthlyDate", label: "Monthly (same date)" },
  { value: "monthlyNth", label: "Monthly (nth weekday)" },
  { value: "yearly", label: "Yearly" },
];

// Pure, exported so the "populate an existing repeat rule into the editor,
// then submit with no changes, and get the identical rule back" invariant
// is pinned directly by tests/client/tasks-model.test.js without needing a
// live DOM (this codebase deliberately has no jsdom -- Task 13). Both
// buildTaskForm's field initialization and its submit handler call these
// two functions and nothing else, so the DOM code and the tested code can
// never drift apart the way they did before this fix.
export function repeatFormValues(repeat) {
  const weekdays = Array.isArray(repeat?.weekdays) ? repeat.weekdays.map(Number) : [];
  return {
    kind: repeat?.kind || "",
    n: repeat?.n || 1,
    anchor: repeat?.anchor === "completion" ? "completion" : "date",
    weekdays,
    nth: repeat?.nth || 1,
    // repeat.js's monthlyNth only ever reads weekdays[0] (client/core/
    // repeat.js:59) -- the UI expresses "one weekday" with a single
    // select rather than letting a user pick several and have the rest
    // silently ignored.
    weekday: weekdays.length > 0 ? weekdays[0] : 0,
  };
}

export function repeatFromFormValues(values) {
  if (!values.kind) return null;
  const n = Math.max(1, Math.trunc(Number(values.n)) || 1);
  const anchor = values.anchor === "completion" ? "completion" : "date";
  if (values.kind === "weekdays") {
    const weekdays = [...new Set((values.weekdays || []).map(Number))].sort((a, b) => a - b);
    // Review round 2 finding: an empty selection is not "no repeat" (that
    // is kind: "") and must never be silently saved as one either.
    // repeat.js's nextOccurrence returns null for an empty weekdays array
    // (client/core/repeat.js:47), and completeTask treats a null next
    // occurrence as "complete the task, do not reschedule" -- so saving
    // this shape would make the task silently stop repeating forever the
    // very next time it's checked off, with no error at either step. The
    // same failure family as the round-1 fix, one layer deeper. Throwing
    // here -- rather than defaulting to some day, or to kind: "" -- is
    // deliberate: a default would hand the owner a repeat rule he never
    // specified, which is its own kind of surprise.
    if (weekdays.length === 0) {
      throw new RepeatValidationError("Pick at least one day of the week.");
    }
    return { kind: "weekdays", weekdays, anchor };
  }
  if (values.kind === "monthlyNth") {
    const nth = Math.max(1, Math.trunc(Number(values.nth)) || 1);
    return { kind: "monthlyNth", n, nth, weekdays: [Number(values.weekday) || 0], anchor };
  }
  return { kind: values.kind, n, anchor };
}

function fieldWrap(labelText) {
  const wrap = document.createElement("div");
  wrap.className = "tasks-add-field";
  const label = document.createElement("label");
  label.className = "tasks-add-label";
  label.textContent = labelText;
  wrap.append(label);
  return wrap;
}

// One form builder shared by "add" and "edit" -- the editor takes title,
// due, scheduled, repeat kind + interval + anchor, project and notes, per
// the brief, in both places rather than two slightly-different forms.
export function buildTaskForm({ model, initial, projects, submitLabel, onDone, onCancel }) {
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

  const repeatField = fieldWrap("Repeat");
  const repeatSelect = document.createElement("select");
  repeatSelect.className = "tasks-add-select";
  for (const opt of REPEAT_KINDS) {
    const option = document.createElement("option");
    option.value = opt.value;
    option.textContent = opt.label;
    repeatSelect.append(option);
  }
  repeatField.append(repeatSelect);

  // Review finding (final whole-branch review, item 4): a repeating task
  // with neither a due nor a scheduled date can never surface a next
  // occurrence -- see assertRepeatHasAnchorDate's comment above for the
  // full mechanism. This is the view-side half: caught synchronously in
  // the submit handler below, before any side-effecting work (project
  // creation, the actual save), same discipline the repeat-parsing
  // try/catch already follows for the empty-weekdays shape. Cleared
  // whenever the repeat kind or either date field changes, so a stale
  // error from a since-fixed form never lingers.
  const repeatDateError = document.createElement("p");
  repeatDateError.className = "tasks-add-error";
  repeatDateError.hidden = true;
  repeatField.append(repeatDateError);
  dueInput.addEventListener("input", () => {
    repeatDateError.hidden = true;
  });
  scheduledInput.addEventListener("input", () => {
    repeatDateError.hidden = true;
  });

  const repeatDetail = document.createElement("div");
  repeatDetail.className = "tasks-add-repeat-detail";

  const nField = fieldWrap("Every");
  const nInput = document.createElement("input");
  nInput.type = "number";
  nInput.className = "tasks-add-input";
  nInput.min = "1";
  nInput.step = "1";
  nField.append(nInput);

  const weekdaysField = fieldWrap("Days of week");
  weekdaysField.classList.add("tasks-add-field-wide");
  const weekdaysWrap = document.createElement("div");
  weekdaysWrap.className = "tasks-add-weekdays";
  const weekdayCheckboxes = WEEKDAY_LABELS.map((label, index) => {
    const option = document.createElement("label");
    option.className = "tasks-add-weekday-option";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = String(index);
    const text = document.createElement("span");
    text.textContent = label;
    option.append(checkbox, text);
    weekdaysWrap.append(option);
    return checkbox;
  });
  // Visible next to the checkbox group, not a native `required` on any one
  // box -- a checkbox group's `required` only demands that *that specific*
  // box be checked, which isn't the constraint here (any one of the seven
  // satisfies it). Hidden by default; shown only when a blocked submit
  // needs to explain why nothing happened.
  const weekdaysError = document.createElement("p");
  weekdaysError.className = "tasks-add-error";
  weekdaysError.hidden = true;
  weekdaysWrap.addEventListener("change", () => {
    weekdaysError.hidden = true;
  });
  weekdaysField.append(weekdaysWrap, weekdaysError);

  const nthField = fieldWrap("Occurrence");
  const nthSelect = document.createElement("select");
  nthSelect.className = "tasks-add-select";
  NTH_LABELS.forEach((label, index) => {
    const option = document.createElement("option");
    option.value = String(index + 1);
    option.textContent = label;
    nthSelect.append(option);
  });
  nthField.append(nthSelect);

  const weekdayField = fieldWrap("Weekday");
  const weekdaySelect = document.createElement("select");
  weekdaySelect.className = "tasks-add-select";
  WEEKDAY_LABELS.forEach((label, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = label;
    weekdaySelect.append(option);
  });
  weekdayField.append(weekdaySelect);

  const anchorField = fieldWrap("Anchor");
  const anchorSelect = document.createElement("select");
  anchorSelect.className = "tasks-add-select";
  const dateOpt = document.createElement("option");
  dateOpt.value = "date";
  dateOpt.textContent = "From due/scheduled date";
  const completionOpt = document.createElement("option");
  completionOpt.value = "completion";
  completionOpt.textContent = "From completion day";
  anchorSelect.append(dateOpt, completionOpt);
  anchorField.append(anchorSelect);

  repeatDetail.append(nField, weekdaysField, nthField, weekdayField, anchorField);

  // Both initialization (here) and serialization (the submit handler
  // below) go through repeatFormValues()/repeatFromFormValues() -- the
  // same pure functions the round-trip regression test calls directly.
  function applyRepeatValues(values) {
    repeatSelect.value = values.kind;
    nInput.value = String(values.n);
    anchorSelect.value = values.anchor;
    nthSelect.value = String(values.nth);
    weekdaySelect.value = String(values.weekday);
    for (const checkbox of weekdayCheckboxes) {
      checkbox.checked = values.weekdays.includes(Number(checkbox.value));
    }
  }
  applyRepeatValues(repeatFormValues(initial.repeat));

  function updateRepeatVisibility() {
    const kind = repeatSelect.value;
    repeatDetail.hidden = !kind;
    nField.hidden = !kind || kind === "weekdays";
    weekdaysField.hidden = kind !== "weekdays";
    nthField.hidden = kind !== "monthlyNth";
    weekdayField.hidden = kind !== "monthlyNth";
    weekdaysError.hidden = true; // a stale error from a different kind is never relevant
    repeatDateError.hidden = true; // same -- switching kind (or off) invalidates any prior date error
  }
  updateRepeatVisibility();
  repeatSelect.addEventListener("change", updateRepeatVisibility);

  const projectField = fieldWrap("Project");
  const projectSelect = document.createElement("select");
  projectSelect.className = "tasks-add-select";
  const noneOption = document.createElement("option");
  noneOption.value = "";
  noneOption.textContent = "No project";
  projectSelect.append(noneOption);
  for (const project of projects) {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.name;
    projectSelect.append(option);
  }
  // Editing a task whose project was since deleted (orphaned): keep the
  // stale id selectable so saving without touching this field doesn't
  // silently clear it.
  if (initial.project && !projects.some((p) => p.id === initial.project)) {
    const orphanOption = document.createElement("option");
    orphanOption.value = initial.project;
    orphanOption.textContent = "Unknown project";
    projectSelect.append(orphanOption);
  }
  projectSelect.value = initial.project || "";
  projectField.append(projectSelect);

  const newProjectField = fieldWrap("New project (optional)");
  const newProjectInput = document.createElement("input");
  newProjectInput.type = "text";
  newProjectInput.className = "tasks-add-input";
  newProjectInput.maxLength = 60;
  newProjectField.append(newProjectInput);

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

  form.append(
    titleField, dueField, scheduledField, repeatField, repeatDetail,
    projectField, newProjectField, notesField, actions,
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) return;

    // Validated first, synchronously, before any side-effecting work
    // (project creation, the actual save) -- a blocked repeat rule must
    // not still create a new project or touch anything else the user
    // entered. Nothing in the form is cleared or reset on a block; only
    // the error message next to the weekday checkboxes changes.
    let repeat;
    try {
      repeat = repeatFromFormValues({
        kind: repeatSelect.value,
        n: nInput.value,
        anchor: anchorSelect.value,
        weekdays: weekdayCheckboxes.filter((cb) => cb.checked).map((cb) => cb.value),
        nth: nthSelect.value,
        weekday: weekdaySelect.value,
      });
    } catch (err) {
      if (!(err instanceof RepeatValidationError)) throw err;
      weekdaysError.textContent = err.message;
      weekdaysError.hidden = false;
      return;
    }

    // Same synchronous-before-any-side-effect discipline as the try/catch
    // above: a repeating task with neither date can never surface a next
    // occurrence (assertRepeatHasAnchorDate's comment has the full
    // mechanism), so this is blocked here rather than saved and silently
    // stuck forever.
    if (repeat && !dueInput.value && !scheduledInput.value) {
      repeatDateError.textContent = "A repeating task needs a due or scheduled date to repeat from.";
      repeatDateError.hidden = false;
      return;
    }

    submit.disabled = true;
    try {
      let projectId = projectSelect.value || null;
      const newProjectName = newProjectInput.value.trim();
      if (newProjectName) projectId = await model.addProject(newProjectName);

      await onDone({
        title,
        due: dueInput.value || null,
        scheduled: scheduledInput.value || null,
        project: projectId,
        repeat,
        notes: notesInput.value.trim(),
      });
    } finally {
      submit.disabled = false;
    }
  });

  return { form, titleInput };
}
