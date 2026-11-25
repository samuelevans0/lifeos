// The To-do card: what he wants done soon, plus his reminders. It took the
// Calendar card's place on 2026-11-25.
//
// Two kinds of row, kept apart:
//   - to-do items are ordinary task records with `todo: true`. They leave the
//     Tasks list while flagged and go back to it, project and all, when sent
//     back (tasks-model.js setTodo).
//   - reminders are the reminder records the Calendar used to show. Ticking
//     one is still the only thing that clears it, and a repeating one rolls to
//     its next date (reminders-model.js complete).
//
// Same split as the other cards: the grouping lives in core/todo-groups.js,
// pure and tested; this file only turns it into DOM.

import { createRemindersModel, badgeCount } from "../core/reminders-model.js";
import { reminderGroups, whenLabel } from "../core/todo-groups.js";
import { applyBadge, combinedBadgeCount } from "../core/badge.js";
import { currentToday } from "./task-form.js";
import { openTaskDetail } from "./task-detail.js";
import { buildReminderForm } from "./reminder-form.js";
import { TASKS_CHANGE, announceTasksChange } from "./tasks.js";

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

  // Mail is server-backed while reminders are local-first; the icon badge
  // adds the two. A failed mail request keeps the last known count.
  let unreadMailCount = 0;
  async function readUnreadMailCount() {
    try {
      const res = await fetch("/api/mail/folders");
      if (!res.ok) return unreadMailCount;
      const { folders } = await res.json();
      const inbox = Array.isArray(folders) && folders.find((folder) => folder.id === "inbox");
      unreadMailCount = Number.isFinite(inbox?.unreadCount) ? Math.max(0, inbox.unreadCount) : 0;
    } catch {
      // Offline keeps the last badge rather than erasing unread mail.
    }
    return unreadMailCount;
  }

  function closeSheet() {
    sheet?.remove();
    sheet = null;
  }

  // Add or edit a reminder, as a sheet over the dashboard. Same form the
  // Calendar used, so repeats and alerts work exactly as before.
  function openReminderSheet(reminder) {
    if (sheet) return;
    const today = currentToday();
    sheet = el("div", "todo-sheet");
    sheet.addEventListener("click", (e) => { if (e.target === sheet) closeSheet(); });

    const panel = el("div", "todo-sheet-panel");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", reminder ? "Edit reminder" : "New reminder");

    const head = el("div", "todo-sheet-head");
    head.append(el("h3", "todo-sheet-title", reminder ? "Edit reminder" : "New reminder"));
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
      initial: reminder || { due: today },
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

  function taskRow(task, subtasks) {
    const item = el("li", "todo-row");
    item.dataset.id = task.id;
    item.append(check(`Done: ${task.title}`, async () => {
      await tasksModel.complete(task.id, currentToday());
      await refresh();
    }));

    const title = el("button", "todo-title", task.title);
    title.type = "button";
    title.addEventListener("click", () => openTask(task));
    item.append(title);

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

  function reminderRow(reminder, today) {
    const item = el("li", "todo-row todo-row-reminder");
    if (reminder.due < today) item.classList.add("todo-row-overdue");
    item.append(check(`Done: ${reminder.title}`, async () => {
      await remindersModel.complete(reminder.id, today);
      await refresh();
    }));
    const when = whenLabel(reminder, today);
    if (when) item.append(el("span", "todo-when", when));
    const title = el("button", "todo-title", reminder.title);
    title.type = "button";
    title.setAttribute("aria-label", `Edit reminder: ${reminder.title}`);
    title.addEventListener("click", () => openReminderSheet(reminder));
    item.append(title);
    if (reminder.repeat) item.append(el("span", "todo-repeat", "Repeats"));
    return item;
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

    applyBadge(combinedBadgeCount(
      badgeCount(reminders, today, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone),
      unreadMailCount,
    ));

    content.textContent = "";

    if (todos.length) {
      const list = el("ul", "todo-rows");
      for (const task of todos) {
        const subtasks = allTasks.filter((t) => t.parentId === task.id);
        list.append(taskRow(task, subtasks));
      }
      content.append(list);
    } else {
      content.append(el("p", "todo-empty", "Nothing here. Move a task over from Tasks, or add one above."));
    }

    const groups = reminderGroups(reminders, today);
    const head = el("div", "todo-heading");
    head.append(el("h3", "todo-heading-text", "Reminders"));
    const add = el("button", "todo-small", "New");
    add.type = "button";
    add.setAttribute("aria-label", "New reminder");
    add.addEventListener("click", () => openReminderSheet(null));
    head.append(add);
    content.append(head);

    const sections = [
      [null, groups.now],
      ["Next 7 days", groups.week],
    ];
    if (showAll) sections.push(["Later", groups.later]);

    let drew = false;
    for (const [label, rows] of sections) {
      if (!rows.length) continue;
      if (label) content.append(el("p", "todo-subheading", label));
      const list = el("ul", "todo-rows");
      for (const reminder of rows) list.append(reminderRow(reminder, today));
      content.append(list);
      drew = true;
    }
    if (!drew) {
      content.append(el("p", "todo-empty", groups.later.length ? "Nothing due this week." : "No reminders."));
    }

    if (groups.later.length) {
      const more = el("button", "todo-more", showAll ? "Show less" : `Show all (${groups.later.length} more)`);
      more.type = "button";
      more.setAttribute("aria-expanded", String(showAll));
      more.addEventListener("click", () => {
        showAll = !showAll;
        refresh().catch((err) => console.error("to-do card failed:", err));
      });
      content.append(more);
    }
  }

  // Mail changes only move the badge; the card itself does not show mail.
  const onMailChange = async () => {
    await readUnreadMailCount();
    refresh().catch((err) => console.error("to-do card mail refresh failed:", err));
  };
  const onTasksChange = () => {
    refresh().catch((err) => console.error("to-do card refresh failed:", err));
  };
  if (typeof window !== "undefined") {
    window.addEventListener("samuelos:mail-change", onMailChange);
    window.addEventListener(TASKS_CHANGE, onTasksChange);
    window.addEventListener("keydown", onKey);
  }

  await refresh();
  readUnreadMailCount().then(() => refresh()).catch(() => {});

  return {
    refresh,
    destroy() {
      if (typeof window === "undefined") return;
      window.removeEventListener("samuelos:mail-change", onMailChange);
      window.removeEventListener(TASKS_CHANGE, onTasksChange);
      window.removeEventListener("keydown", onKey);
    },
  };
}
