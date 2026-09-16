// Notes landing view: a searchable folder-aware grid. Folders are a quiet
// navigation aid, not a second application inside Notes.

import { stripMarkdown } from "../core/markdown.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function folderLabel(folder, folders) {
  const names = [];
  let current = folder;
  while (current) {
    names.unshift(current.name);
    current = folders.find((candidate) => candidate.id === current.parentId);
  }
  return names.join(" / ");
}

export function mountNotesGrid(container, {
  notes, folders, activeFolderId, onOpen, onCreate, onFolderSelect, onFolderCreate, onFolderRename, onFolderRemove,
}) {
  container.textContent = "";
  container.classList.add("notes-grid-view");

  const controls = el("div", "notes-grid-controls");
  const folderLabelEl = el("label", "notes-folder-filter");
  folderLabelEl.append(el("span", "notes-folder-label", "Folder"));
  const folderSelect = document.createElement("select");
  folderSelect.className = "notes-folder-select";
  folderLabelEl.append(folderSelect);
  const newFolder = el("button", "notes-folder-action", "+ Folder");
  newFolder.type = "button";
  const renameFolder = el("button", "notes-folder-action", "Rename");
  renameFolder.type = "button";
  const removeFolder = el("button", "notes-folder-action notes-folder-action-danger", "Delete");
  removeFolder.type = "button";
  controls.append(folderLabelEl, newFolder, renameFolder, removeFolder);

  const search = document.createElement("input");
  search.type = "search";
  search.className = "notes-search";
  search.placeholder = "Search notes…";
  const grid = el("div", "notes-grid");
  container.append(controls, search, grid);

  function descendants(id) {
    const ids = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of folders) {
        if (ids.has(folder.parentId) && !ids.has(folder.id)) { ids.add(folder.id); changed = true; }
      }
    }
    return ids;
  }

  function renderFolders() {
    folderSelect.textContent = "";
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "All notes";
    folderSelect.append(all);
    const sorted = [...folders].sort((a, b) => folderLabel(a, folders).localeCompare(folderLabel(b, folders)));
    for (const folder of sorted) {
      const option = document.createElement("option");
      option.value = folder.id;
      option.textContent = folderLabel(folder, folders);
      folderSelect.append(option);
    }
    folderSelect.value = activeFolderId || "";
    const hasFolder = !!activeFolderId && folders.some((folder) => folder.id === activeFolderId);
    renameFolder.hidden = !hasFolder;
    removeFolder.hidden = !hasFolder;
  }

  function render(filterText = "") {
    renderFolders();
    grid.textContent = "";
    const newTile = el("button", "notes-card notes-card-new", "+ New note");
    newTile.type = "button";
    newTile.addEventListener("click", onCreate);
    grid.append(newTile);

    const q = filterText.trim().toLowerCase();
    const visibleFolders = activeFolderId ? descendants(activeFolderId) : null;
    const sorted = [...notes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const filtered = sorted.filter((note) => {
      if (visibleFolders && !visibleFolders.has(note.folderId)) return false;
      return !q || (note.title || "").toLowerCase().includes(q) || (note.text || "").toLowerCase().includes(q);
    });

    for (const note of filtered) {
      const card = el("button", "notes-card");
      card.type = "button";
      card.append(el("h3", "notes-card-title", note.title || "Untitled"));
      if (note.folderId) {
        const folder = folders.find((candidate) => candidate.id === note.folderId);
        if (folder) card.append(el("p", "notes-card-folder", folderLabel(folder, folders)));
      }
      card.append(el("p", "notes-card-snippet", stripMarkdown(note.text || "") || "No content yet."));
      card.addEventListener("click", () => onOpen(note.id));
      grid.append(card);
    }
  }

  folderSelect.addEventListener("change", () => onFolderSelect(folderSelect.value || null));
  newFolder.addEventListener("click", onFolderCreate);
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
