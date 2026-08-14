// The Habits card -- the first thing the owner sees each morning, above
// Tasks (client/main.js). Two exports, kept deliberately separate:
// createHabitsModel(store) is store-backed but DOM-free, so
// tests/client/habits-model.test.js can exercise it directly; mountHabits(el,
// model) is the view and holds no business logic of its own.
//
// All streak math is imported from client/core/streak.js (Task 4) and never
// reimplemented here -- the model only *composes* computeStreaks/isComplete/
// isPaused, the three functions the task brief names as this file's sole
// consumption surface for streak semantics. The one place this file comes
// close to "streak logic" is the 30-day history strip in load(): that calls
// isComplete/isPaused per (habit, day), the same direct-composition pattern
// src/debrief.js already uses for "habits left" (Task 11) -- it never
// touches computeStreaks' walk-back/continuity/createdOn-floor machinery.
// It stays unable to disagree with the trusted streak number for one
// concrete reason, not just by intent: its per-day classification checks
// isComplete BEFORE isPaused, in the same order streak.js's own per-habit
// classify closure does (see computeStreaks' walkBack callback) -- a day
// completed during a pause renders "hit", never "paused". Checking the two
// in the opposite order was a real bug caught in review: it let a habit
// completed during a pause show green everywhere else on the card (the
// streak number, the checkbox) while the grid alone painted that day
// amber, three parts of one card disagreeing about the same day.
import { computeStreaks, isComplete, isPaused } from "../core/streak.js";
import { addDays, compare, todayCivil } from "../core/civil.js";

const GRID_DAYS = 30;
// A configurable day boundary was considered (Settings had a control for
// it briefly) and removed in the final whole-branch review: it saved a
// value nothing read, across this file, tasks.js, and src/debrief.js, with
// no single contained change able to wire all three without rushing it.
// Deferred to Phase 2 (see client/ui/settings.js's file-level comment).
// Every "today" in this card uses civil.js's own default boundary.
const DAY_BOUNDARY = "00:00";

function entryId(habitId, date) {
  return `entry:${habitId}:${date}`;
}

function toRecord(row) {
  return { id: row.id, ...row.body };
}

function findEntry(entries, habitId, date) {
  return entries.find((e) => e.habitId === habitId && e.date === date);
}

// The current civil date in the browser's own timezone. Exported so
// mountHabits and any future caller share one definition rather than each
// re-deriving "today" slightly differently.
export function currentToday(now = new Date()) {
  return todayCivil(now, Intl.DateTimeFormat().resolvedOptions().timeZone, DAY_BOUNDARY);
}

export function createHabitsModel(store) {
  async function readAll() {
    const [habitRows, entryRows, pauseRows] = await Promise.all([
      store.list("habit"),
      store.list("habit_entry"),
      store.list("habit_pause"),
    ]);
    return {
      habits: habitRows.map(toRecord).sort((a, b) => a.order - b.order),
      entries: entryRows.map(toRecord),
      pauses: pauseRows.map(toRecord),
    };
  }

  return {
    // Everything mountHabits needs for one paint: the trusted overall
    // number (from computeStreaks, never recomputed here), each active
    // habit's own streak, its today status, and a 30-day history strip.
    async load(today) {
      const { habits, entries, pauses } = await readAll();
      const { overall, perHabit } = computeStreaks({ habits, entries, pauses, today });
      const active = habits.filter((h) => !h.archived);

      return {
        overall,
        // A separate list, never a flag on `habits`: every existing reader
        // of `habits` (the card's rows, Settings' pause list) means "live
        // right now" and must not start seeing archived ones. This exists
        // so Settings can offer an Unarchive control -- without it, an
        // archived habit is unreachable from anywhere in the app.
        archived: habits
          .filter((h) => h.archived)
          .map((h) => ({ id: h.id, name: h.name, archivedOn: h.archivedOn || null })),
        habits: active.map((habit) => {
          const entry = findEntry(entries, habit.id, today);
          const paused = isPaused(pauses, habit.id, today);
          const openPause = paused
            ? pauses.find((p) => (p.habitId === habit.id || p.habitId === "ALL") && p.to === null)
              ?? pauses.find((p) => (p.habitId === habit.id || p.habitId === "ALL") && isPaused([p], habit.id, today))
            : null;

          const history = [];
          for (let i = GRID_DAYS - 1; i >= 0; i--) {
            const date = addDays(today, -i);
            let status;
            // Order matters: isComplete is checked BEFORE isPaused, matching
            // streak.js's own per-habit classify closure exactly. A habit
            // completed during a pause still counts (the owner's own rule:
            // "if the habit completed during the pause, increase the streak
            // number") and must render "hit", not "paused" -- otherwise the
            // grid would disagree with the streak number and the checkbox
            // for the very same day.
            if (compare(date, habit.createdOn) < 0) status = "before";
            else if (isComplete(habit, findEntry(entries, habit.id, date))) status = "hit";
            else status = isPaused(pauses, habit.id, date) ? "paused" : "miss";
            history.push({ date, status });
          }

          return {
            id: habit.id,
            name: habit.name,
            kind: habit.kind,
            target: habit.target,
            unit: habit.unit || null,
            order: habit.order,
            streak: perHabit[habit.id] || 0,
            done: isComplete(habit, entry),
            value: entry ? Number(entry.value) || 0 : 0,
            paused,
            pauseReason: openPause ? openPause.reason : null,
            history,
          };
        }),
      };
    },

    async isDone(id, today) {
      const { habits, entries } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return false;
      return isComplete(habit, findEntry(entries, id, today));
    },

    async quantity(id, today) {
      const { entries } = await readAll();
      const entry = findEntry(entries, id, today);
      return entry ? Number(entry.value) || 0 : 0;
    },

    // One habit_entry per habit per day: always writes to the deterministic
    // id entry:<habitId>:<date>, so a repeated toggle overwrites the same
    // row (store.put) rather than appending a new one.
    async toggle(id, today) {
      const { habits, entries } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const entry = findEntry(entries, id, today);
      const done = isComplete(habit, entry);
      const value = done ? 0 : habit.kind === "quantity" ? Math.max(1, Math.trunc(Number(habit.target)) || 1) : 1;
      await store.put("habit_entry", entryId(id, today), { habitId: id, date: today, value });
    },

    async setQuantity(id, today, value) {
      const clamped = Math.max(0, Math.trunc(Number(value)) || 0);
      await store.put("habit_entry", entryId(id, today), { habitId: id, date: today, value: clamped });
    },

    // createdOn is stamped from the caller's `today` -- never `new Date()`
    // -- so "a new habit cannot retroactively break an existing streak"
    // (client/core/streak.js's createdOn floor) is testable at all.
    async add({ name, kind, target, unit }, today) {
      const { habits } = await readAll();
      const order = habits.reduce((max, h) => Math.max(max, h.order), -1) + 1;
      const normalizedKind = kind === "quantity" ? "quantity" : "check";
      // streak.js documents target >= 1 as an assumption it relies on for
      // quantity habits and names habit creation as the place that
      // enforces it -- clamp rather than let a target: 0 habit exist.
      const normalizedTarget = normalizedKind === "quantity"
        ? Math.max(1, Math.trunc(Number(target)) || 1)
        : 1;
      const id = crypto.randomUUID();
      await store.put("habit", id, {
        name: String(name || "").trim(),
        kind: normalizedKind,
        target: normalizedTarget,
        unit: unit || null,
        order,
        createdOn: today,
        archived: false,
      });
      return id;
    },

    async reorder(ids) {
      const { habits } = await readAll();
      const byId = new Map(habits.map((h) => [h.id, h]));
      for (let index = 0; index < ids.length; index++) {
        const habit = byId.get(ids[index]);
        if (!habit || habit.order === index) continue;
        const { id, ...body } = habit;
        await store.put("habit", id, { ...body, order: index });
      }
    },

    async pause(id, reason, from, to = null) {
      const pauseRecordId = crypto.randomUUID();
      await store.put("habit_pause", pauseRecordId, { habitId: id, reason, from, to });
      return pauseRecordId;
    },

    // Closes the open pause by setting `to` -- it never removes the
    // record. The history of why a streak survived a gap has to stay
    // auditable, so this is always a store.put on the same pause id, never
    // a store.remove.
    async resume(id, today) {
      const { pauses } = await readAll();
      const open = pauses.find((p) => p.habitId === id && p.to === null);
      if (!open) return;
      const { id: pauseId, ...body } = open;
      await store.put("habit_pause", pauseId, { ...body, to: today });
    },

    // Sets archived: true AND archivedOn: <today> -- never deletes. Both
    // fields matter and they answer different questions: the boolean is
    // "should this habit appear on the card / in the pause list", and the
    // date is "which days did this habit apply to", which is the only thing
    // that lets computeStreaks decide required-or-not PER DAY instead of
    // once for all of history (client/core/streak.js's wasLiveOn). Without
    // the date, archiving a habit you had been failing retroactively
    // completed every past day it was your only miss -- a streak restore
    // through a side door, and the one thing the owner's brief ruled out by
    // name. `today` comes from the caller and is never `new Date()` here,
    // exactly like add()'s createdOn.
    async archive(id, today) {
      const { habits } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const { id: habitId, ...body } = habit;
      await store.put("habit", habitId, { ...body, archived: true, archivedOn: today });
    },

    // The way back. Archive used to be one-way with no in-app remedy at
    // all: load() filters archived habits out, and Settings' habit section
    // is built off that same load(), so an archived habit vanished from
    // every surface the app has and only export -> hand-edit JSON -> import
    // could bring it back. Clears BOTH fields, because a stale archivedOn
    // left behind would be an invisible landmine -- the flag would say
    // "live" while the date still said "stopped applying on the 10th", and
    // computeStreaks only consults the date once the flag is true again.
    // Explicitly null rather than deleted: record bodies are round-tripped
    // through JSON.stringify by sync and backup, which silently drops
    // `undefined` keys, so null is the value that actually survives a trip
    // to the server and back.
    async unarchive(id) {
      const { habits } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const { id: habitId, ...body } = habit;
      await store.put("habit", habitId, { ...body, archived: false, archivedOn: null });
    },

    // Review finding (final whole-branch review, item 3 -- CRITICAL): archive()
    // above had no call site in any view, and there was no rename path
    // either. That interacts badly with computeStreaks' deliberately brittle
    // rule (spec §8.3: the overall streak requires EVERY non-archived
    // habit) -- one mistyped habit name held the headline number hostage
    // forever, with no in-app remedy. rename() is the fix's other half:
    // store.put on the SAME id preserves createdOn (the streak floor) and
    // every habit_entry/habit_pause row untouched, since those key on
    // habitId, never on name. A blank/whitespace-only name is a silent
    // no-op, same defensive shape store.put callers elsewhere in this file
    // already use (e.g. add()'s name trim) rather than persisting an empty
    // habit name.
    async rename(id, name) {
      const trimmed = String(name || "").trim();
      if (!trimmed) return;
      const { habits } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const { id: habitId, ...body } = habit;
      await store.put("habit", habitId, { ...body, name: trimmed });
    },

    async streaks(today) {
      const { habits, entries, pauses } = await readAll();
      return computeStreaks({ habits, entries, pauses, today });
    },
  };
}

// ---------------------------------------------------------------------------
// View. No business logic: every decision here reads a field mountHabits was
// handed by the model and turns it into DOM. Styling is entirely via classes
// in public/app.css and individual CSSOM property assignment -- the CSP
// (`style-src 'self'`, no `unsafe-inline`) rules out `style="..."`
// attributes, and every handler is wired with addEventListener, never an
// inline `on*` attribute. Habit names reach the DOM through `textContent`
// only, never `innerHTML`.
// ---------------------------------------------------------------------------

function buildGrid(history) {
  const grid = document.createElement("div");
  grid.className = "habit-grid";
  for (const day of history) {
    const cell = document.createElement("span");
    cell.className = `habit-cell habit-cell-${day.status}`;
    cell.title = day.date;
    grid.append(cell);
  }
  return grid;
}

function buildRow(habit, model, refresh) {
  const row = document.createElement("li");
  row.className = "habit-row";
  row.draggable = true;
  row.dataset.id = habit.id;

  const control = document.createElement("div");
  control.className = "habit-control";

  if (habit.kind === "quantity") {
    const stepper = document.createElement("div");
    stepper.className = "habit-stepper";

    const minus = document.createElement("button");
    minus.type = "button";
    minus.className = "habit-step";
    minus.textContent = "−";
    minus.setAttribute("aria-label", `Decrease ${habit.name}`);
    minus.addEventListener("click", async () => {
      await model.setQuantity(habit.id, currentToday(), Math.max(0, habit.value - 1));
      await refresh();
    });

    const value = document.createElement("span");
    value.className = "habit-qty";
    value.textContent = habit.unit
      ? `${habit.value}/${habit.target} ${habit.unit}`
      : `${habit.value}/${habit.target}`;

    const plus = document.createElement("button");
    plus.type = "button";
    plus.className = "habit-step";
    plus.textContent = "+";
    plus.setAttribute("aria-label", `Increase ${habit.name}`);
    plus.addEventListener("click", async () => {
      await model.setQuantity(habit.id, currentToday(), habit.value + 1);
      await refresh();
    });

    stepper.append(minus, value, plus);
    control.append(stepper);
  } else {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "habit-checkbox";
    checkbox.checked = habit.done;
    checkbox.setAttribute("aria-label", habit.name);
    checkbox.addEventListener("change", async () => {
      await model.toggle(habit.id, currentToday());
      await refresh();
    });
    control.append(checkbox);
  }

  const info = document.createElement("div");
  info.className = "habit-info";

  // renderInfo()/renderRenameForm() toggle info's content in place -- the
  // same "Edit swaps the row's content for a form, Cancel swaps it back"
  // interaction language the Tasks card uses (client/ui/tasks.js's
  // editButton/renderContent), so the two cards feel like one app. Scoped
  // smaller here because a habit has exactly one editable field (name).
  //
  // What survives the swap is exactly what lives OUTSIDE `info`: the
  // checkbox/stepper (`control`) and the actions column. The streak text and
  // the 30-day grid do NOT -- renderInfo() appends them as children of
  // `info`, and renderRenameForm() opens with `info.textContent = ""`. So the
  // row keeps its control while renaming but loses its streak and grid until
  // Cancel or Save calls renderInfo() again. That is fine (a rename is short
  // and the data is one render away), but it is narrower than "everything
  // else stays put," which is what this comment used to claim.
  function renderInfo() {
    info.textContent = "";

    const nameRow = document.createElement("div");
    nameRow.className = "habit-name-row";

    const name = document.createElement("span");
    name.className = "habit-name";
    name.textContent = habit.name; // textContent only -- never innerHTML.
    nameRow.append(name);

    if (habit.paused) {
      const badge = document.createElement("span");
      badge.className = "habit-badge";
      badge.textContent = habit.pauseReason ? `Paused — ${habit.pauseReason}` : "Paused";
      nameRow.append(badge);
    }

    const streak = document.createElement("span");
    streak.className = "habit-streak";
    streak.textContent = habit.streak === 1 ? "1 day streak" : `${habit.streak} day streak`;

    info.append(nameRow, streak, buildGrid(habit.history));
  }

  function renderRenameForm() {
    info.textContent = "";

    const form = document.createElement("form");
    form.className = "habits-rename-form";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "habits-rename-input";
    input.value = habit.name;
    input.required = true;
    input.maxLength = 80;
    input.setAttribute("aria-label", `Rename ${habit.name}`);

    const actions = document.createElement("div");
    actions.className = "habits-rename-actions";

    const save = document.createElement("button");
    save.type = "submit";
    save.className = "habits-rename-submit";
    save.textContent = "Save";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "habits-rename-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => renderInfo());

    actions.append(save, cancel);
    form.append(input, actions);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const trimmed = input.value.trim();
      if (!trimmed) return;
      save.disabled = true;
      try {
        await model.rename(habit.id, trimmed);
        await refresh();
      } finally {
        save.disabled = false;
      }
    });

    info.append(form);
    input.focus();
  }

  renderInfo();

  // Archive control: the CRITICAL gap the final whole-branch review closed
  // (item 3 there) -- archive() existed on the model with no call site
  // anywhere, so computeStreaks' every-non-archived-habit rule let a single
  // mistyped or unwanted habit hold the overall streak hostage forever with
  // no in-app remedy.
  //
  // It shipped with no confirmation, defended by analogy to tasks.js's
  // Delete button. That analogy was wrong, and this round corrects it:
  // Delete removes one scoped row from one list, while Archive changes what
  // the app's headline number MEANS from that day forward -- and this
  // button sits directly beneath Edit in a two-button column, one row-height
  // away from the control the owner reaches for most. So it is two-step:
  // the first click arms it and relabels it, the second commits. That
  // follows the codebase's own confirmation idiom (backup.js's import is
  // "Review import" then a separate "Confirm import") without a
  // window.confirm, which nothing in this app uses.
  const actions = document.createElement("div");
  actions.className = "habit-actions";

  const archiveButton = document.createElement("button");

  let armed = false;
  function disarmArchive() {
    if (!armed) return;
    armed = false;
    archiveButton.textContent = "Archive";
    archiveButton.classList.remove("habit-action-armed");
    archiveButton.setAttribute("aria-label", `Archive ${habit.name}`);
  }

  const editButton = document.createElement("button");
  editButton.type = "button";
  editButton.className = "habit-action";
  editButton.textContent = "Edit";
  editButton.setAttribute("aria-label", `Rename ${habit.name}`);
  editButton.addEventListener("click", () => {
    // Reaching for the other button is an unambiguous "not that" -- the
    // misclick this two-step exists for is precisely Edit-then-Archive.
    disarmArchive();
    renderRenameForm();
  });

  archiveButton.type = "button";
  archiveButton.className = "habit-action";
  archiveButton.textContent = "Archive";
  archiveButton.setAttribute("aria-label", `Archive ${habit.name}`);
  // Arming times out by attention, not by clock: look away (tab out, click
  // anything else) and it goes back to "Archive". A timer would either be
  // too short to read or long enough to have been forgotten about.
  archiveButton.addEventListener("blur", disarmArchive);
  archiveButton.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      archiveButton.textContent = "Confirm";
      archiveButton.classList.add("habit-action-armed");
      archiveButton.setAttribute("aria-label", `Confirm archiving ${habit.name}`);
      return;
    }
    archiveButton.disabled = true;
    // currentToday(), not new Date(): archivedOn is the date the habit stops
    // being required, and every other civil date in this card comes from the
    // same one definition (client/core/civil.js via currentToday).
    await model.archive(habit.id, currentToday());
    await refresh();
  });

  actions.append(editButton, archiveButton);

  row.append(control, info, actions);

  // Drag to reorder: HTML5 DnD, wired entirely with addEventListener (no
  // inline handler attributes). Dropping computes the full target order
  // from the list's current DOM order and persists it via model.reorder.
  row.addEventListener("dragstart", (event) => {
    event.dataTransfer.setData("text/plain", habit.id);
    event.dataTransfer.effectAllowed = "move";
    row.classList.add("dragging");
  });
  row.addEventListener("dragend", () => row.classList.remove("dragging"));
  row.addEventListener("dragover", (event) => event.preventDefault());
  row.addEventListener("drop", async (event) => {
    event.preventDefault();
    const draggedId = event.dataTransfer.getData("text/plain");
    if (!draggedId || draggedId === habit.id || !row.parentElement) return;
    const ids = Array.from(row.parentElement.children).map((li) => li.dataset.id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(habit.id);
    if (from === -1 || to === -1) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    await model.reorder(ids);
    await refresh();
  });

  return row;
}

function buildAddForm(model, refresh) {
  const wrap = document.createElement("div");
  wrap.className = "habits-add";

  const toggleButton = document.createElement("button");
  toggleButton.type = "button";
  toggleButton.className = "habits-add-toggle";
  toggleButton.textContent = "+ Add habit";

  const form = document.createElement("form");
  form.className = "habits-add-form";
  form.hidden = true;

  function field(labelText) {
    const labelWrap = document.createElement("div");
    labelWrap.className = "habits-add-field";
    const label = document.createElement("label");
    label.className = "habits-add-label";
    label.textContent = labelText;
    labelWrap.append(label);
    return labelWrap;
  }

  const nameField = field("Name");
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "habits-add-input";
  nameInput.required = true;
  nameInput.maxLength = 80;
  const nameLabelId = "habits-add-name";
  nameInput.id = nameLabelId;
  nameField.firstChild.htmlFor = nameLabelId;
  nameField.append(nameInput);

  const kindField = field("Type");
  const kindSelect = document.createElement("select");
  kindSelect.className = "habits-add-select";
  const checkOption = document.createElement("option");
  checkOption.value = "check";
  checkOption.textContent = "Checkbox";
  const quantityOption = document.createElement("option");
  quantityOption.value = "quantity";
  quantityOption.textContent = "Quantity";
  kindSelect.append(checkOption, quantityOption);
  kindField.append(kindSelect);

  const targetField = field("Target");
  const targetInput = document.createElement("input");
  targetInput.type = "number";
  targetInput.className = "habits-add-input";
  targetInput.min = "1";
  targetInput.step = "1";
  targetInput.value = "1";
  targetField.append(targetInput);
  targetField.hidden = true;

  const unitField = field("Unit (optional)");
  const unitInput = document.createElement("input");
  unitInput.type = "text";
  unitInput.className = "habits-add-input";
  unitInput.maxLength = 24;
  unitField.append(unitInput);
  unitField.hidden = true;

  kindSelect.addEventListener("change", () => {
    const isQuantity = kindSelect.value === "quantity";
    targetField.hidden = !isQuantity;
    unitField.hidden = !isQuantity;
  });

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "habits-add-submit";
  submit.textContent = "Add";

  form.append(nameField, kindField, targetField, unitField, submit);

  toggleButton.addEventListener("click", () => {
    form.hidden = !form.hidden;
    if (!form.hidden) nameInput.focus();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name) return;
    submit.disabled = true;
    try {
      await model.add(
        {
          name,
          kind: kindSelect.value,
          target: Number(targetInput.value),
          unit: unitInput.value.trim() || null,
        },
        currentToday(),
      );
      form.reset();
      targetField.hidden = true;
      unitField.hidden = true;
      form.hidden = true;
      await refresh();
    } finally {
      submit.disabled = false;
    }
  });

  wrap.append(toggleButton, form);
  return wrap;
}

export async function mountHabits(el, model) {
  el.textContent = "";

  const wrap = document.createElement("div");
  wrap.className = "habits";

  const head = document.createElement("div");
  head.className = "habits-head";
  const number = document.createElement("div");
  number.className = "habits-number";
  number.textContent = "0";
  const caption = document.createElement("div");
  caption.className = "habits-caption";
  caption.textContent = "day streak · every habit, every day";
  head.append(number, caption);

  const list = document.createElement("ul");
  list.className = "habits-list";

  const empty = document.createElement("p");
  empty.className = "habits-empty";
  empty.textContent = "No habits yet.";

  async function refresh() {
    const state = await model.load(currentToday());
    number.textContent = String(state.overall);
    list.textContent = "";
    if (state.habits.length === 0) {
      list.append(empty);
    } else {
      for (const habit of state.habits) list.append(buildRow(habit, model, refresh));
    }
  }

  const addForm = buildAddForm(model, refresh);

  wrap.append(head, list, addForm);
  el.append(wrap);

  await refresh();

  // Handed back so something OUTSIDE this card can ask it to re-read. Every
  // other call to refresh() follows a local mutation made through this card,
  // which is exactly why a sync pull landing rows used to leave the card
  // frozen: nothing here knows the store changed underneath it. client/
  // main.js wires this to createSync's onApplied.
  return { refresh };
}
