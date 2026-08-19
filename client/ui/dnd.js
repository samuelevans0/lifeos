// Drag-and-drop wiring, extracted so tasks, subtasks, projects and habits
// share one implementation instead of three near-copies.
//
// The reason it is a module rather than duplicated code: touch support is
// DEFERRED, not cancelled. HTML5 drag-and-drop has no touch equivalent, so
// nothing here works on a phone -- which is a real gap on an app whose owner
// mostly uses one. When the pointer-events rewrite lands it must change THIS
// FILE and nothing else.
//
// This module never touches the store and never computes an order value. It
// reports WHERE a row landed; the caller derives the fractional order
// (client/core/order.js) and persists it. That boundary is what makes the
// decision testable without a DOM.

// Which two rows a dropped row ends up between, excluding itself.
//
// The subtlety: neighbours must be computed against the list WITHOUT the
// moved row. Computing against the original list lets a row become its own
// neighbour, and orderBetween(x, x) then throws on a zero gap.
export function neighboursAfterDrop(ids, movedId, targetIndex) {
  const without = ids.filter((id) => id !== movedId);
  const from = ids.indexOf(movedId);
  // Removing the moved row shifts everything after it left by one, so a
  // target index past the original position has to come back by one.
  const index = from !== -1 && from < targetIndex ? targetIndex - 1 : targetIndex;
  return {
    beforeId: without[index - 1] ?? null,
    afterId: without[index] ?? null,
  };
}

export function makeSortable(container, { group, onReorder, onDropInto }) {
  container.dataset.dndGroup = group;

  for (const row of container.children) {
    row.draggable = true;

    row.addEventListener("dragstart", (event) => {
      event.stopPropagation();
      event.dataTransfer.setData("text/plain", row.dataset.id);
      event.dataTransfer.setData("application/x-dnd-group", group);
      event.dataTransfer.effectAllowed = "move";
      row.classList.add("dragging");
    });

    row.addEventListener("dragend", () => row.classList.remove("dragging"));
  }

  container.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
  });

  container.addEventListener("drop", (event) => {
    event.preventDefault();
    event.stopPropagation();

    const movedId = event.dataTransfer.getData("text/plain");
    const fromGroup = event.dataTransfer.getData("application/x-dnd-group");
    if (!movedId) return;

    // Groups scope what accepts what, so a habit can never land in a project
    // and a subtask can never be dragged out of its parent.
    if (fromGroup !== group) {
      if (onDropInto) onDropInto(movedId, container.dataset.projectId ?? null);
      return;
    }

    const rows = [...container.children];
    const ids = rows.map((r) => r.dataset.id);

    // The first row whose vertical midpoint is below the cursor is the row
    // the dragged one displaces. None means it was dropped past the end.
    const found = rows.findIndex((r) => {
      const box = r.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    const targetIndex = found === -1 ? ids.length : found;

    const { beforeId, afterId } = neighboursAfterDrop(ids, movedId, targetIndex);
    onReorder(movedId, beforeId, afterId);
  });
}
