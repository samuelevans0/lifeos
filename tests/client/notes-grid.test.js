import { describe, expect, it } from "vitest";
import { childFolders, notesInFolder } from "../../client/ui/notes-grid.js";

describe("Notes tile navigation", () => {
  const folders = [
    { id: "training", name: "Training", parentId: null },
    { id: "upper", name: "Upper", parentId: "training" },
    { id: "school", name: "School", parentId: null },
  ];
  const notes = [
    { id: "a", folderId: null, updatedAt: 1 },
    { id: "b", folderId: "training", updatedAt: 3 },
    { id: "c", folderId: "upper", updatedAt: 2 },
  ];

  it("shows only the folders inside the opened folder, in name order", () => {
    expect(childFolders(folders, null).map((folder) => folder.id)).toEqual(["school", "training"]);
    expect(childFolders(folders, "training").map((folder) => folder.id)).toEqual(["upper"]);
  });

  it("opens a folder into its own note tiles rather than mixing nested notes in", () => {
    expect(notesInFolder(notes, "training").map((note) => note.id)).toEqual(["b"]);
    expect(notesInFolder(notes, null).map((note) => note.id)).toEqual(["a"]);
  });
});
