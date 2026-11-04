// One task, opened. The answer to "let me click onto a task with a long notes
// section, to see the whole thing, check it off (or uncheck it before I close
// it) and also copy/paste the note."
//
// Every clause of that sentence is a constraint:
//
//   SEE THE WHOLE THING -- the row clamps its note to two lines, which is
//   right for a list and useless for reading. Here it is unclamped and the
//   PANEL scrolls, so a note of any length is readable without the panel
//   growing past the screen.
//
//   CHECK IT OFF, OR UNCHECK IT BEFORE I CLOSE IT -- so ticking does NOT
//   close. A top-level task leaves the list the moment it is completed, and
//   auto-closing on tick would take the undo away at the exact moment he said
//   he wanted it. The box stays, showing its new state, until he closes.
//
//   COPY/PASTE -- text selection is re-enabled here (the mobile block turns it
//   off on .task-row so a long-press starts a drag instead of a selection),
//   and there is a Copy button for the case where selecting a scrolled block
//   of text with a thumb is the wrong thing to ask of anybody.
//
// Ticking and SAVING are deliberately opposite: ticking leaves the panel
// standing (he asked to be able to untick before closing) and saving closes it
// (he asked not to be shown the task again afterwards). Both are the same
// rule underneath -- end where he expected to end up, not where the code
// happens to have a view lying around.
//
// An overlay on document.body, not a node inside the card: mountTasks'
// refresh() clears and rebuilds the whole list, and a panel parented to a row
// would vanish the instant its own checkbox wrote something.
//
// Every string reaches the DOM through textContent. No innerHTML anywhere.

import { buildTaskForm } from "./task-form.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Put the note on the clipboard, and fall back to SELECTING it when that is
// refused -- an insecure context, a browser without the API, a permission
// prompt he dismissed. Selecting is not a consolation prize: it leaves the
// text highlighted and one Ctrl-C away, which is what he was going to do
// himself before there was a button.
async function copyNotes(text, node, button) {
  const flash = (label) => {
    button.textContent = label;
    setTimeout(() => { button.textContent = "Copy"; }, 1400);
  };
  try {
    await navigator.clipboard.writeText(text);
    flash("Copied");
    return;
  } catch {
    // Fall through.
  }
  try {
    const range = document.createRange();
    range.selectNodeContents(node);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    flash("Selected");
  } catch {
    flash("Copy failed");
  }
}

export function openTaskDetail({
  task,
  projectName = "",
  onToggle,
  onSave,
  onClose,
  mountTo = document.body,
}) {
  // The live copy. Ticking and saving both update it, so a second render of
  // the panel body (after an edit) draws the current task rather than the one
  // that was passed in.
  let current = { ...task };

  const overlay = el("div", "task-detail-overlay");
  const panel = el("div", "task-detail-panel");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", task.title);

  const head = el("div", "task-detail-head");
  const project = el("span", "task-detail-project", projectName || "Task");
  const close = el("button", "task-detail-close", "×"); // MULTIPLICATION SIGN
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  head.append(project, close);

  const body = el("div", "task-detail-body");
  panel.append(head, body);
  overlay.append(panel);

  // Where focus came from, so closing puts it back. Without this a keyboard
  // close drops focus onto <body> and the next Tab starts from the top of the
  // page rather than from the row he was on.
  const returnFocusTo = document.activeElement;
  let closed = false;

  function dismiss() {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
    if (returnFocusTo && typeof returnFocusTo.focus === "function") {
      try { returnFocusTo.focus(); } catch { /* gone with the re-render */ }
    }
    if (onClose) onClose();
  }

  function onKeydown(event) {
    if (event.key === "Escape") dismiss();
  }

  close.addEventListener("click", dismiss);
  // `event.target === overlay`, not `!panel.contains(target)` -- the same rule
  // the Settings and Calendar overlays use. A click that STARTS inside the
  // panel and finishes outside it (dragging to select the note, which is the
  // exact gesture this panel exists to support) must not count as a click on
  // the scrim.
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) dismiss();
  });
  document.addEventListener("keydown", onKeydown);

  function renderRead() {
    body.textContent = "";

    const titleRow = el("div", "task-detail-title-row");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "task-detail-check check";
    box.checked = Boolean(current.completedAt);
    box.setAttribute("aria-label", current.completedAt
      ? `Reopen ${current.title}` : `Complete ${current.title}`);

    const title = el("span", "task-detail-title", current.title);
    if (current.completedAt) title.classList.add("task-detail-title-done");

    box.addEventListener("change", async () => {
      box.disabled = true;
      try {
        // The caller writes and re-renders the list behind us; what comes back
        // is the new completedAt so the panel can redraw itself in place.
        const completedAt = await onToggle(current);
        current = { ...current, completedAt: completedAt ?? null };
        title.classList.toggle("task-detail-title-done", Boolean(current.completedAt));
        box.checked = Boolean(current.completedAt);
        box.setAttribute("aria-label", current.completedAt
          ? `Reopen ${current.title}` : `Complete ${current.title}`);
      } finally {
        box.disabled = false;
      }
    });

    titleRow.append(box, title);
    body.append(titleRow);

    const notes = (current.notes || "").trim();
    if (notes) {
      const notesHead = el("div", "task-detail-notes-head");
      notesHead.append(el("span", "task-detail-label", "Notes"));
      const copy = el("button", "task-detail-copy", "Copy");
      copy.type = "button";
      notesHead.append(copy);

      const notesBody = el("div", "task-detail-notes", notes);
      copy.addEventListener("click", () => copyNotes(notes, notesBody, copy));

      body.append(notesHead, notesBody);
    } else {
      body.append(el("p", "task-detail-empty", "No notes."));
    }

    const actions = el("div", "task-detail-actions");
    const edit = el("button", "task-detail-edit", "Edit");
    edit.type = "button";
    edit.addEventListener("click", () => renderEdit({ cameFromRead: true }));
    actions.append(edit);
    body.append(actions);

    close.focus();
  }

  // SAVING CLOSES. Asked for directly: "when I save a notes section, don't
  // automatically have the task pop up show." Save is a finishing move -- the
  // panel bouncing back to a read view he did not ask for means a second
  // dismissal every single time he edits anything.
  //
  // Cancel is not the same gesture and does not get the same answer. It means
  // "undo this edit", and where that lands depends on where the edit started:
  // back to the task if he opened it to read and then chose Edit, closed if he
  // came straight in through the row menu's Edit. Either way it returns him to
  // where he was, which is the only thing Cancel ever promises.
  function renderEdit({ cameFromRead = false } = {}) {
    body.textContent = "";
    const { form, titleInput } = buildTaskForm({
      initial: current,
      submitLabel: "Save",
      onCancel: cameFromRead ? renderRead : dismiss,
      onDone: async (fields) => {
        await onSave(fields);
        current = { ...current, ...fields };
        dismiss();
      },
    });
    // The whole reason editing was moved in here: inside a .task-row the form
    // was a grid item in the CHECKBOX column and rendered 185px wide inside a
    // 430px row. See the .task-row > form rule in app.css for the other half.
    form.classList.add("task-detail-form");
    body.append(form);
    titleInput.focus();
  }

  renderRead();
  mountTo.append(overlay);

  // `edit` is the row menu's entry point, so it did NOT come from the read
  // view -- Cancel there closes rather than revealing a task he never asked
  // to look at.
  return { overlay, close: dismiss, edit: () => renderEdit({ cameFromRead: false }) };
}
