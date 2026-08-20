// Drag-and-drop for tasks, subtasks, projects and habits.
//
// Built on POINTER EVENTS, not HTML5 drag-and-drop. HTML5 dnd has no touch
// implementation at all: on a phone the row appears to lift (that is the
// browser's own text-selection drag) and dropping does nothing, which is
// exactly what shipping the HTML5 version produced on the owner's iPhone --
// his primary device. Pointer events give one code path for mouse and touch.
//
// Two things make touch different from mouse and both are handled below:
//
//   1. A drag must not start on a plain swipe, or the list becomes
//      impossible to scroll. Touch therefore requires a LONG PRESS; mouse
//      starts after a few pixels of movement, so a click still clicks.
//   2. Once a touch drag is running, the page will happily scroll underneath
//      it unless touchmove is preventDefault-ed. touch-action alone cannot
//      do this, because it has to be set before the gesture begins and would
//      kill scrolling outright.
//
// The module still never touches the store and never computes an order
// value: it reorders the DOM live for feedback, then reports the row's final
// neighbours. The caller derives the fractional order
// (client/core/order.js) and persists it.

const LONG_PRESS_MS = 220;
const MOUSE_THRESHOLD_PX = 4;

// Only one drag can be in flight, so this is module state rather than a
// closure per row.
let active = null;

// Given a list's ids and the moved row's id, the rows either side of it.
// Pure, and the only decision in this module worth pinning with a test.
export function neighboursInList(ids, movedId) {
  const index = ids.indexOf(movedId);
  if (index === -1) return { beforeId: null, afterId: null };
  return {
    beforeId: ids[index - 1] ?? null,
    afterId: ids[index + 1] ?? null,
  };
}

function rowsOf(container) {
  return [...container.children].filter((el) => el.dataset && el.dataset.id);
}

// The container under the pointer that will accept this drag, if any.
function acceptingContainerAt(x, y, group) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const container = el.closest(`[data-dnd-group="${group}"]`);
  return container || null;
}

// Where the dragged row belongs among a container's rows, by midpoint.
function insertBefore(container, y, dragged) {
  for (const row of rowsOf(container)) {
    if (row === dragged) continue;
    const box = row.getBoundingClientRect();
    if (y < box.top + box.height / 2) return row;
  }
  return null;
}

function stopDrag(commit) {
  if (!active) return;
  const { row, originContainer, handlers, pointerId } = active;

  document.removeEventListener("pointermove", onPointerMove);
  document.removeEventListener("pointerup", onPointerUp);
  document.removeEventListener("pointercancel", onPointerCancel);
  document.removeEventListener("touchmove", blockScroll);
  clearTimeout(active.timer);
  try { row.releasePointerCapture(pointerId); } catch { /* already released */ }

  row.classList.remove("dragging");
  document.body.classList.remove("dnd-active");

  const container = row.parentElement;
  const started = active.started;
  active = null;

  if (!commit || !started || !container) return;

  const ids = rowsOf(container).map((r) => r.dataset.id);
  const { beforeId, afterId } = neighboursInList(ids, row.dataset.id);

  if (container !== originContainer && handlers.onDropInto) {
    // Moved between lists: the caller files it AND positions it, so the row
    // stays where it was dropped rather than jumping to the end.
    handlers.onDropInto(row.dataset.id, container.dataset.projectId ?? null, beforeId, afterId);
    return;
  }
  handlers.onReorder(row.dataset.id, beforeId, afterId);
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
      // Moving before the long press has elapsed means this is a scroll,
      // not a drag. Give the gesture back to the browser.
      if (moved > MOUSE_THRESHOLD_PX) { stopDrag(false); return; }
    } else if (moved > MOUSE_THRESHOLD_PX) {
      beginDrag();
    }
    if (!active || !active.started) return;
  }

  const { row, handlers } = active;
  const target = acceptingContainerAt(event.clientX, event.clientY, handlers.group);
  if (!target) return;
  // A container that does not accept foreign rows only reorders its own.
  if (target !== row.parentElement && !handlers.onDropInto) return;

  const reference = insertBefore(target, event.clientY, row);
  if (reference) target.insertBefore(row, reference);
  else target.append(row);
}

function onPointerUp() { stopDrag(true); }
function onPointerCancel() { stopDrag(false); }

export function makeSortable(container, { group, onReorder, onDropInto }) {
  container.dataset.dndGroup = group;

  for (const row of rowsOf(container)) {
    row.addEventListener("pointerdown", (event) => {
      // Never hijack a real control. Without this, pressing a checkbox or
      // opening the row menu on touch would start a drag instead.
      if (event.target.closest("button, input, textarea, select, a, form")) return;
      if (event.button !== undefined && event.button !== 0) return;
      if (active) stopDrag(false);

      active = {
        row,
        originContainer: container,
        handlers: { group, onReorder, onDropInto },
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        startX: event.clientX,
        startY: event.clientY,
        started: false,
        timer: null,
      };

      document.addEventListener("pointermove", onPointerMove);
      document.addEventListener("pointerup", onPointerUp);
      document.addEventListener("pointercancel", onPointerCancel);
      // passive:false so preventDefault actually suppresses the scroll.
      document.addEventListener("touchmove", blockScroll, { passive: false });

      if (event.pointerType === "touch") {
        active.timer = setTimeout(beginDrag, LONG_PRESS_MS);
      }
    });
  }
}
