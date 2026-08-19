import { buildTaskForm, currentToday } from "./task-form.js";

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

    addItem("Delete", async () => {
      await model.remove(task.id);
      await refresh();
    });

    menuWrap.append(menuButton, menu);

    row.append(checkbox, info, menuWrap);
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
