// Drag-and-drop for tasks, subtasks, projects and habits.
//
// Built on POINTER EVENTS, not HTML5 drag-and-drop, which has no touch
// implementation at all -- on a phone the row appears to lift (that is the
// browser's own text-selection drag) and dropping does nothing.
//
// Three bugs the first pointer version shipped, all found by a whole-branch
// review and all fixed here, because each is easy to reintroduce:
//
//   1. NESTED CONTAINERS. tasks.js nests sortables three deep (project-groups
//      > tasks-list > task-row > subtask-list). A bubble-phase pointerdown on
//      each row meant every ancestor's listener also fired and overwrote the
//      inner one, so the OUTERMOST always won: pressing a task inside a
//      project dragged the whole project. Fixed by stopPropagation on
//      pointerdown -- which the HTML5 version had and the rewrite dropped.
//
//   2. HANDLERS CAME FROM THE ORIGIN CONTAINER while the id passed was the
//      DESTINATION's. A list's handler therefore ran for rows leaving it, not
//      arriving. Fixed by looking handlers up on the container the row landed
//      in, via the registry below -- a container knows what its own id means;
//      the container the row came from does not.
//
//   3. A CANCELLED DRAG LEFT THE ROW WHERE IT WAS DROPPED. Rows are reordered
//      live during the gesture, so aborting has to put the row back --
//      pointercancel is routine on iOS.
//
// The module never touches the store and never computes an order value. It
// reports where a row landed; the caller derives the fractional order
// (client/core/order.js) and persists it.

const LONG_PRESS_MS = 220;
const MOVE_THRESHOLD_PX = 4;
// A drop in the vertical middle of a row means "into this row" (make it a
// subtask) rather than "beside it". The outer bands stay reorder, so nesting
// is deliberate and never happens by accident while shuffling.
const NEST_BAND = 0.34;

// container element -> its handlers. A WeakMap so a re-rendered container is
// collected rather than leaked.
const registry = new WeakMap();

let active = null;

export function neighboursInList(ids, movedId) {
  const index = ids.indexOf(movedId);
  if (index === -1) return { beforeId: null, afterId: null };
  return { beforeId: ids[index - 1] ?? null, afterId: ids[index + 1] ?? null };
}

function rowsOf(container) {
  return [...container.children].filter((el) => el.dataset && el.dataset.id);
}

function containerAt(x, y, group) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  return el.closest(`[data-dnd-group="${group}"]`);
}

function rowAt(x, y, group) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const row = el.closest("[data-id]");
  if (!row || !row.parentElement) return null;
  return row.parentElement.dataset.dndGroup === group ? row : null;
}

function clearNestTarget() {
  if (!active || !active.nestTarget) return;
  active.nestTarget.classList.remove("nest-target");
  active.nestTarget = null;
}

function teardown() {
  document.removeEventListener("pointermove", onPointerMove);
  document.removeEventListener("pointerup", onPointerUp);
  document.removeEventListener("pointercancel", onPointerCancel);
  document.removeEventListener("touchmove", blockScroll);
}

function stopDrag(commit) {
  if (!active) return;
  const { row, originContainer, originNextSibling, group, pointerId, started, nestTarget } = active;

  clearTimeout(active.timer);
  teardown();
  try { row.releasePointerCapture(pointerId); } catch { /* never captured */ }
  clearNestTarget();
  row.classList.remove("dragging");
  document.body.classList.remove("dnd-active");

  active = null;
  if (!started) return;

  if (!commit) {
    // Put the row back. Rows move in the DOM live, so abandoning a drag
    // without this leaves it visibly in the wrong list with nothing written.
    originContainer.insertBefore(row, originNextSibling);
    return;
  }

  const movedId = row.dataset.id;

  // Dropped ONTO a row: make it that row's child.
  if (nestTarget && nestTarget.dataset.id !== movedId) {
    originContainer.insertBefore(row, originNextSibling); // let the re-render place it
    const handlers = registry.get(nestTarget.parentElement);
    if (handlers && handlers.onNestInto) handlers.onNestInto(movedId, nestTarget.dataset.id);
    return;
  }

  const container = row.parentElement;
  if (!container) return;

  const ids = rowsOf(container).map((r) => r.dataset.id);
  const { beforeId, afterId } = neighboursInList(ids, movedId);

  // Handlers come from the container the row LANDED in, never the one it
  // left -- see note 2 at the top of this file.
  const handlers = registry.get(container);
  if (!handlers) return;

  if (container !== originContainer && handlers.onDropInto) {
    handlers.onDropInto(movedId, beforeId, afterId, container);
    return;
  }
  if (handlers.onReorder) handlers.onReorder(movedId, beforeId, afterId);
}

function blockScroll(event) {
  if (active && active.started) event.preventDefault();
}

function beginDrag() {
  if (!active || active.started) return;
  active.started = true;
  active.row.classList.add("dragging");
  document.body.classList.add("dnd-active");
  try { active.row.setPointerCapture(active.pointerId); } catch { /* not capturable */ }
}

function onPointerMove(event) {
  if (!active) return;

  if (!active.started) {
    const moved = Math.hypot(event.clientX - active.startX, event.clientY - active.startY);
    if (active.pointerType === "touch") {
      // Movement before the long press elapsed is a scroll, not a drag.
      if (moved > MOVE_THRESHOLD_PX) { stopDrag(false); return; }
      return;
    }
    if (moved > MOVE_THRESHOLD_PX) beginDrag();
    if (!active || !active.started) return;
  }

  const { row, group } = active;

  // Hovering the middle of another row nests into it, if that row's list
  // accepts nesting.
  const over = rowAt(event.clientX, event.clientY, group);
  if (over && over !== row && !row.contains(over)) {
    const box = over.getBoundingClientRect();
    const ratio = (event.clientY - box.top) / box.height;
    const handlers = registry.get(over.parentElement);
    if (handlers && handlers.onNestInto && ratio > NEST_BAND && ratio < 1 - NEST_BAND) {
      if (active.nestTarget !== over) {
        clearNestTarget();
        active.nestTarget = over;
        over.classList.add("nest-target");
      }
      return;
    }
  }
  clearNestTarget();

  const target = containerAt(event.clientX, event.clientY, group);
  if (!target || target === row) return;
  if (row.contains(target)) return; // never drop a row inside itself

  const handlers = registry.get(target);
  if (!handlers) return;
  if (target !== row.parentElement && !handlers.onDropInto) return;

  let reference = null;
  for (const candidate of rowsOf(target)) {
    if (candidate === row) continue;
    const box = candidate.getBoundingClientRect();
    if (event.clientY < box.top + box.height / 2) { reference = candidate; break; }
  }
  if (reference) target.insertBefore(row, reference);
  else target.append(row);
}

function onPointerUp() { stopDrag(true); }
function onPointerCancel() { stopDrag(false); }

export function makeSortable(container, handlers) {
  container.dataset.dndGroup = handlers.group;
  registry.set(container, handlers);

  for (const row of rowsOf(container)) {
    row.addEventListener("pointerdown", (event) => {
      // Never hijack a real control -- without this, pressing a checkbox or
      // opening the row menu would start a drag.
      if (event.target.closest("button, input, textarea, select, a, form")) return;
      if (event.button !== undefined && event.button !== 0) return;

      // THE FIX FOR NESTED SORTABLES: the innermost row owns this gesture.
      // Without it every ancestor container's listener also fires and the
      // outermost one wins.
      event.stopPropagation();

      if (active) stopDrag(false);

      active = {
        row,
        group: handlers.group,
        originContainer: container,
        // Captured so a cancelled drag can put the row back exactly.
        originNextSibling: row.nextSibling,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        startX: event.clientX,
        startY: event.clientY,
        started: false,
        nestTarget: null,
        timer: null,
      };

      document.addEventListener("pointermove", onPointerMove);
      document.addEventListener("pointerup", onPointerUp);
      document.addEventListener("pointercancel", onPointerCancel);
      document.addEventListener("touchmove", blockScroll, { passive: false });

      if (event.pointerType === "touch") active.timer = setTimeout(beginDrag, LONG_PRESS_MS);
    });
  }
}
