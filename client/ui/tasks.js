import { buildTaskForm, currentToday } from "./task-form.js";
import { makeSortable } from "./dnd.js";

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

    // One overflow control, not a stacked Edit/Delete column. That column
    // was ~90px of chrome on every row and is what made the list show four
    // tasks where it should show ten -- the owner's first complaint after
    // using the app for a day. It also squeezed the habit row at 390px.
    const menuWrap = document.createElement("div");
    menuWrap.className = "row-menu";

    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "row-menu-button";
    menuButton.textContent = "⋯"; // MIDLINE HORIZONTAL ELLIPSIS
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

    addItem("Edit", async () => {
      // Re-read the task's current fields via load() rather than reusing
      // the closed-over `task` from the last refresh() -- the row's own
      // in-memory copy could be one edit stale if another change landed
      // between paints (e.g. a sync pull). This is load()'s one call site;
      // see its comment on the model.
      const tasks = await model.load();
      const current = tasks.find((t) => t.id === task.id) || task;
      row.textContent = "";
      const { form, titleInput } = buildTaskForm({
        initial: current,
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
      makeSortable(list, {
        group: `subtasks:${task.id}`,
        onReorder: async (movedId, beforeId, afterId) => {
          await model.reorder(movedId, beforeId, afterId);
          await refresh();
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
      onDropInto: async (movedId, _projectId, beforeId, afterId) => {
        await ctx.model.moveToProject(movedId, null);
        await ctx.model.reorder(movedId, beforeId, afterId);
        await ctx.refresh();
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

  for (const project of ordered) {
    const rows = byProject.get(project.id);
    if (!rows || rows.length === 0) continue;

    const group = document.createElement("div");
    group.className = "project-group";
    group.dataset.id = project.id;

    const groupLabel = document.createElement("div");
    groupLabel.className = "projects-group-name";
    groupLabel.textContent = project.name; // textContent only -- never innerHTML.
    group.append(groupLabel);

    const list = document.createElement("ul");
    list.className = "tasks-list";
    list.dataset.projectId = project.id;
    for (const task of rows.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
      list.append(buildRow(task, ctx));
    }
    group.append(list);

    // Rows reorder within this project, and a row dragged in from another
    // group is reassigned to it.
    makeSortable(list, {
      group: "tasks",
      onReorder: async (movedId, beforeId, afterId) => {
        await ctx.model.reorder(movedId, beforeId, afterId);
        await ctx.refresh();
      },
      onDropInto: async (movedId, projectId, beforeId, afterId) => {
        // File it, then position it. Two writes, but moveToProject alone
        // appends to the end -- the row would visibly jump away from where
        // it was just dropped.
        await ctx.model.moveToProject(movedId, projectId);
        await ctx.model.reorder(movedId, beforeId, afterId);
        await ctx.refresh();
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

  // Same contract as mountHabits: a handle for callers outside this card, so
  // a sync pull that writes rows can re-render it. Nothing in here can tell
  // on its own that the store changed -- every other refresh() call follows
  // a local mutation made through this card. Wired in client/main.js.
  return { refresh };
}
