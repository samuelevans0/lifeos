import { progressSharing } from "./life.js";
import { makeSortable } from "./dnd.js";
import { liveCount, partLines, partsEditor, stepInput } from "./habit-parts.js";
import { lineIcon } from "./line-icon.js";
import { progressRing } from "./progress-ring.js";

// ---------------------------------------------------------------------------
// View. No business logic: every decision here reads a field mountHabits was
// handed by the model and turns it into DOM. Styling is entirely via classes
// in public/app.css and individual CSSOM property assignment -- the CSP
// (`style-src 'self'`, no `unsafe-inline`) rules out `style="..."`
// attributes, and every handler is wired with addEventListener, never an
// inline `on*` attribute. Habit names reach the DOM through `textContent`
// only, never `innerHTML`.
// ---------------------------------------------------------------------------

// What a row is built around. Everything else (done, value, streak) is
// repainted in place.
function rowShape({ id, name, kind, target, unit, step, parts }) {
  return JSON.stringify([id, name, kind, target, unit, step, parts?.map((part) => [part.id, part.name, part.target, part.step])]);
}

function buildRow(habit, model, refresh, menus) {
  const row = document.createElement("li");
  row.className = "habit-row";
  row.dataset.id = habit.id;
  let paintControl;
  const showDone = (done) => row.classList.toggle("habit-row-done", done);

  const control = document.createElement("div");
  control.className = "habit-control";

  if (habit.kind === "multi") {
    row.classList.add("habit-row-multi");
    // One grid column like any other tile, and about two parts per grid row,
    // so ordinary tiles stack beside it instead of stretching.
    row.style.gridRow = `span ${Math.ceil((habit.parts.length + 1) / 2)}`;
    const lines = partLines(habit, {
      save: (partId, value) => model.setPart(habit.id, partId, model.today(), value),
      settled: refresh,
      onDone: showDone,
    });
    paintControl = () => lines.paint(habit.parts);
    control.append(lines.el);
  } else if (habit.kind === "quantity") {
    row.classList.add("habit-row-quantity");
    const stepper = document.createElement("div");
    stepper.className = "habit-stepper";

    const minus = document.createElement("button");
    minus.type = "button";
    minus.className = "habit-step";
    minus.textContent = "−";
    minus.setAttribute("aria-label", `Decrease ${habit.name}`);
    minus.addEventListener("click", () => count.set(count.value - habit.step));

    const value = document.createElement("span");
    value.className = "habit-qty";
    const count = liveCount(habit.value, {
      draw(now) {
        value.textContent = `${now}/${habit.target}${habit.unit ? ` ${habit.unit}` : ""}`;
        showDone(now >= habit.target);
      },
      save: (now) => model.setQuantity(habit.id, model.today(), now),
      settled: refresh,
    });
    paintControl = () => {
      count.paint(habit.value);
      // A past goal change can leave today's verdict unlike the plain sum.
      if (!count.saving) showDone(habit.done);
    };

    const plus = document.createElement("button");
    plus.type = "button";
    plus.className = "habit-step";
    plus.textContent = "+";
    plus.setAttribute("aria-label", `Increase ${habit.name}`);
    plus.addEventListener("click", () => count.set(count.value + habit.step));

    stepper.append(minus, value, plus);
    control.append(stepper);
  } else {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "habit-checkbox check";
    checkbox.setAttribute("aria-label", habit.name);
    // Ignored while it saves, so a double tap cannot tick and untick. Not
    // `disabled`: that drops the hover style and fades it back in afterwards.
    let saving = false;
    paintControl = () => {
      if (saving) return;
      checkbox.checked = habit.done;
      showDone(habit.done);
    };
    checkbox.addEventListener("click", (event) => { if (saving) event.preventDefault(); });
    checkbox.addEventListener("change", async () => {
      saving = true;
      showDone(checkbox.checked);
      row.classList.toggle("habit-completed", checkbox.checked);
      try {
        await model.toggle(habit.id, model.today());
      } finally {
        saving = false;
        await refresh();
      }
    });
    // A later press must not replay the completion animation.
    row.addEventListener("pointerdown", () => row.classList.remove("habit-completed"));
    control.append(checkbox);

    // The whole tile is the button. More than 5px of movement was a drag or
    // a scroll, not a tap.
    let downAt = null;
    row.addEventListener("pointerdown", (event) => { downAt = { x: event.clientX, y: event.clientY }; });
    row.addEventListener("click", (event) => {
      if (event.target.closest("button, input, select, form, .row-menu")) return;
      if (row.dataset.dndSuppressClick) return;
      if (downAt && Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 5) return;
      checkbox.click();
    });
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

    const streak = document.createElement("span");
    streak.className = "habit-streak";
    streak.textContent = streakText(habit.streak) || "0 day streak";
    streak.dataset.level = streakLevel(habit.streak);

    info.append(nameRow, streak);
  }

  function paint() {
    paintControl();
    const streak = info.querySelector(".habit-streak"); // absent while editing
    if (!streak) return;
    streak.textContent = streakText(habit.streak) || "0 day streak";
    streak.dataset.level = streakLevel(habit.streak);
  }

  // Edit form. The type is editable as well as the name, goal and unit, so a
  // habit can grow from a simple check into a count (or shrink back) without
  // throwing away its streak history.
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
    form.append(input);

    const kindInput = document.createElement("select");
    kindInput.className = "habits-rename-input";
    kindInput.setAttribute("aria-label", `Type for ${habit.name}`);
    for (const [value, label] of [["check", "Checkbox"], ["quantity", "Count"], ["multi", "Multi-habit"]]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      option.selected = habit.kind === value;
      kindInput.append(option);
    }
    form.append(kindInput);

    const quantityRow = document.createElement("div");
    quantityRow.className = "habits-edit-quantity";
    const targetInput = document.createElement("input");
    targetInput.type = "number";
    targetInput.className = "habits-rename-input";
    targetInput.min = "1";
    targetInput.step = "1";
    targetInput.value = String(habit.target ?? 1);
    targetInput.setAttribute("aria-label", `Daily goal for ${habit.name}`);

    const unitInput = document.createElement("input");
    unitInput.type = "text";
    unitInput.className = "habits-rename-input";
    unitInput.maxLength = 24;
    unitInput.placeholder = "unit";
    unitInput.value = habit.unit || "";
    unitInput.setAttribute("aria-label", `Unit for ${habit.name}`);
    quantityRow.append(targetInput, unitInput);
    form.append(quantityRow);

    const stepRow = document.createElement("label");
    stepRow.className = "habits-step-field";
    const stepEdit = stepInput("habits-rename-input", habit.step);
    stepRow.append("Each + adds", stepEdit);
    form.append(stepRow);

    const parts = partsEditor();
    parts.set(habit.parts || (habit.kind === "quantity" ? [{ name: habit.unit || habit.name, target: habit.target }] : []));
    form.append(parts.el);

    const note = document.createElement("p");
    note.className = "habits-edit-note";
    note.textContent = "Past days keep the result they already earned.";
    form.append(note);

    function syncKindFields() {
      const isQuantity = kindInput.value === "quantity";
      quantityRow.hidden = stepRow.hidden = stepEdit.disabled = !isQuantity;
      targetInput.required = isQuantity;
      parts.el.hidden = parts.el.disabled = kindInput.value !== "multi";
    }
    kindInput.addEventListener("change", syncKindFields);
    syncKindFields();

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
    form.append(actions);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const trimmed = input.value.trim();
      if (!trimmed) return;
      if (kindInput.value === "multi" && !parts.valid()) return;
      save.disabled = true;
      try {
        const fields = { name: trimmed };
        fields.kind = kindInput.value;
        if (kindInput.value === "quantity") {
          fields.target = targetInput.value;
          fields.unit = unitInput.value;
          fields.step = stepEdit.value;
        }
        if (kindInput.value === "multi") fields.parts = parts.read();
        // model.today(), never new Date(): today is re-stamped against the
        // new goal and every other civil date in this card comes from the
        // same one definition.
        await model.editHabit(habit.id, fields, model.today());
        await refresh();
        if (form.isConnected) renderInfo(); // saved with nothing changed
      } finally {
        save.disabled = false;
      }
    });

    info.append(form);
    input.focus();
  }

  renderInfo();
  paint();

  // Archive control: the CRITICAL gap the final whole-branch review closed
  // (item 3 there) -- archive() existed on the model with no call site
  // anywhere, so computeStreaks' every-non-archived-habit rule let a single
  // mistyped or unwanted habit hold the overall streak hostage forever with
  // no in-app remedy.
  //
  // It shipped with no confirmation, defended by analogy to tasks.js's
  // Delete button. That analogy was wrong: Delete removes one scoped row,
  // while Archive changes what the app's headline number MEANS from that day
  // forward. So it is two-step -- the first click arms and relabels, the
  // second commits -- following the codebase's own idiom (backup.js's
  // "Review import" then "Confirm import") without a window.confirm, which
  // nothing in this app uses.
  //
  // Both controls now live in one overflow menu rather than a stacked
  // two-button column. That column was the single biggest contributor to row
  // height, and at 390px it squeezed this row's badge, streak text and 30-day
  // grid into a wrapped mess. The two-step survives the move intact: the
  // Archive item manages its own close, so arming it does NOT dismiss the
  // menu, and closing the menu by any route disarms it -- the same
  // "attention elapsed, not a clock elapsed" rule the old blur handler had.
  const menuWrap = document.createElement("div");
  menuWrap.className = "row-menu";

  const menuButton = document.createElement("button");
  menuButton.type = "button";
  menuButton.className = "row-menu-button";
  menuButton.append(lineIcon("more", 20));
  menuButton.setAttribute("aria-label", `Actions for ${habit.name}`);
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.setAttribute("aria-haspopup", "true");

  const menu = document.createElement("ul");
  menu.className = "row-menu-items";
  menu.hidden = true;

  let armed = false;
  const archiveItem = document.createElement("button");

  function disarmArchive() {
    if (!armed) return;
    armed = false;
    archiveItem.textContent = "Archive";
    archiveItem.classList.remove("habit-action-armed");
    archiveItem.setAttribute("aria-label", `Archive ${habit.name}`);
  }

  let menuEvents;
  function closeMenu() {
    menuEvents?.abort();
    if (menus.close === closeMenu) menus.close = null;
    menu.hidden = true;
    menuButton.setAttribute("aria-expanded", "false");
    disarmArchive();
  }

  const editItem = document.createElement("button");
  editItem.type = "button";
  editItem.className = "row-menu-item";
  editItem.textContent = "Edit";
  editItem.setAttribute("aria-label", `Rename ${habit.name}`);
  editItem.addEventListener("click", (event) => {
    event.stopPropagation();
    // Reaching for the other control is an unambiguous "not that" -- the
    // misclick this two-step exists for is precisely Edit-then-Archive.
    closeMenu();
    renderRenameForm();
  });

  archiveItem.type = "button";
  archiveItem.className = "row-menu-item";
  archiveItem.textContent = "Archive";
  archiveItem.setAttribute("aria-label", `Archive ${habit.name}`);
  archiveItem.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (!armed) {
      armed = true;
      archiveItem.textContent = "Confirm archive";
      archiveItem.classList.add("habit-action-armed");
      archiveItem.setAttribute("aria-label", `Confirm archiving ${habit.name}`);
      return; // deliberately does NOT close -- the second click is the commit
    }
    archiveItem.disabled = true;
    try {
      // model.today(), not new Date(): archivedOn is the date the habit stops
      // being required, and every other civil date in this card comes from the
      // same one definition (client/core/civil.js via model.today).
      await model.archive(habit.id, model.today());
      await refresh();
    } finally {
      archiveItem.disabled = false;
    }
  });

  for (const item of [editItem, archiveItem]) {
    const li = document.createElement("li");
    li.append(item);
    menu.append(li);
  }

  menuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const opening = menu.hidden;
    if (opening) {
      menus.close?.();
      menus.close = closeMenu;
      menuEvents = new AbortController();
      const options = { capture: true, signal: menuEvents.signal };
      document.addEventListener("pointerdown", (event) => {
        if (!menuWrap.contains(event.target)) closeMenu();
      }, options);
      document.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        closeMenu();
        menuButton.focus();
      }, options);
      menu.hidden = false;
      menu.classList.remove("row-menu-items-right");
      const edge = menu.closest(".card")?.getBoundingClientRect().left ?? 0;
      if (menu.getBoundingClientRect().left < edge) menu.classList.add("row-menu-items-right");
      menuButton.setAttribute("aria-expanded", "true");
    } else {
      closeMenu();
    }
  });

  menuWrap.append(menuButton, menu);

  row.append(control, info, menuWrap);

  const shape = rowShape(habit);
  return {
    el: row,
    fits: (next) => rowShape(next) === shape,
    update(next) {
      Object.assign(habit, next);
      paint();
    },
  };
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
  quantityOption.textContent = "Count";
  const multiOption = document.createElement("option");
  multiOption.value = "multi";
  multiOption.textContent = "Multi-habit";
  kindSelect.append(checkOption, quantityOption, multiOption);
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

  const stepField = field("Each + adds");
  const step = stepInput("habits-add-input", 1);
  step.defaultValue = "1"; // what form.reset() goes back to
  step.id = "habits-add-step";
  stepField.firstChild.htmlFor = step.id;
  stepField.append(step);

  const parts = partsEditor();

  function syncKindFields() {
    const isQuantity = kindSelect.value === "quantity";
    targetField.hidden = !isQuantity;
    unitField.hidden = !isQuantity;
    stepField.hidden = step.disabled = !isQuantity;
    parts.el.hidden = parts.el.disabled = kindSelect.value !== "multi";
  }
  kindSelect.addEventListener("change", syncKindFields);
  parts.set();
  syncKindFields();

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "habits-add-submit";
  submit.textContent = "Add";

  form.append(nameField, kindField, targetField, unitField, stepField, parts.el, submit);

  toggleButton.addEventListener("click", () => {
    form.hidden = !form.hidden;
    if (!form.hidden) nameInput.focus();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name) return;
    if (kindSelect.value === "multi" && !parts.valid()) return;
    submit.disabled = true;
    try {
      await model.add(
        {
          name,
          kind: kindSelect.value,
          target: Number(targetInput.value),
          unit: unitInput.value.trim() || null,
          step: step.value,
          parts: parts.read(),
        },
        model.today(),
      );
      form.reset();
      parts.set();
      syncKindFields();
      form.hidden = true;
      await refresh();
    } finally {
      submit.disabled = false;
    }
  });

  wrap.append(toggleButton, form);
  return wrap;
}

// A streak that hasn't started says nothing: "0 day streak" only discourages.
export function streakText(days) {
  return days > 0 ? `${days} day streak` : "";
}

function streakLevel(days) {
  return days >= 30 ? "hot" : days >= 7 ? "warm" : "start";
}

export function dayProgress(habits) {
  const asked = habits.every(h => h.frozen) ? habits : habits.filter(h => h.done || !h.frozen);
  return { done: asked.filter((h) => h.done).length, total: asked.length };
}

export async function mountHabits(el, model) {
  el.textContent = "";

  const wrap = document.createElement("div");
  wrap.className = "habits";

  const head = document.createElement("div");
  head.className = "habits-head";
  const ring = progressRing();
  const words = document.createElement("div");
  const left = document.createElement("p");
  left.className = "habits-left";
  left.setAttribute("aria-live", "polite");
  const caption = document.createElement("p");
  caption.className = "habits-caption";
  words.append(left, caption);
  head.append(ring.el, words);

  const list = document.createElement("ul");
  list.className = "habits-list";

  const empty = document.createElement("p");
  empty.className = "habits-empty";
  empty.textContent = "No habits yet.";

  const peers = document.createElement("div");
  peers.className = "habits-caption";
  peers.hidden = true;
  const share = progressSharing(peers);
  const menus = { close: null };
  let shownDay;
  let rows = [];
  let latest = 0;
  async function refresh() {
    const turn = ++latest;
    await model.readDayStart();
    const today = model.today();
    const state = await model.load(today);
    // A newer refresh has started: this one may predate the last save, and
    // painting it would flash the old number.
    if (turn !== latest) return;
    shownDay = today;
    const day = dayProgress(state.habits);
    share({ day: today, done: day.done, total: day.total, streak: state.overall, habits: state.habits.map(({name,done,streak,frozen}) => ({name,done,streak,frozen})) });
    const frozen = state.habits.length > 0 && state.habits.every(h => h.frozen);
    head.hidden = day.total === 0;
    ring.set(day.done, day.total);
    left.textContent = frozen ? "Habits Frozen Today" : day.done === day.total ? "All done today" : `${day.total - day.done} left today`;
    caption.textContent = frozen ? `${state.overall} Day Streak` : streakText(state.overall) || "0 day streak";
    caption.dataset.level = streakLevel(state.overall);
    menus.close?.();
    // Same habits in the same order: keep the tiles. A replaced tile under a
    // mouse pointer replays its hover animation on every click.
    if (rows.length > 0 && rows.length === state.habits.length && list.children.length === rows.length
      && rows.every((row, i) => list.children[i] === row.el && row.fits(state.habits[i]))) {
      rows.forEach((row, i) => row.update(state.habits[i]));
      return;
    }
    rows = [];
    list.textContent = "";
    if (state.habits.length === 0) {
      list.append(empty);
    } else {
      for (const habit of state.habits) {
        const row = buildRow(habit, model, refresh, menus);
        rows.push(row);
        list.append(row.el);
      }

      // Wired on the CONTAINER, once, rather than on every row -- the same
      // shared module the Tasks card uses (client/ui/dnd.js). Nothing here
      // works on a phone: HTML5 drag has no touch equivalent, and the
      // pointer-events rewrite that fixes it is deferred.
      makeSortable(list, {
        group: "habits",
        onReorder: async (movedId, beforeId, afterId) => {
          await model.reorder(movedId, beforeId, afterId);
          await refresh();
        },
      });
    }
  }

  const addForm = buildAddForm(model, refresh);

  wrap.append(head, list, peers, addForm);
  el.append(wrap);

  await refresh();

  // Handed back so something OUTSIDE this card can ask it to re-read. Every
  // other call to refresh() follows a local mutation made through this card,
  // which is exactly why a sync pull landing rows used to leave the card
  // frozen: nothing here knows the store changed underneath it. client/
  // main.js wires this to createSync's onApplied.
  return { refresh, dayChanged: () => shownDay !== model.today() };
}
