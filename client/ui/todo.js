// The To-do card: what he wants done soon, as one list he can drag into any
// order. It took the Calendar card's place on 2026-11-25.
//
// One list, two kinds of record underneath:
//   - to-dos are ordinary task records.
//   - recurring tasks are the reminder records the Calendar used to show, so
//     their alerts and the morning brief keep working. Ticking one rolls it to
//     its next date (reminders-model.js complete). He calls them tasks, so the
//     card never says "reminder". Only due or overdue ones show, mixed in
//     with the to-dos (2026-11-27); all of them are under "Edit recurring
//     tasks" (2026-11-26).
// Both carry `todoOrder`, the position he dragged them to in the one list.
// Recurring ones start on top until dragged (2026-12-29).
//
// Same split as the other cards: ordering lives in core/todo-groups.js, pure
// and tested; this file only turns it into DOM.

import { createRemindersModel } from "../core/reminders-model.js";
import { todoList, recurringList, placeTodo, whenLabel } from "../core/todo-groups.js";
import { applyBadge } from "../core/badge.js";
import { currentToday } from "./task-form.js";
import { openTaskDetail } from "./task-detail.js";
import { buildReminderForm } from "./reminder-form.js";
import { makeSortable } from "./dnd.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function check(label, onChange) {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.className = "todo-check check";
  box.setAttribute("aria-label", label);
  box.addEventListener("change", async () => {
    const original = !box.checked;
    box.disabled = true;
    box.dataset.saving = "true";
    try {
      await onChange();
    } catch {
      box.checked = original;
      box.disabled = false;
      box.setCustomValidity("Couldn’t save. Try again.");
      box.reportValidity();
      box.setCustomValidity("");
    } finally {
      delete box.dataset.saving;
    }
  });
  return box;
}

// Start the write immediately, but let the strike finish before removing the row.
function animateSave(save) {
  return Promise.all([save, new Promise(resolve => setTimeout(resolve, 210))]);
}

export async function mountTodo(root, { store, tasksModel }) {
  const remindersModel = createRemindersModel(store);
  let sheet = null;
  let detail = null;
  let disposed = false;

  function closeSheet() {
    sheet?.remove();
    sheet = null;
  }

  // Add or edit a recurring task, as a sheet over the dashboard. Same form
  // the Calendar used, so repeats and alerts work exactly as before.
  // `fromList` sends Close and save back to the "Edit recurring tasks" list.
  function openSheet(heading) {
    sheet = el("div", "todo-sheet");
    sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });
    const panel = el("div", "todo-sheet-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", heading);
    const head = el("div", "todo-sheet-head");
    head.append(el("h3", "todo-sheet-title", heading));
    const actions = el("div", "todo-sheet-actions");
    head.append(actions);
    const body = el("div", "todo-sheet-body");
    panel.append(head, body);
    sheet.append(panel);
    document.body.append(sheet);
    return { actions, body };
  }

  function openReminderSheet(reminder, fromList = false) {
    if (disposed || sheet) return;
    const today = currentToday();
    const { actions, body } = openSheet(reminder ? "Edit task" : "New recurring task");
    const leave = async () => {
      closeSheet();
      if (fromList) await openRecurringSheet();
    };
    if (reminder) {
      const del = el("button", "todo-small todo-delete", "Delete");
      del.type = "button";
      del.addEventListener("click", async () => {
        del.disabled = true;
        await remindersModel.remove(reminder.id);
        await refresh();
        await leave();
      });
      actions.append(del);
    }
    const close = el("button", "todo-small", fromList ? "Back" : "Close");
    close.type = "button";
    close.addEventListener("click", leave);
    actions.append(close);

    const built = buildReminderForm({
      initial: reminder || { due: today, repeat: { kind: "weeks", n: 1 } },
      submitLabel: reminder ? "Save" : "Add",
      onCancel: leave,
      onDone: async (fields) => {
        if (reminder) await remindersModel.update(reminder.id, fields);
        else await remindersModel.add(fields);
        await refresh();
        await leave();
      },
    });
    body.append(built.form);
    built.titleInput.focus();
  }

  // Every recurring task, due or not, plus the way to add one.
  async function openRecurringSheet() {
    if (disposed || sheet) return;
    const today = currentToday();
    const { actions, body } = openSheet("Recurring tasks");
    const add = el("button", "todo-small todo-new-recurring", "New");
    add.type = "button";
    add.addEventListener("click", () => { closeSheet(); openReminderSheet(null, true); });
    const close = el("button", "todo-small", "Close");
    close.type = "button";
    close.addEventListener("click", closeSheet);
    actions.append(add, close);

    const reminders = recurringList(await remindersModel.list(), today);
    if (!reminders.length) {
      body.append(el("p", "todo-empty", "No recurring tasks yet."));
    } else {
      const list = el("ul", "todo-rows");
      for (const reminder of reminders) {
        const item = el("li", "todo-row");
        item.append(titleOf(reminder.title, `Edit ${reminder.title}`, () => {
          closeSheet();
          openReminderSheet(reminder, true);
        }));
        const when = whenLabel(reminder, today) || (reminder.due < today ? "Due" : "");
        if (when) item.append(el("span", "todo-when", when));
        list.append(item);
      }
      body.append(list);
    }
    add.focus();
  }

  let notesSeq = 0;

  function onKey(event) {
    if (event.key === "Escape" && sheet) closeSheet();
  }

  // The title opens the row. A span, not a button: dnd.js will not start a
  // drag from a button, and the title is the natural place to grab a row.
  // Movement past 5px means the press was a drag, not a tap.
  // Notes show under the title so he can read them without opening the row
  // (2026-11-27); long ones are clamped and the full text is one tap away.
  function titleOf(text, label, onOpen, notes = "") {
    const title = el("span", "todo-title", text);
    if (notes.trim()) {
      const body = el("span", "todo-notes", notes.trim());
      body.id = `todo-notes-${++notesSeq}`;
      title.append(body);
      title.setAttribute("aria-describedby", body.id);
    }
    title.tabIndex = 0;
    title.setAttribute("role", "button");
    title.setAttribute("aria-label", label);
    let downAt = null;
    title.addEventListener("pointerdown", (event) => { downAt = { x: event.clientX, y: event.clientY }; });
    title.addEventListener("click", (event) => {
      if (downAt && Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 5) return;
      onOpen();
    });
    title.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); }
    });
    return title;
  }

  function taskRow(task, subtasks) {
    const item = el("li", "todo-row");
    item.dataset.id = task.id;
    item.append(check(`Done: ${task.title}`, async () => {
      await animateSave(tasksModel.complete(task.id, currentToday()));
      await refresh();
    }));
    item.append(titleOf(task.title, `Open ${task.title}`, () => openTask(task), task.notes || ""));

    if (subtasks.length) {
      const list = el("ul", "todo-children");
      for (const child of subtasks) {
        const row = el("li", "todo-child");
        const box = check(child.title, async () => {
          try {
            if (child.completedAt) await tasksModel.uncomplete(child.id);
            else await tasksModel.complete(child.id, currentToday());
            await refresh();
          } catch {
            box.disabled = false;
            box.checked = Boolean(child.completedAt);
            row.querySelector(".todo-error")?.remove();
            const error = el("span", "todo-error", "Couldn’t save. Try again.");
            error.setAttribute("role", "alert");
            row.append(error);
          }
        });
        box.checked = Boolean(child.completedAt);
        row.append(box, titleOf(child.title, `Open ${child.title}`, () => openTask(child), child.notes || ""));
        list.append(row);
      }
      item.append(list);
    }

    return item;
  }

  function openTask(task) {
    if (document.querySelector(".task-detail-overlay")) return;
    detail = openTaskDetail({
      task,
      projectName: "",
      onToggle: async (t) => {
        if (t.completedAt) await tasksModel.uncomplete(t.id);
        else await tasksModel.complete(t.id, currentToday());
        await refresh();
        const after = (await tasksModel.load()).find((x) => x.id === t.id);
        return after ? after.completedAt ?? null : null;
      },
      onSave: async (fields) => {
        await tasksModel.update(task.id, fields);
        await refresh();
      },
    });
  }

  function recurringRow(reminder, today) {
    const item = el("li", "todo-row");
    item.dataset.id = reminder.id;
    item.append(check(`Done: ${reminder.title}`, async () => {
      await animateSave(remindersModel.complete(reminder.id, today));
      await refresh();
    }));
    item.append(titleOf(reminder.title, `Edit ${reminder.title}`, () => openReminderSheet(reminder), reminder.notes || ""));
    const when = whenLabel(reminder, today);
    if (when) item.append(el("span", "todo-when", when));
    if (reminder.repeat) item.append(el("span", "todo-repeat", "Repeats"));
    return item;
  }

  // Writes the drag's new position(s), each to its own record's model.
  async function place(items, movedId, beforeId, afterId) {
    const kinds = new Map(items.map((item) => [item.id, item.kind]));
    for (const { id, todoOrder } of placeTodo(items, movedId, beforeId, afterId)) {
      if (kinds.get(id) === "task") await tasksModel.update(id, { todoOrder });
      else await remindersModel.update(id, { todoOrder });
    }
  }

  function addForm() {
    const form = el("form", "todo-add");
    const input = el("input", "tasks-add-input");
    input.type = "text";
    input.placeholder = "Add a to-do…";
    input.maxLength = 200;
    input.setAttribute("aria-label", "Add a to-do");
    const save = el("button", "tasks-add-submit", "Add");
    save.type = "submit";
    form.append(input, save);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      save.disabled = true;
      try {
        await tasksModel.add({ title, todo: true });
        input.value = "";
        await refresh();
      } finally {
        save.disabled = false;
        input.focus();
      }
    });
    return form;
  }

  const addTodo = addForm();
  const content = el("div", "todo-content");
  root.textContent = "";
  root.append(addTodo, content);
  // How many are left, beside the card's own title.
  const count = el("span", "todo-count");
  root.closest(".card")?.querySelector("h2")?.append(count);

  let previousIds;
  async function refresh() {
    const today = currentToday();
    const [todos, allTasks, reminders] = await Promise.all([
      tasksModel.todos(),
      tasksModel.load(),
      remindersModel.list(),
    ]);
    const all = todoList(todos, reminders, today);
    count.textContent = all.length ? String(all.length) : "";

    content.textContent = "";
    const rows = el("ul", "todo-rows");
    for (const item of all) {
      const row = item.kind === "task"
        ? taskRow(item.record, allTasks.filter((t) => t.parentId === item.id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)))
        : recurringRow(item.record, today);
      if (previousIds && !previousIds.has(item.id)) row.classList.add("just-added");
      rows.append(row);
    }
    previousIds = new Set(all.map(item => item.id));
    if (!all.length) {
      const empty = el("li", "todo-empty", "Nothing here.");
      empty.dataset.dndPlaceholder = "";
      rows.append(empty);
    }
    makeSortable(rows, {
      group: "tasks",
      onReorder: async (movedId, beforeId, afterId) => {
        await place(all, movedId, beforeId, afterId);
        await refresh();
      },
    });
    content.append(rows);

    const foot = el("div", "todo-foot");
    const edit = el("button", "todo-more todo-edit-recurring", "Edit recurring tasks");
    edit.type = "button";
    edit.addEventListener("click", () => {
      openRecurringSheet().catch((err) => console.error("recurring tasks failed:", err));
    });
    foot.append(edit);
    content.append(foot);
  }

  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKey);
  }

  // He asked for no dot on the app icon (2026-11-25). Clearing on open also
  // removes one left from before.
  applyBadge(0);
  await refresh();

  return {
    refresh,
    destroy() {
      disposed = true;
      closeSheet();
      detail?.close();
      if (typeof window === "undefined") return;
      window.removeEventListener("keydown", onKey);
    },
  };
}
