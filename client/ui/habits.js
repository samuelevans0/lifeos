import { currentToday } from "../core/habits-model.js";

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
    checkbox.className = "habit-checkbox check";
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
