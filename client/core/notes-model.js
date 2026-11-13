//
// A note: a title and a markdown body, nothing else -- no folders, no tags,
// no linking between notes, flat, per Samuel's call when this was scoped.
// Store-backed but DOM-free, the same split every other *-model.js in this
// app uses.
//
// Deliberately NO blocking validation, unlike habits/tasks/events/reminders:
// a note is freeform, and a blank title or blank body is a normal state, not
// a mistake to reject.

function toRecord(row) {
  // updatedAt included deliberately, unlike sibling *-model.js files --
  // the grid and sidebar both sort by recency, which needs it.
  return { id: row.id, updatedAt: row.updated_at, ...row.body };
}

function normalise(fields) {
  return {
    title: typeof fields.title === "string" ? fields.title : "",
    text: typeof fields.text === "string" ? fields.text : "",
    // Fold state is note data, not a DOM convenience: it must survive an app
    // close and sync like the rest of the note. Only string keys are kept so
    // a damaged/imported record cannot inject arbitrary values into the UI.
    foldedHeadings: Array.isArray(fields.foldedHeadings)
      ? [...new Set(fields.foldedHeadings.filter((key) => typeof key === "string"))]
      : [],
  };
}

export function createNotesModel(store) {
  return {
    async list() {
      return (await store.list("note")).map(toRecord);
    },

    async get(id) {
      const row = await store.get(id);
      return row && row.type === "note" ? toRecord(row) : undefined;
    },

    async add(fields = {}) {
      const body = normalise(fields);
      const id = crypto.randomUUID();
      await store.put("note", id, body);
      return id;
    },

    async update(id, fields) {
      const existing = await store.get(id);
      if (!existing || existing.type !== "note") return undefined;
      const body = normalise({ ...existing.body, ...fields });
      await store.put("note", id, body);
      return id;
    },

    remove: (id) => store.remove(id),
  };
}
