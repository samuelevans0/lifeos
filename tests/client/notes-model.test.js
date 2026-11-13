import { describe, it, expect, beforeEach, vi } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createNotesModel } from "../../client/core/notes-model.js";

describe("createNotesModel", () => {
  let model;

  beforeEach(async () => {
    indexedDB = new IDBFactory();
    const db = await openDb();
    const store = createStore({ db, deviceId: "dev-a" });
    model = createNotesModel(store);
  });

  it("add() then list() returns the note", async () => {
    await model.add({ title: "First", text: "hello" });
    const notes = await model.list();
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("First");
    expect(notes[0].text).toBe("hello");
    expect(typeof notes[0].updatedAt).toBe("number");
  });

  it("add() defaults title/text to empty strings when omitted", async () => {
    const id = await model.add({});
    const note = await model.get(id);
    expect(note.title).toBe("");
    expect(note.text).toBe("");
    expect(note.foldedHeadings).toEqual([]);
  });

  it("persists folded heading state with the note", async () => {
    const id = await model.add({ title: "Outline", text: "# First", foldedHeadings: ["# First\u00000"] });
    await model.update(id, { foldedHeadings: ["# First\u00000", "# Second\u00000", 3] });
    expect((await model.get(id)).foldedHeadings).toEqual(["# First\u00000", "# Second\u00000"]);
  });

  it("writes notes locally without making a network request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    try {
      const id = await model.add({ title: "Offline", text: "draft" });
      await model.update(id, { text: "saved without a connection", foldedHeadings: ["# Offline\u00000"] });

      expect(await model.get(id)).toMatchObject({
        title: "Offline",
        text: "saved without a connection",
        foldedHeadings: ["# Offline\u00000"],
      });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("get() returns undefined for an id that does not exist", async () => {
    expect(await model.get("not-an-id")).toBeUndefined();
  });

  it("update() merges fields and preserves the rest", async () => {
    const id = await model.add({ title: "Old", text: "body" });
    await model.update(id, { title: "New" });
    const note = await model.get(id);
    expect(note.title).toBe("New");
    expect(note.text).toBe("body");
  });

  it("update() on a missing id returns undefined and creates nothing", async () => {
    const result = await model.update("nope", { title: "x" });
    expect(result).toBeUndefined();
    expect(await model.list()).toHaveLength(0);
  });

  it("remove() tombstones the note so it drops out of list()", async () => {
    const id = await model.add({ title: "gone", text: "" });
    await model.remove(id);
    expect(await model.list()).toHaveLength(0);
    expect(await model.get(id)).toBeUndefined();
  });

  it("list() only returns notes, not other record types", async () => {
    await model.add({ title: "a note", text: "" });
    const db = await openDb();
    const store = createStore({ db, deviceId: "dev-a" });
    await store.put("task", crypto.randomUUID(), { title: "a task" });
    const notes = await model.list();
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("a note");
  });
});
