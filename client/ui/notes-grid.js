//
// The landing view: a grid of note cards plus a "+ New note" tile and a
// search box. DOM-only, textContent throughout -- a note's title and body
// are user-authored text and go through it like every other untrusted
// string in this app.

import { stripMarkdown } from "../core/markdown.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountNotesGrid(container, { notes, onOpen, onCreate }) {
  container.textContent = "";
  // classList.add, not className= -- container already carries the
  // structural "notes-grid-mount" class from notes.js, and app.css's
  // .notes-layout-editor .notes-grid-mount { display: none } rule depends
  // on it surviving. A plain className overwrite silently wiped that class
  // the first time a note was opened, so the landing grid stopped hiding.
  container.classList.add("notes-grid-view");

  const search = document.createElement("input");
  search.type = "search";
  search.className = "notes-search";
  search.placeholder = "Search notes…";

  const grid = el("div", "notes-grid");
  container.append(search, grid);

  function render(filterText = "") {
    grid.textContent = "";

    const newTile = el("button", "notes-card notes-card-new", "+ New note");
    newTile.type = "button";
    newTile.addEventListener("click", onCreate);
    grid.append(newTile);

    const q = filterText.trim().toLowerCase();
    const sorted = [...notes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const filtered = q
      ? sorted.filter(
          (n) => (n.title || "").toLowerCase().includes(q) || (n.text || "").toLowerCase().includes(q)
        )
      : sorted;

    for (const note of filtered) {
      const card = el("button", "notes-card");
      card.type = "button";
      card.append(el("h3", "notes-card-title", note.title || "Untitled"));
      card.append(el("p", "notes-card-snippet", stripMarkdown(note.text || "") || "No content yet."));
      card.addEventListener("click", () => onOpen(note.id));
      grid.append(card);
    }
  }

  search.addEventListener("input", () => render(search.value));
  render();

  return {
    refresh(nextNotes) {
      notes = nextNotes;
      render(search.value);
    },
  };
}
