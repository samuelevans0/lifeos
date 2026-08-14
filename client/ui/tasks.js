// The Tasks card -- the second card on the dashboard, below Habits
// (client/main.js), and the most-looked-at list in the app. Same
// deliberate split as Task 14's habits.js: createTasksModel(store) is
// store-backed but DOM-free, so tests/client/tasks-model.test.js can
// exercise it directly; mountTasks(el, model) is the view and holds no
// business logic of its own.
//
// Sectioning is never re-derived here -- sectionTasks (client/core/
// sort-tasks.js, Task 5) is the one place that decides which of the five
// buckets a task belongs in. This file only composes it, the same
// direct-composition discipline habits.js uses for streak.js.
//
// Two semantics the owner drew a hard line on:
//   - A due date is a hard deadline that can go overdue. A scheduled date
//     never goes overdue -- a past one rolls forward to "scheduled today".
//     (Both live entirely inside sort-tasks.js; nothing here re-checks a
//     date against `today`.)
//   - Repeat anchoring is a genuine fork in complete(), not a detail:
//     `anchor: "date"` reschedules from the task's own due/scheduled date
//     (rent stays on the 1st even if paid late); `anchor: "completion"`
//     reschedules from the moment it was actually done (water the plants
//     three days after you last did). Swapping them produces a task that
//     either drifts forward every late completion, or one that never moves.
import { sectionTasks } from "../core/sort-tasks.js";
import { nextOccurrence } from "../core/repeat.js";
import { todayCivil } from "../core/civil.js";

function toRecord(row) {
  return { id: row.id, ...row.body };
}

// Thrown for repeat input that is well-formed enough to reach validation
// but must never be persisted -- a distinct class from a plain Error so
// callers (the form's submit handler, tests) can tell "this is a
// validation failure to show the user" apart from anything unexpected.
// Defined once, used by both assertValidRepeat (the model's own guard,
// below) and repeatFromFormValues (the view's guard, further down).
export class RepeatValidationError extends Error {}

// Structural backstop, independent of the view's own guard
// (repeatFromFormValues throwing before the form ever calls model.add/
// update): the model itself refuses to persist a "weekdays" rule with no
// days selected, so no caller -- the editor, a direct test, a future
// import/sync path -- can write the one shape that makes a repeating task
// silently stop repeating forever (see repeatFromFormValues's comment on
// the same check for the full mechanism). Scoped to exactly this shape,
// not repeat rules generally: it is the one rule shape that turns into a
// silent, unrecoverable failure via nextOccurrence returning null: every
// other kind is normalized to a safe default at the repeat.js engine
// layer itself (`Number(rule.n) > 0 ? Number(rule.n) : 1`).
function assertValidRepeat(repeat) {
  if (repeat && repeat.kind === "weekdays" && (!Array.isArray(repeat.weekdays) || repeat.weekdays.length === 0)) {
    throw new RepeatValidationError("A weekdays repeat rule needs at least one day selected.");
  }
}

// Review finding (final whole-branch review, item 4 -- IMPORTANT): with
// both due and scheduled null, completeTask's `due: body.due ? next :
// null, scheduled: body.scheduled ? next : null` writes null right back
// out even though nextOccurrence computed a real date -- each ternary only
// ever rolls forward a field that was ALREADY populated. So ticking the
// checkbox on a repeating task with no dates leaves completedAt null and
// both date fields null, forever: the row reappears completely unchanged,
// with no error at any step. Reachable in one step from the add form: pick
// "Every N days," leave both Due and Scheduled blank.
//
// Fix chosen: block the save (this guard), the same way assertValidRepeat
// above blocks the empty-weekdays shape -- not seed a date from `today`.
// Seeding would mean picking FOR the owner which of due/scheduled to
// populate, and the two are not interchangeable (due is a hard deadline
// that can go overdue; scheduled never does) -- a save button silently
// making that call is its own kind of surprise. Structural backstop,
// independent of the view's own guard (buildTaskForm's submit handler
// checks this synchronously before any side-effecting work, same as its
// existing repeatFromFormValues try/catch) -- see that guard's comment for
// the full mechanism.
function assertRepeatHasAnchorDate(repeat, due, scheduled) {
  if (repeat && !due && !scheduled) {
    throw new RepeatValidationError("A repeating task needs a due or scheduled date to repeat from.");
  }
}

// completeTask(store, task, today) -- the one piece of real logic this card
// has. `task` is a store row ({id, body, ...}), the shape store.get(id)
// returns, not a flattened record -- kept as a standalone export (not
// folded into the model closure) so the brief's reference implementation
// and this file's actual implementation are checkable against each other
// line for line.
export async function completeTask(store, task, today) {
  const body = task.body;
  if (!body.repeat) {
    return store.put("task", task.id, { ...body, completedAt: Date.now() });
  }

  const anchorDate = body.repeat.anchor === "completion" ? today : (body.due || body.scheduled || today);
  const next = nextOccurrence(body.repeat, anchorDate);

  // An unrecognised repeat rule must complete the task, not loop or strand
  // it -- nextOccurrence returns null here, never throws.
  if (!next) return store.put("task", task.id, { ...body, completedAt: Date.now() });

  return store.put("task", task.id, {
    ...body,
    completedAt: null,
    due: body.due ? next : null,
    scheduled: body.scheduled ? next : null,
  });
}

export function createTasksModel(store) {
  async function readTasks() {
    const rows = await store.list("task");
    return rows.map(toRecord);
  }

  async function readProjects() {
    const rows = await store.list("project");
    return rows.map(toRecord).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  return {
    // The full raw task list -- not sectioned, not filtered by completion.
    // The view uses this to look up a task's current fields when opening
    // the editor on an existing row (the interface has no separate
    // get(id), and sections()/projects() alone don't cover "give me task X
    // as-is").
    async load() {
      return readTasks();
    },

    async add(fields) {
      assertValidRepeat(fields.repeat);
      assertRepeatHasAnchorDate(fields.repeat, fields.due, fields.scheduled);
      const id = crypto.randomUUID();
      await store.put("task", id, {
        title: String(fields.title || "").trim(),
        notes: fields.notes || "",
        due: fields.due || null,
        scheduled: fields.scheduled || null,
        project: fields.project || null,
        repeat: fields.repeat || null,
        completedAt: null,
        createdAt: Date.now(),
      });
      return id;
    },

    async update(id, fields) {
      if ("repeat" in fields) assertValidRepeat(fields.repeat);
      const row = await store.get(id);
      if (!row) return;
      const merged = { ...row.body, ...fields };
      // Checked against the MERGED result, not just the incoming `fields` --
      // an update that only touches `repeat` (adding one to an already-dated
      // task) or only touches `due`/`scheduled` (clearing the one date a
      // repeating task depended on) must both be caught, and neither is
      // visible from `fields` alone.
      assertRepeatHasAnchorDate(merged.repeat, merged.due, merged.scheduled);
      await store.put("task", id, merged);
    },

    async complete(id, today) {
      const row = await store.get(id);
      if (!row) return;
      return completeTask(store, row, today);
    },

    async remove(id) {
      await store.remove(id);
    },

    async sections(today) {
      const tasks = await readTasks();
      return sectionTasks(tasks, today);
    },

    async projects() {
      return readProjects();
    },

    async addProject(name) {
      const projects = await readProjects();
      const order = projects.reduce((max, p) => Math.max(max, p.order ?? -1), -1) + 1;
      const id = crypto.randomUUID();
      await store.put("project", id, { name: String(name || "").trim(), order });
      return id;
    },

    // Tombstones the project record only. A task's `project` field is
    // never touched, never cleared -- it keeps carrying the (now stale) id.
    // Projects are labels, not containers (spec §2.5): a task's existence
    // never depends on the label existing. The view treats an id that no
    // longer resolves to any project the same as "no project."
    async removeProject(id) {
      await store.remove(id);
    },
  };
}

// ---------------------------------------------------------------------------
// View. No business logic: every decision here reads a field the model
// handed it and turns it into DOM. Styling is entirely via classes in
// public/app.css and individual CSSOM property assignment -- the CSP
// (`style-src 'self'`, no `unsafe-inline`) rules out `style="..."`
// attributes, and every handler is wired with addEventListener, never an
// inline `on*` attribute. Task titles, notes and project names reach the
// DOM through `textContent` only, never `innerHTML`.
// ---------------------------------------------------------------------------

const DAY_BOUNDARY = "00:00";

// The current civil date in the browser's own timezone. Deliberately a
// second copy of habits.js's currentToday() rather than an import from it --
// this file stays self-contained the same way habits.js does not reach into
// this one. A configurable day boundary was considered and removed in the
// final whole-branch review (see habits.js's DAY_BOUNDARY comment and
// client/ui/settings.js's file-level comment) -- deferred to Phase 2, so
// there's still no shared value worth centralizing this around yet.
function currentToday(now = new Date()) {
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
function buildTaskForm({ model, initial, projects, submitLabel, onDone, onCancel }) {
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

function buildAddSection(model, refresh) {
  const wrap = document.createElement("div");
  wrap.className = "tasks-add";

  const toggleButton = document.createElement("button");
  toggleButton.type = "button";
  toggleButton.className = "tasks-add-toggle";
  toggleButton.textContent = "+ Add task";

  let formEl = null;

  toggleButton.addEventListener("click", async () => {
    if (formEl) {
      formEl.remove();
      formEl = null;
      return;
    }
    const projects = await model.projects();
    const { form, titleInput } = buildTaskForm({
      model,
      initial: {},
      projects,
      submitLabel: "Add",
      onCancel: () => {
        formEl?.remove();
        formEl = null;
      },
      onDone: async (fields) => {
        await model.add(fields);
        formEl?.remove();
        formEl = null;
        await refresh();
      },
    });
    formEl = form;
    wrap.append(form);
    titleInput.focus();
  });

  wrap.append(toggleButton);
  return wrap;
}

function buildRow(task, ctx) {
  const { model, today, projectsById, refresh, sectionKey } = ctx;

  const row = document.createElement("li");
  row.className = "task-row";
  row.dataset.id = task.id;

  function renderContent() {
    row.textContent = "";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "task-checkbox";
    checkbox.setAttribute("aria-label", `Complete ${task.title}`);
    checkbox.addEventListener("change", async () => {
      checkbox.disabled = true;
      await model.complete(task.id, today);
      await refresh();
    });

    const info = document.createElement("div");
    info.className = "task-info";

    const title = document.createElement("div");
    title.className = "task-title";
    title.textContent = task.title; // textContent only -- never innerHTML.
    info.append(title);

    const meta = document.createElement("div");
    meta.className = "task-meta";

    if (task.due) {
      const dueSpan = document.createElement("span");
      dueSpan.className = sectionKey === "overdue" ? "task-due task-due-overdue" : "task-due";
      dueSpan.textContent = sectionKey === "overdue" ? `Overdue · ${task.due}` : `Due ${task.due}`;
      meta.append(dueSpan);
    }
    if (task.scheduled) {
      const schedSpan = document.createElement("span");
      schedSpan.textContent = `Scheduled ${task.scheduled}`;
      meta.append(schedSpan);
    }
    if (task.repeat) {
      const repeatSpan = document.createElement("span");
      repeatSpan.className = "task-repeat-badge";
      repeatSpan.textContent = "Repeats";
      meta.append(repeatSpan);
    }
    // Dated tasks show their project as a chip; undated project tasks are
    // already grouped by project name in the Projects section itself, so a
    // chip there would be redundant.
    if (task.project && sectionKey !== "projects") {
      const projectName = projectsById.get(task.project);
      if (projectName) {
        const chip = document.createElement("span");
        chip.className = "task-chip";
        chip.textContent = projectName; // textContent only.
        meta.append(chip);
      }
    }
    if (meta.childNodes.length > 0) info.append(meta);

    const actions = document.createElement("div");
    actions.className = "task-actions";

    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "task-action";
    editButton.textContent = "Edit";
    editButton.addEventListener("click", async () => {
      // Re-read the task's current fields via load() rather than reusing
      // the closed-over `task` from the last refresh() -- the row's own
      // in-memory copy could be one edit stale if another change landed
      // between paints (e.g. a sync pull). This is load()'s one call site;
      // see its comment on the model.
      const [tasks, projects] = await Promise.all([model.load(), model.projects()]);
      const current = tasks.find((t) => t.id === task.id) || task;
      row.textContent = "";
      const { form, titleInput } = buildTaskForm({
        model,
        initial: current,
        projects,
        submitLabel: "Save",
        onCancel: () => renderContent(),
        onDone: async (fields) => {
          await model.update(task.id, fields);
          await refresh();
        },
      });
      row.append(form);
      titleInput.focus();
    });

    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "task-action";
    deleteButton.textContent = "Delete";
    deleteButton.addEventListener("click", async () => {
      await model.remove(task.id);
      await refresh();
    });

    actions.append(editButton, deleteButton);

    row.append(checkbox, info, actions);
  }

  renderContent();
  return row;
}

function buildSection(heading, tasks, ctx) {
  const section = document.createElement("div");
  section.className = "tasks-section";

  const h = document.createElement("h3");
  h.className = "tasks-section-heading";
  h.textContent = tasks.length ? `${heading} (${tasks.length})` : heading;
  section.append(h);

  if (tasks.length === 0) {
    const empty = document.createElement("p");
    empty.className = "tasks-empty";
    empty.textContent = "Nothing here.";
    section.append(empty);
    return section;
  }

  const list = document.createElement("ul");
  list.className = "tasks-list";
  for (const task of tasks) list.append(buildRow(task, ctx));
  section.append(list);
  return section;
}

// Deferred from sort-tasks.js (Task 5): `projects` arrives unsorted -- the
// module's contract is sectioning, not presentation. Grouped here by
// project name (unlabeled tasks first, under "No project"), then title
// within each group, so the block reads as a stable list rather than
// whatever order the store happened to return.
function buildProjectsSection(tasks, projectsById, ctx) {
  const section = document.createElement("div");
  section.className = "tasks-section";

  const h = document.createElement("h3");
  h.className = "tasks-section-heading";
  h.textContent = tasks.length ? `Projects (${tasks.length})` : "Projects";
  section.append(h);

  if (tasks.length === 0) {
    const empty = document.createElement("p");
    empty.className = "tasks-empty";
    empty.textContent = "Nothing here.";
    section.append(empty);
    return section;
  }

  const groupName = (task) => (task.project && projectsById.get(task.project)) || "";
  const sorted = [...tasks].sort((a, b) => {
    const byGroup = groupName(a).localeCompare(groupName(b));
    return byGroup !== 0 ? byGroup : a.title.localeCompare(b.title);
  });

  let currentGroup;
  let list = null;
  for (const task of sorted) {
    const group = groupName(task);
    if (group !== currentGroup) {
      currentGroup = group;
      const groupLabel = document.createElement("div");
      groupLabel.className = "projects-group-name";
      groupLabel.textContent = group || "No project";
      section.append(groupLabel);
      list = document.createElement("ul");
      list.className = "tasks-list";
      section.append(list);
    }
    list.append(buildRow(task, ctx));
  }

  return section;
}

export async function mountTasks(el, model) {
  el.textContent = "";

  const wrap = document.createElement("div");
  wrap.className = "tasks";

  const body = document.createElement("div");
  body.className = "tasks-sections";

  async function refresh() {
    const today = currentToday();
    const [sections, projects] = await Promise.all([model.sections(today), model.projects()]);
    const projectsById = new Map(projects.map((p) => [p.id, p.name]));

    body.textContent = "";

    const baseCtx = { model, today, projectsById, refresh };

    body.append(buildSection("Overdue", sections.overdue, { ...baseCtx, sectionKey: "overdue" }));
    body.append(buildSection("Due today", sections.dueToday, { ...baseCtx, sectionKey: "dueToday" }));

    // scheduledToday: sorted by title in the view (deferred here from
    // Task 5, per the brief -- sectionTasks's contract is sectioning only).
    const scheduledTodaySorted = [...sections.scheduledToday].sort((a, b) => a.title.localeCompare(b.title));
    body.append(buildSection("Scheduled today", scheduledTodaySorted, { ...baseCtx, sectionKey: "scheduledToday" }));

    body.append(buildSection("Scheduled", sections.scheduled, { ...baseCtx, sectionKey: "scheduled" }));

    body.append(buildProjectsSection(sections.projects, projectsById, { ...baseCtx, sectionKey: "projects" }));
  }

  const addSection = buildAddSection(model, refresh);

  wrap.append(addSection, body);
  el.append(wrap);

  await refresh();

  // Same contract as mountHabits: a handle for callers outside this card, so
  // a sync pull that writes rows can re-render it. Nothing in here can tell
  // on its own that the store changed -- every other refresh() call follows
  // a local mutation made through this card. Wired in client/main.js.
  return { refresh };
}
