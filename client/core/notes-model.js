// Notes remain freeform Markdown, now with lightweight local-first folders.
// Folder records are separate from notes so moving a note is one small synced
// edit and importing an Obsidian tree does not rewrite note content.

const NOTE_TYPE = "note";
const FOLDER_TYPE = "note_folder";

function toRecord(row) {
  return { id: row.id, updatedAt: row.updated_at, ...row.body };
}

function normalise(fields) {
  return {
    title: typeof fields.title === "string" ? fields.title : "",
    text: typeof fields.text === "string" ? fields.text : "",
    folderId: typeof fields.folderId === "string" && fields.folderId ? fields.folderId : null,
    foldedHeadings: Array.isArray(fields.foldedHeadings)
      ? [...new Set(fields.foldedHeadings.filter((key) => typeof key === "string"))]
      : [],
  };
}

function cleanFolderName(name) {
  const value = String(name || "").trim();
  if (!value) throw new Error("Give the folder a name.");
  if (value.length > 80) throw new Error("Folder names can be up to 80 characters.");
  return value;
}

export function createNotesModel(store) {
  async function listFolders() {
    return (await store.list(FOLDER_TYPE))
      .map(toRecord)
      .filter((folder) => !folder.archived)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  return {
    async list() {
      return (await store.list(NOTE_TYPE)).map(toRecord);
    },

    async get(id) {
      const row = await store.get(id);
      return row && row.type === NOTE_TYPE ? toRecord(row) : undefined;
    },

    listFolders,

    async addFolder({ name, parentId = null } = {}) {
      const value = cleanFolderName(name);
      const folders = await listFolders();
      if (parentId && !folders.some((folder) => folder.id === parentId)) throw new Error("That parent folder does not exist.");
      const existing = folders.find((folder) => folder.name.toLocaleLowerCase() === value.toLocaleLowerCase() && folder.parentId === parentId);
      if (existing) return existing.id;
      const id = crypto.randomUUID();
      await store.put(FOLDER_TYPE, id, { name: value, parentId });
      return id;
    },

    async updateFolder(id, { name, parentId } = {}) {
      const row = await store.get(id);
      if (!row || row.type !== FOLDER_TYPE) return undefined;
      const folders = await listFolders();
      const nextParent = parentId === undefined ? row.body.parentId || null : parentId;
      if (nextParent === id || (nextParent && !folders.some((folder) => folder.id === nextParent))) {
        throw new Error("That folder location does not exist.");
      }
      await store.put(FOLDER_TYPE, id, {
        ...row.body,
        name: name === undefined ? row.body.name : cleanFolderName(name),
        parentId: nextParent,
      });
      return id;
    },

    async removeFolder(id) {
      const row = await store.get(id);
      if (!row || row.type !== FOLDER_TYPE) return undefined;
      const parentId = row.body.parentId || null;
      const [notes, folders] = await Promise.all([this.list(), listFolders()]);
      for (const note of notes.filter((note) => note.folderId === id)) {
        await this.update(note.id, { folderId: parentId });
      }
      for (const folder of folders.filter((folder) => folder.parentId === id)) {
        await this.updateFolder(folder.id, { parentId });
      }
      await store.remove(id);
      return id;
    },

    async ensureFolderPath(parts) {
      let parentId = null;
      for (const part of parts || []) {
        if (!String(part).trim()) continue;
        parentId = await this.addFolder({ name: part, parentId });
      }
      return parentId;
    },

    async add(fields = {}) {
      const body = normalise(fields);
      const id = crypto.randomUUID();
      await store.put(NOTE_TYPE, id, body);
      return id;
    },

    async update(id, fields) {
      const existing = await store.get(id);
      if (!existing || existing.type !== NOTE_TYPE) return undefined;
      const body = normalise({ ...existing.body, ...fields });
      await store.put(NOTE_TYPE, id, body);
      return id;
    },

    remove: (id) => store.remove(id),
  };
}
