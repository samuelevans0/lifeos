//
// The Notes dock app. This overlay follows the Calendar/Settings mounting
// pattern so opening it never rebuilds the shell underneath.

import { createNotesModel } from "../core/notes-model.js";
import { mountNotesGrid } from "./notes-grid.js";
import { mountNotesSidebar } from "./notes-sidebar.js";
import { mountNoteEditor } from "./note-editor.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountNotes(root, { store }) {
  const model = createNotesModel(store);

  root.textContent = "";
  const overlay = el("div", "notes-overlay");
  const panel = el("div", "notes-panel notes-layout-grid");
  overlay.append(panel);
  root.append(overlay);

  const closeBtn = el("button", "notes-close", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", async () => {
    await closeEditor();
    location.hash = "";
  });

  const deleteBtn = el("button", "notes-delete", "Delete");
  deleteBtn.type = "button";
  deleteBtn.addEventListener("click", async () => {
    if (activeId === null) return;
    if (!window.confirm("Delete this note? This can't be undone.")) return;
    const id = activeId;
    // A pending debounce must finish before the tombstone is written. Without
    // that ordering, an old editor save can land after Delete and bring the
    // note back, especially while a device is offline.
    await closeEditor();
    await model.remove(id);
    await loadNotes();
    backToGrid();
  });

  const mobileBack = el("button", "notes-mobile-back", "‹ Notes");
  mobileBack.type = "button";

  const noteFolder = el("label", "notes-note-folder");
  noteFolder.append(el("span", "notes-note-folder-label", "Folder"));
  const noteFolderSelect = document.createElement("select");
  noteFolderSelect.className = "notes-note-folder-select";
  noteFolder.append(noteFolderSelect);

  const toolbar = el("div", "notes-toolbar");
  toolbar.append(mobileBack, noteFolder, deleteBtn, closeBtn);

  const gridMount = el("div", "notes-grid-mount");
  const sidebarMount = el("div", "notes-sidebar-mount");
  const editorMount = el("div", "notes-editor-mount");
  panel.append(toolbar, gridMount, sidebarMount, editorMount);

  let notes = [];
  let folders = [];
  let activeFolderId = null;
  let activeId = null;
  let editorHandle = null;
  let gridHandle = null;
  let sidebarHandle = null;
  let saveTail = Promise.resolve();

  async function loadNotes() {
    [notes, folders] = await Promise.all([model.list(), model.listFolders()]);
    if (activeFolderId && !folders.some((folder) => folder.id === activeFolderId)) activeFolderId = null;
  }

  function refreshFolderPicker(folderId = null) {
    noteFolderSelect.textContent = "";
    const rootFolder = document.createElement("option");
    rootFolder.value = "";
    rootFolder.textContent = "No folder";
    noteFolderSelect.append(rootFolder);
    for (const folder of folders) {
      const option = document.createElement("option");
      option.value = folder.id;
      option.textContent = folder.name;
      noteFolderSelect.append(option);
    }
    noteFolderSelect.value = folderId || "";
  }

  function setLayout() {
    panel.classList.toggle("notes-layout-grid", activeId === null);
    panel.classList.toggle("notes-layout-editor", activeId !== null);
  }

  function refreshLists() {
    if (gridHandle) gridHandle.refresh(notes, folders, activeFolderId);
    else {
      gridHandle = mountNotesGrid(gridMount, {
        notes, folders, activeFolderId, onOpen: openNote, onCreate: createNote,
        onFolderSelect: selectFolder, onFolderCreate: createFolder,
        onFolderRename: renameFolder, onFolderRemove: removeFolder,
      });
    }

    if (sidebarHandle) sidebarHandle.refresh(notes, activeId);
    else {
      sidebarHandle = mountNotesSidebar(sidebarMount, {
        notes, activeId, onSelect: openNote, onCreate: createNote, onBack: backToGrid,
      });
    }
  }

  function updateInMemory(id, fields) {
    notes = notes.map((note) => note.id === id
      ? { ...note, ...fields, updatedAt: Date.now() }
      : note);
  }

  function saveNote(id, fields) {
    // Reflect the local change before IndexedDB resolves. This is the data
    // shown if the user immediately goes back, changes notes, or loses the
    // connection; the durable store write remains queued behind prior edits.
    updateInMemory(id, fields);
    refreshLists();
    saveTail = saveTail.catch(() => {}).then(async () => {
      await model.update(id, fields);
      await loadNotes();
      refreshLists();
    });
    return saveTail;
  }

  async function closeEditor() {
    if (!editorHandle) return;
    const editor = editorHandle;
    editorHandle = null;
    await editor.flush();
    editor.destroy();
  }

  async function openNote(id) {
    await closeEditor();
    activeId = id;
    setLayout();
    const note = notes.find((n) => n.id === id) || { id, title: "", text: "" };
    refreshFolderPicker(note.folderId);
    editorHandle = mountNoteEditor(editorMount, {
      title: note.title,
      text: note.text,
      foldedHeadings: note.foldedHeadings,
      onChange: ({ title, text, foldedHeadings }) => saveNote(id, { title, text, foldedHeadings }),
    });
    refreshLists();
  }

  async function createNote() {
    const id = await model.add({ title: "", text: "", folderId: activeFolderId });
    await loadNotes();
    await openNote(id);
  }

  async function backToGrid() {
    await closeEditor();
    activeId = null;
    setLayout();
    refreshLists();
  }

  async function selectFolder(folderId) {
    activeFolderId = folderId;
    refreshLists();
  }

  async function createFolder() {
    const name = window.prompt("New folder");
    if (!name?.trim()) return;
    try {
      activeFolderId = await model.addFolder({ name: name.trim(), parentId: activeFolderId });
      await loadNotes();
      refreshLists();
    } catch (error) {
      window.alert(error.message || "Couldn’t create that folder.");
    }
  }

  async function renameFolder(id) {
    const folder = folders.find((item) => item.id === id);
    if (!folder) return;
    const name = window.prompt("Rename folder", folder.name);
    if (!name?.trim()) return;
    try {
      await model.updateFolder(id, { name: name.trim() });
      await loadNotes();
      refreshLists();
    } catch (error) {
      window.alert(error.message || "Couldn’t rename that folder.");
    }
  }

  async function removeFolder(id) {
    const folder = folders.find((item) => item.id === id);
    if (!folder || !window.confirm(`Delete “${folder.name}”? Its notes will stay and move up one level.`)) return;
    await model.removeFolder(id);
    activeFolderId = folder.parentId || null;
    await loadNotes();
    refreshLists();
  }

  mobileBack.addEventListener("click", () => { void backToGrid(); });
  noteFolderSelect.addEventListener("change", () => {
    if (activeId === null) return;
    void saveNote(activeId, { folderId: noteFolderSelect.value || null });
  });

  overlay.addEventListener("click", async (event) => {
    if (event.target !== overlay) return;
    await closeEditor();
    location.hash = "";
  });

  async function onKeydown(event) {
    if (event.key !== "Escape") return;
    if (activeId !== null) { await backToGrid(); return; }
    await closeEditor();
    location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  function onSyncApplied() {
    loadNotes().then(() => {
      if (activeId !== null) refreshFolderPicker(notes.find((note) => note.id === activeId)?.folderId);
      refreshLists();
    }).catch(() => {});
  }
  window.addEventListener("samuelos-sync-applied", onSyncApplied);

  loadNotes().then(() => { setLayout(); refreshLists(); });

  return function unmount() {
    document.removeEventListener("keydown", onKeydown);
    window.removeEventListener("samuelos-sync-applied", onSyncApplied);
    if (editorHandle) {
      const editor = editorHandle;
      editorHandle = null;
      void editor.flush();
      editor.destroy();
    }
  };
}
