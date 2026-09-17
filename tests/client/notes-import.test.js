import { describe, expect, it } from "vitest";
import { importNoteSources, markdownFromZip, NotesImportError, readNoteSources } from "../../client/core/notes-import.js";

function storedZip(name, text) {
  const encoder = new TextEncoder();
  const fileName = encoder.encode(name);
  const body = encoder.encode(text);
  const local = new Uint8Array(30 + fileName.length + body.length);
  const view = new DataView(local.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(26, fileName.length, true);
  view.setUint32(18, body.length, true);
  view.setUint32(22, body.length, true);
  local.set(fileName, 30); local.set(body, 30 + fileName.length);
  const central = new Uint8Array(46 + fileName.length);
  const centralView = new DataView(central.buffer);
  centralView.setUint32(0, 0x02014b50, true);
  centralView.setUint16(20, 20, true);
  centralView.setUint16(28, fileName.length, true);
  centralView.setUint32(20, body.length, true);
  centralView.setUint32(24, body.length, true);
  central.set(fileName, 46);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, 1, true); endView.setUint16(10, 1, true);
  endView.setUint32(12, central.length, true); endView.setUint32(16, local.length, true);
  const zip = new Uint8Array(local.length + central.length + end.length);
  zip.set(local); zip.set(central, local.length); zip.set(end, local.length + central.length);
  return zip;
}

describe("Notes import", () => {
  it("reads Markdown from a ZIP export and ignores non-note files", async () => {
    await expect(markdownFromZip(storedZip("Vault/Training.md", "# Training"))).resolves.toEqual([
      { name: "Vault/Training.md", text: "# Training" },
    ]);
  });

  it("accepts Obsidian's alternate Markdown extension", async () => {
    const file = { name: "Ideas.markdown", arrayBuffer: async () => new TextEncoder().encode("# Idea").buffer };
    await expect(readNoteSources([file])).resolves.toEqual([{ name: "Ideas.markdown", text: "# Idea" }]);
  });

  it("reads selected Markdown files", async () => {
    const file = { name: "Ideas.md", arrayBuffer: async () => new TextEncoder().encode("# Idea").buffer };
    await expect(readNoteSources([file])).resolves.toEqual([{ name: "Ideas.md", text: "# Idea" }]);
  });

  it("does not accept a non-Markdown selection", async () => {
    const file = { name: "photo.jpg", arrayBuffer: async () => new ArrayBuffer(0) };
    await expect(readNoteSources([file])).rejects.toBeInstanceOf(NotesImportError);
  });

  it("keeps every imported note and makes duplicate names distinct", async () => {
    const added = [];
    const model = { list: async () => [{ title: "Daily" }], add: async (note) => added.push(note) };
    await expect(importNoteSources(model, [
      { name: "Daily.md", text: "one" },
      { name: "Folder/Daily.md", text: "two" },
    ])).resolves.toEqual({ imported: 2, alreadyThere: 0 });
    expect(added).toEqual([{ title: "Daily (2)", text: "one" }, { title: "Daily (3)", text: "two" }]);
  });

  it("preserves a note's folder path when the notes model supports folders", async () => {
    const added = [];
    const paths = [];
    const model = {
      list: async () => [],
      ensureFolderPath: async (parts) => { paths.push(parts); return "folder-1"; },
      add: async (note) => added.push(note),
    };
    await expect(importNoteSources(model, [{ name: "Training/Upper/Rows.md", text: "8 reps" }]))
      .resolves.toEqual({ imported: 1, alreadyThere: 0 });
    expect(paths).toEqual([["Training", "Upper"]]);
    expect(added).toEqual([{ title: "Rows", text: "8 reps", folderId: "folder-1" }]);
  });

  it("lets a larger retry add only notes that did not arrive in the first import", async () => {
    const added = [];
    const model = {
      list: async () => [{ title: "Daily", text: "already here", folderId: "folder-1" }],
      listFolders: async () => [{ id: "folder-1", name: "Journal", parentId: null }],
      ensureFolderPath: async () => "folder-1",
      add: async (note) => added.push(note),
    };
    await expect(importNoteSources(model, [
      { name: "Journal/Daily.md", text: "already here" },
      { name: "Journal/New.md", text: "new note" },
    ])).resolves.toEqual({ imported: 1, alreadyThere: 1 });
    expect(added).toEqual([{ title: "New", text: "new note", folderId: "folder-1" }]);
  });
});
