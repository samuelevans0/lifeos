// Notes landing view: a searchable folder-aware grid. Folders are a quiet
// navigation aid, not a second application inside Notes.

import { stripMarkdown } from "../core/markdown.js";
import { makeSortable } from "./dnd.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function childFolders(folders, parentId) {
  return folders
    .filter((folder) => (folder.parentId || null) === parentId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function notesInFolder(notes, folderId) {
  return [...notes]
    .filter((note) => (note.folderId || null) === folderId)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function mountNotesGrid(container, {
  notes, folders, activeFolderId, onOpen, onCreate, onFolderSelect, onFolderCreate, onFolderRename, onFolderRemove, onMoveNote,
}) {
  container.textContent = "";
  container.classList.add("notes-grid-view");

  const controls = el("div", "notes-grid-controls");
  const newFolder = el("button", "notes-folder-action", "+ Folder");
  newFolder.type = "button";
  const back = el("button", "notes-folder-action notes-folder-back", "← Notes");
  back.type = "button";
  const renameFolder = el("button", "notes-folder-action", "Rename");
  renameFolder.type = "button";
  const removeFolder = el("button", "notes-folder-action notes-folder-action-danger", "Delete");
  removeFolder.type = "button";
  controls.append(back, newFolder, renameFolder, removeFolder);

  const search = document.createElement("input");
  search.type = "search";
  search.className = "notes-search";
  search.placeholder = "Search notes…";
  const grid = el("div", "notes-grid");
  container.append(controls, search, grid);

  function currentFolder() {
    return folders.find((folder) => folder.id === activeFolderId) || null;
  }

  function renderControls() {
    const folder = currentFolder();
    back.hidden = !folder;
    renameFolder.hidden = !folder;
    removeFolder.hidden = !folder;
    newFolder.textContent = folder ? "+ Folder here" : "+ Folder";
  }

  function folderTile(folder) {
    const dropZone = el("div", "notes-folder-tile");
    const open = el("button", "notes-folder-tile-open");
    open.type = "button";
    open.append(el("span", "notes-folder-tile-name", folder.name));
    const count = notesInFolder(notes, folder.id).length;
    const children = childFolders(folders, folder.id).length;
    const detail = [count ? `${count} ${count === 1 ? "note" : "notes"}` : "", children ? `${children} folder${children === 1 ? "" : "s"}` : ""]
      .filter(Boolean).join(" · ");
    if (detail) open.append(el("span", "notes-folder-tile-detail", detail));
    open.addEventListener("click", () => onFolderSelect(folder.id));
    const placeholder = el("span", "notes-folder-drop-hint", "Drop note here");
    placeholder.dataset.dndPlaceholder = "";
    dropZone.append(open, placeholder);
    makeSortable(dropZone, { group: "notes", onDropInto: (id) => onMoveNote(id, folder.id) });
    return dropZone;
  }

  function noteTile(note) {
    const card = el("article", "notes-card");
    card.dataset.id = note.id;
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Open ${note.title || "untitled note"}`);
    card.append(el("h3", "notes-card-title", note.title || "Untitled"));
    const snippet = stripMarkdown(note.text || "");
    if (snippet) card.append(el("p", "notes-card-snippet", snippet));
    card.addEventListener("click", () => {
      if (!card.dataset.dndSuppressClick) onOpen(note.id);
    });
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onOpen(note.id);
      }
    });
    return card;
  }

  function rootDropTile() {
    const dropZone = el("div", "notes-folder-tile notes-folder-root-drop");
    dropZone.append(el("span", "notes-folder-tile-name", "Notes"));
    dropZone.append(el("span", "notes-folder-tile-detail", "Drop here to remove from folder"));
    const placeholder = el("span", "notes-folder-drop-hint", "Drop note here");
    placeholder.dataset.dndPlaceholder = "";
    dropZone.append(placeholder);
    makeSortable(dropZone, { group: "notes", onDropInto: (id) => onMoveNote(id, null) });
    return dropZone;
  }

  function matchingNotes(filterText) {
    const q = filterText.trim().toLowerCase();
    if (q) return [...notes]
      .filter((note) => (note.title || "").toLowerCase().includes(q) || (note.text || "").toLowerCase().includes(q))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return notesInFolder(notes, activeFolderId);
  }

  function render(filterText = "") {
    renderControls();
    grid.textContent = "";
    const folder = currentFolder();
    const q = filterText.trim();
    if (!q) {
      if (folder) grid.append(rootDropTile());
      for (const child of childFolders(folders, activeFolderId)) grid.append(folderTile(child));
    }
    const newTile = el("button", "notes-card notes-card-new", "+ New note");
    newTile.type = "button";
    newTile.addEventListener("click", onCreate);
    grid.append(newTile);

    for (const note of matchingNotes(filterText)) grid.append(noteTile(note));
    makeSortable(grid, { group: "notes", onDropInto: (id) => onMoveNote(id, activeFolderId) });
  }

  function goBack() {
    const folder = currentFolder();
    onFolderSelect(folder?.parentId || null);
  }

  newFolder.addEventListener("click", onFolderCreate);
  back.addEventListener("click", goBack);
  renameFolder.addEventListener("click", () => activeFolderId && onFolderRename(activeFolderId));
  removeFolder.addEventListener("click", () => activeFolderId && onFolderRemove(activeFolderId));
  search.addEventListener("input", () => render(search.value));
  render();

  return {
    refresh(nextNotes, nextFolders, nextFolderId) {
      notes = nextNotes;
      folders = nextFolders;
      activeFolderId = nextFolderId;
      render(search.value);
    },
  };
}
