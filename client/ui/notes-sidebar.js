//
// Desktop-only: the compact list of every note, shown once a note is open
// (client/ui/notes.js switches the layout to this instead of the landing
// grid). Same data as notes-grid.js's cards, different shape.

import { stripMarkdown } from "../core/markdown.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountNotesSidebar(container, { notes, activeId, onSelect, onCreate, onBack }) {
  container.textContent = "";
  // classList.add, not className= -- container already carries the
  // structural "notes-sidebar-mount" class from notes.js, and app.css's
  // grid-column/display rules for the editor layout depend on it. A plain
  // className overwrite silently wiped that class the first time a note was
  // opened, breaking the sidebar's positioning and its mobile hide rule.
  container.classList.add("notes-sidebar");

  const back = el("button", "notes-sidebar-back", "← All notes");
  back.type = "button";
  back.addEventListener("click", onBack);

  const newRow = el("button", "notes-sidebar-new", "+ New note");
  newRow.type = "button";
  newRow.addEventListener("click", onCreate);

  const list = el("div", "notes-sidebar-list");
  container.append(back, newRow, list);

  function render(nextNotes, nextActiveId) {
    list.textContent = "";
    const sorted = [...nextNotes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const note of sorted) {
      const row = el("button", "notes-sidebar-item");
      row.type = "button";
      if (note.id === nextActiveId) row.classList.add("notes-sidebar-item-active");
      row.append(el("span", "notes-sidebar-item-title", note.title || "Untitled"));
      row.append(el("span", "notes-sidebar-item-snippet", stripMarkdown(note.text || "", 60)));
      row.addEventListener("click", () => onSelect(note.id));
      list.append(row);
    }
  }

  render(notes, activeId);

  return { refresh: render };
}
