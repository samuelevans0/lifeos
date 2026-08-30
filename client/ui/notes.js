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
  closeBtn.addEventListener("click", () => { location.hash = ""; });

  const deleteBtn = el("button", "notes-delete", "Delete");
  deleteBtn.type = "button";
  deleteBtn.addEventListener("click", async () => {
    if (activeId === null) return;
    if (!window.confirm("Delete this note? This can't be undone.")) return;
    const id = activeId;
    await model.remove(id);
    await loadNotes();
    backToGrid();
  });

  const mobileBack = el("button", "notes-mobile-back", "‹ Notes");
  mobileBack.type = "button";

  const toolbar = el("div", "notes-toolbar");
  toolbar.append(mobileBack, deleteBtn, closeBtn);

  const gridMount = el("div", "notes-grid-mount");
  const sidebarMount = el("div", "notes-sidebar-mount");
  const editorMount = el("div", "notes-editor-mount");
  panel.append(toolbar, gridMount, sidebarMount, editorMount);

  let notes = [];
  let activeId = null;
  let editorHandle = null;
  let gridHandle = null;
  let sidebarHandle = null;

  async function loadNotes() {
    notes = await model.list();
  }

  function setLayout() {
    panel.classList.toggle("notes-layout-grid", activeId === null);
    panel.classList.toggle("notes-layout-editor", activeId !== null);
  }

  function refreshLists() {
    if (gridHandle) gridHandle.refresh(notes);
    else gridHandle = mountNotesGrid(gridMount, { notes, onOpen: openNote, onCreate: createNote });

    if (sidebarHandle) sidebarHandle.refresh(notes, activeId);
    else {
      sidebarHandle = mountNotesSidebar(sidebarMount, {
        notes, activeId, onSelect: openNote, onCreate: createNote, onBack: backToGrid,
      });
    }
  }

  async function openNote(id) {
    if (editorHandle) { editorHandle.flush(); editorHandle.destroy(); }
    activeId = id;
    setLayout();
    const note = notes.find((n) => n.id === id) || { id, title: "", text: "" };
    editorHandle = mountNoteEditor(editorMount, {
      title: note.title,
      text: note.text,
      onChange: async ({ title, text }) => {
        await model.update(id, { title, text });
        await loadNotes();
        refreshLists();
      },
    });
    refreshLists();
  }

  async function createNote() {
    const id = await model.add({ title: "", text: "" });
    await loadNotes();
    await openNote(id);
  }

  function backToGrid() {
    if (editorHandle) { editorHandle.flush(); editorHandle.destroy(); editorHandle = null; }
    activeId = null;
    setLayout();
    refreshLists();
  }

  mobileBack.addEventListener("click", backToGrid);

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) location.hash = "";
  });

  function onKeydown(event) {
    if (event.key !== "Escape") return;
    if (activeId !== null) { backToGrid(); return; }
    location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  loadNotes().then(() => { setLayout(); refreshLists(); });

  return function unmount() {
    document.removeEventListener("keydown", onKeydown);
    if (editorHandle) { editorHandle.flush(); editorHandle.destroy(); }
  };
}
