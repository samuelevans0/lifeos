// The To-do card: what he wants done soon, as one list he can drag into any
// order. It took the Calendar card's place on 2026-11-25.
//
// One list, two kinds of record underneath:
//   - to-dos are ordinary task records with `todo: true`. They leave the Tasks
//     list while flagged and go back to it, project and all, when sent back
//     (tasks-model.js setTodo).
//   - recurring tasks are the reminder records the Calendar used to show, so
//     their alerts and the morning brief keep working. Ticking one rolls it to
//     its next date (reminders-model.js complete). He calls them tasks, so the
//     card never says "reminder".
// Both carry `todoOrder`, the position he dragged them to.
//
// Same split as the other cards: ordering lives in core/todo-groups.js, pure
// and tested; this file only turns it into DOM.

import { createRemindersModel } from "../core/reminders-model.js";
import { todoList, placeTodo, whenLabel } from "../core/todo-groups.js";
import { applyBadge } from "../core/badge.js";
import { currentToday } from "./task-form.js";
import { openTaskDetail } from "./task-detail.js";
import { buildReminderForm } from "./reminder-form.js";
import { TASKS_CHANGE, announceTasksChange } from "./tasks.js";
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
  box.addEventListener("change", () => {
    box.disabled = true;
    onChange();
  });
  return box;
}

export async function mountTodo(root, { store, tasksModel }) {
  const remindersModel = createRemindersModel(store);
  let showAll = false;
  let sheet = null;

  function closeSheet() {
    sheet?.remove();
    sheet = null;
  }

  // Add or edit a recurring task, as a sheet over the dashboard. Same form
  // the Calendar used, so repeats and alerts work exactly as before.
  function openReminderSheet(reminder) {
    if (sheet) return;
    const today = currentToday();
    sheet = el("div", "todo-sheet");
    sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });

    const panel = el("div", "todo-sheet-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    const heading = reminder ? "Edit task" : "New recurring task";
    panel.setAttribute("aria-label", heading);

    const head = el("div", "todo-sheet-head");
    head.append(el("h3", "todo-sheet-title", heading));
    const actions = el("div", "todo-sheet-actions");
    if (reminder) {
      const del = el("button", "todo-small todo-delete", "Delete");
      del.type = "button";
      del.addEventListener("click", async () => {
        del.disabled = true;
        await remindersModel.remove(reminder.id);
        closeSheet();
        await refresh();
      });
      actions.append(del);
    }
    const close = el("button", "todo-small", "Close");
    close.type = "button";
    close.addEventListener("click", closeSheet);
    actions.append(close);
    head.append(actions);

    const built = buildReminderForm({
      initial: reminder || { due: today, repeat: { kind: "weeks", n: 1 } },
      submitLabel: reminder ? "Save" : "Add",
      onCancel: closeSheet,
      onDone: async (body) => {
        if (reminder) await remindersModel.update(reminder.id, body);
        else await remindersModel.add(body);
        closeSheet();
        await refresh();
      },
    });

    const body = el("div", "todo-sheet-body");
    body.append(built.form);
    panel.append(head, body);
    sheet.append(panel);
    document.body.append(sheet);
    built.titleInput.focus();
  }

  function onKey(event) {
    if (event.key === "Escape" && sheet) closeSheet();
  }

  // The title opens the row. A span, not a button: dnd.js will not start a
  // drag from a button, and the title is the natural place to grab a row.
  // Movement past 5px means the press was a drag, not a tap.
  function titleOf(text, label, onOpen) {
    const title = el("span", "todo-title", text);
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
      await tasksModel.complete(task.id, currentToday());
      await refresh();
    }));
    item.append(titleOf(task.title, `Open ${task.title}`, () => openTask(task)));

    if (subtasks.length) {
      const done = subtasks.filter((c) => c.completedAt).length;
      item.append(el("span", "todo-when", `${done}/${subtasks.length}`));
    }

    const back = el("button", "todo-small todo-back", "Back");
    back.type = "button";
    back.title = "Send back to Tasks";
    back.setAttribute("aria-label", `Send ${task.title} back to Tasks`);
    back.addEventListener("click", async () => {
      back.disabled = true;
      await tasksModel.setTodo(task.id, false);
      await refresh();
      announceTasksChange();
    });
    item.append(back);
    return item;
  }

  function openTask(task) {
    if (document.querySelector(".task-detail-overlay")) return;
    openTaskDetail({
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
      await remindersModel.complete(reminder.id, today);
      await refresh();
    }));
    item.append(titleOf(reminder.title, `Edit ${reminder.title}`, () => openReminderSheet(reminder)));
    const when = whenLabel(reminder, today);
    if (when) item.append(el("span", "todo-when", when));
    if (reminder.repeat) item.append(el("span", "todo-repeat", "Repeats"));
    return item;
  }

  // Writes the drag's new position(s). The ids are rows in `items`, so each
  // write knows which model owns the record.
  async function place(items, movedId, beforeId, afterId) {
    const kindOf = new Map(items.map((item) => [item.id, item.kind]));
    for (const { id, todoOrder } of placeTodo(items, movedId, beforeId, afterId)) {
      if (kindOf.get(id) === "task") await tasksModel.update(id, { todoOrder });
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

  async function refresh() {
    const today = currentToday();
    const [todos, allTasks, reminders] = await Promise.all([
      tasksModel.todos(),
      tasksModel.load(),
      remindersModel.list(),
    ]);
    const all = todoList(todos, reminders, today);
    const laterCount = all.filter((item) => item.later).length;
    const shown = showAll ? all : all.filter((item) => !item.later);

    content.textContent = "";
    if (shown.length) {
      const list = el("ul", "todo-rows");
      for (const item of shown) {
        if (item.kind === "task") {
          list.append(taskRow(item.record, allTasks.filter((t) => t.parentId === item.id)));
        } else {
          list.append(recurringRow(item.record, today));
        }
      }
      // Neighbours are rows in the full list, hidden "later" ones included,
      // so a drop between two shown rows lands between them in his order.
      makeSortable(list, {
        group: "todo",
        onReorder: async (movedId, beforeId, afterId) => {
          await place(all, movedId, beforeId, afterId);
          await refresh();
        },
      });
      content.append(list);
    } else {
      content.append(el("p", "todo-empty", "Nothing here. Move a task over from Tasks, or add one above."));
    }

    const foot = el("div", "todo-foot");
    if (laterCount) {
      const more = el("button", "todo-more", showAll ? "Show less" : `Show all (${laterCount} more)`);
      more.type = "button";
      more.setAttribute("aria-expanded", String(showAll));
      more.addEventListener("click", () => {
        showAll = !showAll;
        refresh().catch((err) => console.error("to-do card failed:", err));
      });
      foot.append(more);
    }
    const add = el("button", "todo-more todo-new-recurring", "New recurring task");
    add.type = "button";
    add.addEventListener("click", () => openReminderSheet(null));
    foot.append(add);
    content.append(foot);
  }

  const onTasksChange = () => {
    refresh().catch((err) => console.error("to-do card refresh failed:", err));
  };
  if (typeof window !== "undefined") {
    window.addEventListener(TASKS_CHANGE, onTasksChange);
    window.addEventListener("keydown", onKey);
  }

  // He asked for no dot on the app icon (2026-11-25). Clearing on open also
  // removes one left from before.
  applyBadge(0);
  await refresh();

  return {
    refresh,
    destroy() {
      if (typeof window === "undefined") return;
      window.removeEventListener(TASKS_CHANGE, onTasksChange);
      window.removeEventListener("keydown", onKey);
    },
  };
}
