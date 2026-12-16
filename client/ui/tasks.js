import { buildTaskForm, currentToday } from "./task-form.js";
import { openTaskDetail } from "./task-detail.js";
import { makeSortable } from "./dnd.js";
import { lineIcon } from "./line-icon.js";

// ---------------------------------------------------------------------------
// View. No business logic: every decision here reads a field the model
// handed it and turns it into DOM. Styling is entirely via classes in
// public/app.css and individual CSSOM property assignment -- the CSP
// (`style-src 'self'`, no `unsafe-inline`) rules out `style="..."`
// attributes, and every handler is wired with addEventListener, never an
// inline `on*` attribute. Task titles, notes and project names reach the
// DOM through `textContent` only, never `innerHTML`.
// ---------------------------------------------------------------------------

function buildAddSection(model, refresh) {
  const wrap = document.createElement("div");
  wrap.className = "tasks-add";

  // Collapsed, this is a text box rather than a button -- clicking where you
  // would type is the gesture people actually reach for on a task list.
  //
  // readOnly, not disabled: a disabled input cannot be focused, so the
  // control would be unreachable by keyboard. readOnly keeps it in the tab
  // order and focusable while preventing typing into a field whose value is
  // never read.
  const stub = document.createElement("input");
  stub.type = "text";
  stub.className = "tasks-add-stub";
  stub.placeholder = "Add a task\u2026";
  stub.readOnly = true;
  stub.setAttribute("aria-label", "Add a task");

  let formEl = null;

  function closeForm() {
    formEl?.remove();
    formEl = null;
    stub.hidden = false;
  }

  function openForm() {
    if (formEl) return;
    const { form, titleInput } = buildTaskForm({
      initial: {},
      submitLabel: "Add",
      onCancel: closeForm,
      onDone: async (fields) => {
        await model.add(fields);
        closeForm();
        await refresh();
      },
    });
    formEl = form;
    stub.hidden = true;
    wrap.append(form);
    titleInput.focus();
  }

  // Both, because focus alone misses a click on an already-focused stub and
  // click alone misses arriving by keyboard.
  stub.addEventListener("focus", openForm);
  stub.addEventListener("click", openForm);

  wrap.append(stub);
  return wrap;
}
// Opening one task. Shared by tapping the row and by the menu's Edit item, so
// there is one place a task is read and edited rather than two that drift.
//
// Re-reads through load() rather than trusting the closed-over `task`: the
// row's copy can be one edit stale if a sync pull landed between paints. This
// is the same reasoning the old inline Edit handler carried, kept with it.
async function openDetail(task, ctx, { edit = false } = {}) {
  // One at a time. There is an await before the panel is mounted, so a
  // double-tap -- or a tap on one row while another row's panel is still
  // loading -- would otherwise stack two overlays, and closing the top one
  // would reveal the second rather than the list.
  if (document.querySelector(".task-detail-overlay")) return;

  const { model, today, projectsById, refresh } = ctx;
  const tasks = await model.load();
  const current = tasks.find((t) => t.id === task.id) || task;

  const handle = openTaskDetail({
    task: current,
    projectName: current.project ? projectsById.get(current.project) || "" : "",
    onToggle: async (t) => {
      if (t.completedAt) await model.uncomplete(t.id);
      else await model.complete(t.id, today);
      await refresh();
      // Read the result back instead of assuming it. complete() on a task
      // with a repeat rule RESCHEDULES rather than completing, so "I ticked
      // it, therefore it is done" is not a safe inference -- and the box in
      // the panel has to show what actually happened.
      const after = (await model.load()).find((x) => x.id === t.id);
      return after ? after.completedAt ?? null : null;
    },
    onSave: async (fields) => {
      await model.update(current.id, fields);
      await refresh();
    },
  });

  if (edit) handle.edit();
}

// The Tasks card and the To-do card (todo.js) list the same records. Each
// tells the other when it moves one across, through this window event.
export const TASKS_CHANGE = "samuelos:tasks-change";
export function announceTasksChange() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(TASKS_CHANGE));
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
    checkbox.className = "task-checkbox check";
    // Subtasks stay on screen after completing, so the box has to SHOW its
    // state and toggle back. Top-level tasks leave the list when completed,
    // which is why this was never noticed: the checkbox was write-only and
    // ticking a subtask only moved the parent's "1/2" counter.
    checkbox.checked = Boolean(task.completedAt);
    checkbox.setAttribute(
      "aria-label",
      task.completedAt ? `Reopen ${task.title}` : `Complete ${task.title}`,
    );
    checkbox.addEventListener("change", async () => {
      checkbox.disabled = true;
      if (task.completedAt) await model.uncomplete(task.id);
      else await model.complete(task.id, today);
      await refresh();
    });

    const info = document.createElement("div");
    info.className = "task-info";

    // Tapping the title or the note opens the task. A DIV with a click
    // listener, deliberately not a <button>: dnd.js refuses to start a drag
    // from `button, input, textarea, select, a, form`, so making this a button
    // would take away the only comfortable place on the row to grab it.
    //
    // Guarded by DISTANCE rather than by a drag flag. Three gestures end in a
    // click here and only one of them means "open me": a tap, a drag that was
    // dropped back where it started, and a swipe to select the note's text.
    // Measuring how far the pointer travelled separates them without knowing
    // anything about the drag machinery.
    let downAt = null;
    info.addEventListener("pointerdown", (event) => {
      downAt = { x: event.clientX, y: event.clientY };
    });
    info.addEventListener("click", (event) => {
      if (event.target.closest("button, input, a")) return;
      if (downAt && Math.hypot(event.clientX - downAt.x, event.clientY - downAt.y) > 5) return;
      openDetail(task, ctx);
    });
    // The row is not focusable (see above), so the keyboard route in is the
    // menu's Edit. This only exists for a pointer.

    const title = document.createElement("div");
    title.className = task.completedAt ? "task-title task-title-done" : "task-title";
    title.textContent = task.title; // textContent only -- never innerHTML.
    info.append(title);

    // The notes field was write-only until now: the form stored it, the
    // record carried it, and NOTHING rendered it -- the only way to read a
    // note back was to reopen the editor. Clamped to two lines rather than
    // truncated, so the full text stays in the DOM (selectable, findable
    // with the browser find bar) while a long note cannot take over the
    // list.
    if (task.notes && task.notes.trim()) {
      const notes = document.createElement("div");
      notes.className = "task-notes";
      notes.textContent = task.notes.trim(); // textContent only.
      info.append(notes);
    }

    const meta = document.createElement("div");
    meta.className = "task-meta";

    // No dated badges any more. A task has no due date, no scheduled date, no
    // time and no repeat since Phase 5 -- anything with a WHEN is a reminder.
    // What is left on the meta row is the project chip.
    // A task in the Projects section is already grouped under its project's
    // name, so a chip there would just repeat the heading.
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

    // One overflow control, not a stacked Edit/Delete column. That column
    // was ~90px of chrome on every row and is what made the list show four
    // tasks where it should show ten -- the owner's first complaint after
    // using the app for a day. It also squeezed the habit row at 390px.
    const menuWrap = document.createElement("div");
    menuWrap.className = "row-menu";

    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "row-menu-button";
    menuButton.append(lineIcon("more", 20));
    menuButton.setAttribute("aria-label", `Actions for ${task.title}`);
    menuButton.setAttribute("aria-expanded", "false");
    menuButton.setAttribute("aria-haspopup", "true");

    const menu = document.createElement("ul");
    menu.className = "row-menu-items";
    menu.hidden = true;

    function closeMenu() {
      menu.hidden = true;
      menuButton.setAttribute("aria-expanded", "false");
    }

    function addItem(label, onClick) {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "row-menu-item";
      b.textContent = label;
      b.addEventListener("click", (event) => {
        event.stopPropagation();
        closeMenu();
        onClick();
      });
      li.append(b);
      menu.append(li);
    }

    menuButton.addEventListener("click", (event) => {
      event.stopPropagation();
      const opening = menu.hidden;
      // Close any other row's open menu first: two menus open at once reads
      // as a rendering bug, and the second click to dismiss is friction.
      for (const other of document.querySelectorAll(".row-menu-items")) {
        if (other !== menu) other.hidden = true;
      }
      for (const other of document.querySelectorAll(".row-menu-button")) {
        if (other !== menuButton) other.setAttribute("aria-expanded", "false");
      }
      menu.hidden = !opening;
      menuButton.setAttribute("aria-expanded", String(opening));
    });

    // Opens the same panel a tap opens, already in edit mode.
    //
    // It used to build the form INTO the row, which put it in the row grid's
    // first (checkbox-width) column: 185px of form beside 226px of nothing,
    // on a 430px row. The panel is the fix for that as well as for reading a
    // long note -- one wide surface for both, instead of a cramped one for
    // editing and no surface at all for reading.
    addItem("Edit", () => openDetail(task, ctx, { edit: true }));

    // Top-level only: a subtask belongs to its parent's checklist.
    if (!task.parentId) {
      addItem("Move to To-do", async () => {
        await model.setTodo(task.id, true);
        await refresh();
        announceTasksChange();
      });
    }

    addItem("Delete", async () => {
      await model.remove(task.id);
      await refresh();
    });

    // Only on top-level rows: nesting is one level, enforced in the model
    // too, so a subtask never offers to grow children of its own.
    if (!task.parentId) {
      addItem("Add subtask", () => {
        const form = document.createElement("form");
        form.className = "subtask-add-form";

        const input = document.createElement("input");
        input.type = "text";
        input.className = "tasks-add-input";
        input.placeholder = "Subtask title";
        input.maxLength = 200;
        input.required = true;
        input.setAttribute("aria-label", `Add a subtask to ${task.title}`);

        const save = document.createElement("button");
        save.type = "submit";
        save.className = "tasks-add-submit";
        save.textContent = "Add";

        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "tasks-add-cancel";
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", () => form.remove());

        form.append(input, save, cancel);
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const title = input.value.trim();
          if (!title) return;
          save.disabled = true;
          try {
            // Title only. Dates and notes are set afterwards through Edit,
            // which already works because a subtask is a normal task record.
            const siblings = ctx.subtasksByParent.get(task.id) || [];
            const last = siblings.reduce((max, c) => Math.max(max, c.order ?? 0), -1);
            await model.add({ title, parentId: task.id, order: last + 1 });
            await refresh();
          } finally {
            save.disabled = false;
          }
        });

        row.append(form);
        input.focus();
      });
    }

    menuWrap.append(menuButton, menu);

    row.append(checkbox, info, menuWrap);

    // Children render nested under their parent, wherever the parent
    // renders. They deliberately appear NOWHERE else: sectionTasks excludes
    // anything with a parentId, so an overdue subtask does not surface in
    // Overdue. That is the owner's explicit choice.
    const children = ctx.subtasksByParent.get(task.id) || [];
    if (children.length > 0) {
      const done = children.filter((c) => c.completedAt).length;

      const count = document.createElement("span");
      count.className = "subtask-count";
      count.textContent = `${done}/${children.length}`;
      meta.append(count);
      if (!info.contains(meta)) info.append(meta);

      const list = document.createElement("ul");
      list.className = "subtask-list";
      list.dataset.parentId = task.id;
      for (const child of children) list.append(buildRow(child, ctx));

      // Group is scoped per parent, so a subtask cannot be dragged out of
      // its own parent into another task's checklist or into a project.
      // Same group as every other task list, so a subtask can be dragged
      // OUT of its parent and a task can be dragged IN. Scoping the group
      // per-parent (as this first did) made both impossible.
      list.dataset.parentId = task.id;
      makeSortable(list, {
        group: "tasks",
        onReorder: async (movedId, beforeId, afterId) => {
          await model.reorder(movedId, beforeId, afterId);
          await refresh();
        },
        // A row can also arrive from the To-do card (same "tasks" group):
        // landing here clears its to-do flag, and the To-do card is told.
        onDropInto: async (movedId, beforeId, afterId) => {
          const fromTodo = await model.setTodo(movedId, false);
          await model.nestUnder(movedId, task.id);
          await model.reorder(movedId, beforeId, afterId);
          await refresh();
          if (fromTodo) announceTasksChange();
        },
        onNestInto: async (movedId, targetId) => {
          const fromTodo = await model.setTodo(movedId, false);
          await model.nestUnder(movedId, targetId);
          await refresh();
          if (fromTodo) announceTasksChange();
        },
      });

      row.append(list);
    }
  }

  renderContent();
  return row;
}

// Returns null for an empty section, and every call site skips a null.
// Four consecutive "Nothing here." blocks stacked above the first real
// content was the loudest single complaint about this card: chrome for the
// work you do NOT have was crowding out the work you do.
function buildSection(heading, tasks, ctx) {
  if (tasks.length === 0) return null;

  const section = document.createElement("div");
  section.className = "tasks-section";

  const h = document.createElement("h3");
  h.className = "tasks-section-heading";
  h.textContent = heading + " (" + tasks.length + ")";
  section.append(h);

  const list = document.createElement("ul");
  list.className = "tasks-list";
  for (const task of tasks) list.append(buildRow(task, ctx));
  section.append(list);
  return section;
}

// Add a task straight into a project, without creating it loose and then
// dragging it in. Opens the same full form the "Add a task..." box at the top
// opens -- the only difference is that the project is decided by which "+"
// you pressed rather than by a field, which is why the form still has no
// project selector.
//
// The form is mounted between the project's heading and its list, so a new
// task appears where you asked for it. Only one open at a time per group.
function openProjectTaskForm(project, group, ctx) {
  const existing = group.querySelector(".project-add-form");
  if (existing) {
    existing.querySelector("input, textarea")?.focus();
    return;
  }

  let mounted = null;
  const { form, titleInput } = buildTaskForm({
    initial: {},
    submitLabel: "Add",
    onCancel: () => mounted?.remove(),
    onDone: async (fields) => {
      await ctx.model.add({ ...fields, project: project.id });
      await ctx.refresh();
    },
  });
  mounted = form;
  form.classList.add("project-add-form");

  group.querySelector(".projects-group-name").after(form);
  titleInput.focus();
}

// Unlike the dated sections, this one ALWAYS renders even when empty: it
// carries the "+ New project" control, which has to stay reachable when you
// have no projects yet.
function buildProjectsSection(tasks, projects, projectsById, ctx) {
  const section = document.createElement("div");
  section.className = "tasks-section";

  const untagged = tasks.filter((t) => !t.project);
  const tagged = tasks.filter((t) => t.project);

  // No "Projects (n)" heading. The project names are the headings that
  // matter, and a count of every undated task was never a number worth
  // reading -- it just pushed the first real row further down.

  // Untagged tasks render as bare rows ABOVE the first project group, with
  // no heading of their own. They are not a category called "No project" --
  // they are just tasks that have not been filed anywhere yet.
  if (untagged.length > 0) {
    const list = document.createElement("ul");
    // Carries the same rule the project headings do. Without it these rows
    // run straight on from the last dated section and read as part of it --
    // which they are not; they are unfiled work.
    list.className = "tasks-list tasks-list-unfiled";
    list.dataset.projectId = "";
    for (const task of [...untagged].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      list.append(buildRow(task, ctx));
    }
    // Also the drop target for un-filing: dragging a task out of a project
    // and onto this list clears its project.
    makeSortable(list, {
      group: "tasks",
      onReorder: async (movedId, beforeId, afterId) => {
        await ctx.model.reorder(movedId, beforeId, afterId);
        await ctx.refresh();
      },
      // Dropping here un-files: out of a project, or out of a parent.
      onDropInto: async (movedId, beforeId, afterId) => {
        const fromTodo = await ctx.model.setTodo(movedId, false);
        await ctx.model.unnest(movedId, null);
        await ctx.model.moveToProject(movedId, null);
        await ctx.model.reorder(movedId, beforeId, afterId);
        await ctx.refresh();
        if (fromTodo) announceTasksChange();
      },
      onNestInto: async (movedId, targetId) => {
        const fromTodo = await ctx.model.setTodo(movedId, false);
        await ctx.model.nestUnder(movedId, targetId);
        await ctx.refresh();
        if (fromTodo) announceTasksChange();
      },
    });
    section.append(list);
  }

  // Groups render in the projects' own "order" field, not alphabetically, so
  // the arrangement survives a rename and can later be set by dragging.
  // Infinity for a missing order keeps never-ordered projects last, where a
  // 0 default would jump them to the top.
  const ordered = [...projects].sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
  const byProject = new Map();
  for (const task of tagged) {
    if (!byProject.has(task.project)) byProject.set(task.project, []);
    byProject.get(task.project).push(task);
  }

  // Each group is one wrapper element so the GROUPS can be dragged among
  // themselves, not just the rows inside them.
  const groups = document.createElement("div");
  groups.className = "project-groups";

  // Every project renders, INCLUDING empty ones. Skipping empty groups
  // meant creating a project appeared to do nothing at all, and left no
  // target to drag the first task onto -- so a new project could never
  // receive one. An empty project shows a drop zone and can be deleted from
  // its own menu; it does not silently vanish.
  for (const project of ordered) {
    const rows = byProject.get(project.id) || [];

    const group = document.createElement("div");
    group.className = "project-group";
    group.dataset.id = project.id;

    const groupLabel = document.createElement("div");
    groupLabel.className = "projects-group-name";

    const groupName = document.createElement("span");
    groupName.textContent = project.name; // textContent only -- never innerHTML.
    groupLabel.append(groupName);

    const actions = document.createElement("div");
    actions.className = "projects-group-actions";

    // Filing by dragging is fine when the task already exists. Starting a
    // task that belongs to a project should not require creating it loose
    // at the top of the list and then dragging it down here.
    const addHere = document.createElement("button");
    addHere.type = "button";
    addHere.className = "project-add";
    addHere.textContent = "+";
    addHere.setAttribute("aria-label", `Add a task to ${project.name}`);
    addHere.addEventListener("click", () => openProjectTaskForm(project, group, ctx));
    actions.append(addHere);

    // Two-step, like the habit archive: deleting a project is how an empty
    // one goes away, and a mis-tap should not silently unfile a column of
    // tasks. removeProject leaves the tasks themselves alone -- they fall
    // back to unfiled.
    const del = document.createElement("button");
    del.type = "button";
    del.className = "project-delete";
    del.textContent = "Delete";
    let armed = false;
    del.addEventListener("blur", () => {
      armed = false;
      del.textContent = "Delete";
      del.classList.remove("habit-action-armed");
    });
    del.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        del.textContent = "Confirm";
        del.classList.add("habit-action-armed");
        return;
      }
      del.disabled = true;
      await ctx.model.removeProject(project.id);
      await ctx.refresh();
    });
    actions.append(del);
    groupLabel.append(actions);
    group.append(groupLabel);

    const list = document.createElement("ul");
    list.className = "tasks-list";
    list.dataset.projectId = project.id;
    for (const task of rows.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity))) {
      list.append(buildRow(task, ctx));
    }
    group.append(list);

    if (rows.length === 0) {
      // INSIDE the list, not after it. An empty `ul` is zero pixels tall, so
      // while this sat next to the list as a sibling paragraph there was no
      // hit area for the list at all and a task could never be dropped into
      // a new project -- the drop zone said "drop a task here" and was not
      // one. data-dnd-placeholder tells dnd.js to ignore it when reading the
      // list's rows and to insert dropped rows above it. It disappears on
      // its own the moment the project has a task, because this whole branch
      // is skipped on the next render.
      const empty = document.createElement("li");
      empty.className = "project-empty";
      empty.dataset.dndPlaceholder = "";

      const hint = document.createElement("span");
      hint.textContent = "Drop a task here";
      empty.append(hint);

      const addFirst = document.createElement("button");
      addFirst.type = "button";
      addFirst.className = "project-empty-add";
      addFirst.textContent = "+ New task";
      addFirst.addEventListener("click", () => openProjectTaskForm(project, group, ctx));
      empty.append(addFirst);

      list.append(empty);
    }

    // Rows reorder within this project, and a row dragged in from another
    // group is reassigned to it.
    // Handlers now belong to the DESTINATION container: dnd.js looks them
    // up on the list the row landed in, because only that list knows what
    // its own project id means. The previous version read handlers off the
    // ORIGIN and passed the destination's id, so a list's handler ran for
    // rows leaving it and every drop discarded the real target.
    makeSortable(list, {
      group: "tasks",
      onReorder: async (movedId, beforeId, afterId) => {
        await ctx.model.reorder(movedId, beforeId, afterId);
        await ctx.refresh();
      },
      onDropInto: async (movedId, beforeId, afterId) => {
        const fromTodo = await ctx.model.setTodo(movedId, false);
        // File it, then position it. moveToProject alone appends to the end,
        // so the row would visibly jump away from where it was dropped.
        await ctx.model.unnest(movedId, project.id);
        await ctx.model.moveToProject(movedId, project.id);
        await ctx.model.reorder(movedId, beforeId, afterId);
        await ctx.refresh();
        if (fromTodo) announceTasksChange();
      },
      onNestInto: async (movedId, targetId) => {
        const fromTodo = await ctx.model.setTodo(movedId, false);
        await ctx.model.nestUnder(movedId, targetId);
        await ctx.refresh();
        if (fromTodo) announceTasksChange();
      },
    });

    groups.append(group);
  }

  makeSortable(groups, {
    group: "projects",
    onReorder: async (movedId, beforeId, afterId) => {
      await ctx.model.reorderProject(movedId, beforeId, afterId);
      await ctx.refresh();
    },
  });

  section.append(groups);

  // Orphans: a task whose project id no longer resolves. removeProject
  // deliberately leaves the stale id on its tasks rather than deleting them,
  // so without this branch they would disappear from the card entirely while
  // still existing in the store and syncing.
  const orphans = tagged.filter((t) => !projectsById.has(t.project));
  if (orphans.length > 0) {
    const groupLabel = document.createElement("div");
    groupLabel.className = "projects-group-name";
    groupLabel.textContent = "Unknown project";
    section.append(groupLabel);

    const list = document.createElement("ul");
    list.className = "tasks-list";
    for (const task of orphans) list.append(buildRow(task, ctx));
    section.append(list);
  }

  // Sits after the last group. No window.prompt anywhere in this app: it is
  // a blocking browser dialog that cannot be styled and looks nothing like
  // the rest of the UI. The button swaps itself for an inline form instead,
  // the same shape the rename and add forms already use.
  const newProject = document.createElement("button");
  newProject.type = "button";
  newProject.className = "tasks-new-project";
  newProject.textContent = "+ New project";
  newProject.addEventListener("click", () => {
    const form = document.createElement("form");
    form.className = "tasks-new-project-form";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "tasks-add-input";
    input.placeholder = "Project name";
    input.maxLength = 80;
    input.required = true;
    input.setAttribute("aria-label", "New project name");

    const save = document.createElement("button");
    save.type = "submit";
    save.className = "tasks-add-submit";
    save.textContent = "Add";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "tasks-add-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => form.replaceWith(newProject));

    form.append(input, save, cancel);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      save.disabled = true;
      try {
        await ctx.model.addProject(name);
        await ctx.refresh();
      } finally {
        save.disabled = false;
      }
    });

    newProject.replaceWith(form);
    input.focus();
  });
  section.append(newProject);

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
    const [sections, projects, allTasks] = await Promise.all([
      model.sections(today),
      model.projects(),
      model.load(),
    ]);
    const projectsById = new Map(projects.map((p) => [p.id, p.name]));

    body.textContent = "";

    // Built once per render rather than each row querying the store: the
    // rows are rendered synchronously and a per-row async lookup would make
    // every parent paint before its children exist.
    const subtasksByParent = new Map();
    for (const t of allTasks) {
      // Completed children are KEPT, unlike completed top-level tasks. The
      // parent's "2/5" is a progress count, and hiding the finished half of
      // it would make it read 0/3 the moment you started making progress.
      if (!t.parentId) continue;
      if (!subtasksByParent.has(t.parentId)) subtasksByParent.set(t.parentId, []);
      subtasksByParent.get(t.parentId).push(t);
    }
    for (const list of subtasksByParent.values()) {
      list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }

    const baseCtx = { model, today, projectsById, refresh, subtasksByParent };

    // scheduledToday: sorted by title in the view (deferred here from
    // Task 5, per the brief -- sectionTasks's contract is sectioning only).
    const scheduledTodaySorted = [...sections.scheduledToday].sort((a, b) => a.title.localeCompare(b.title));

    for (const [heading, list, key] of [
      ["Overdue", sections.overdue, "overdue"],
      ["Due today", sections.dueToday, "dueToday"],
      ["Scheduled today", scheduledTodaySorted, "scheduledToday"],
      ["Upcoming", sections.upcoming, "upcoming"],
    ]) {
      // buildSection returns null for an empty list. Skipping the null is
      // what removes the stacked "Nothing here." blocks.
      const node = buildSection(heading, list, { ...baseCtx, sectionKey: key });
      if (node) body.append(node);
    }

    body.append(
      buildProjectsSection(sections.projects, projects, projectsById, {
        ...baseCtx,
        sectionKey: "projects",
      }),
    );
  }

  const addSection = buildAddSection(model, refresh);

  wrap.append(addSection, body);
  el.append(wrap);

  await refresh();
  if (typeof window !== "undefined") {
    window.addEventListener(TASKS_CHANGE, () => {
      refresh().catch((err) => console.error("tasks card refresh failed:", err));
    });
  }

  // Same contract as mountHabits: a handle for callers outside this card, so
  // a sync pull that writes rows can re-render it. Nothing in here can tell
  // on its own that the store changed -- every other refresh() call follows
  // a local mutation made through this card. Wired in client/main.js.
  return { refresh };
}
