// Drag-and-drop for to-dos, habits, finances and the wishlist.
//
// Built on POINTER EVENTS, not HTML5 drag-and-drop, which has no touch
// implementation at all -- on a phone the row appears to lift (that is the
// browser's own text-selection drag) and dropping does nothing.
//
// Bugs earlier versions shipped, all found by using the app rather than by a
// test, and all easy to reintroduce:
//
//   1. NESTED CONTAINERS. the Tasks card (removed 2026-12-15) nested sortables three deep (project-groups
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
//   4. AN EMPTY LIST HAD NO HIT AREA. A `ul` with no children and no padding
//      is zero pixels tall, so elementFromPoint over an empty project found
//      the label beneath it and never the list -- there was no way to drop
//      the first task into a new project. Containers now carry a placeholder
//      child (data-dnd-placeholder) that gives an empty list real height;
//      rowsOf ignores it, and insertions go BEFORE it so a dropped row lands
//      above the "drop a task here" box rather than under it.
//
//   5. THE ROW DID NOT FOLLOW THE FINGER. It stayed in the list and jumped a
//      slot at a time, which is the snapping that made dragging feel broken
//      even where it worked. The row is now translated to stay under the
//      pointer and the rows it displaces slide out of its way (FLIP).
//      Nothing about the drop logic changed: the DOM still reorders live, and
//      the transform is re-based against the row's new layout position after
//      every move, so the row cannot drift out from under the finger.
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
// How long a displaced row takes to slide to its new place, and how long the
// dragged row takes to settle into its slot on release. Short enough to keep
// up with a fast reshuffle, long enough to read as movement.
const SHIFT_MS = 170;
const SETTLE_MS = 130;
// Auto-scroll: how close to a scrollable edge the pointer has to get, and how
// far it then moves per frame. Without this a phone can only ever drop onto
// what happened to be on screen when the drag started.
const EDGE_PX = 64;
const SCROLL_PX = 12;

// container element -> its handlers. A WeakMap so a re-rendered container is
// collected rather than leaked.
const registry = new WeakMap();

let active = null;

// Does the dragged row, held at x/y, belong before the row in `box`? A plain
// list only looks at height. In a grid of tiles, rows that share a line are
// ordered left to right.
export function dropsBefore(box, x, y, isGrid) {
  if (!isGrid) return y < box.top + box.height / 2;
  return y < box.top || (y < box.top + box.height && x < box.left + box.width / 2);
}

function isTileGrid(rows) {
  return rows.some((row, i) => i > 0 && row.offsetTop === rows[i - 1].offsetTop);
}

export function neighboursInList(ids, movedId) {
  const index = ids.indexOf(movedId);
  if (index === -1) return { beforeId: null, afterId: null };
  return { beforeId: ids[index - 1] ?? null, afterId: ids[index + 1] ?? null };
}

function rowsOf(container) {
  return [...container.children].filter((el) => el.dataset && el.dataset.id);
}

function placeholderOf(container) {
  for (const el of container.children) {
    if (el.dataset && el.dataset.dndPlaceholder !== undefined) return el;
  }
  return null;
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

// ---------------------------------------------------------------------------
// Motion
// ---------------------------------------------------------------------------

// Keep the dragged row under the pointer. The row stays in the document flow,
// so its layout position changes every time the DOM reorders around it; the
// translation is therefore recomputed from the live rect rather than
// accumulated, which is what stops it drifting after a re-parent.
function follow(x, y) {
  const { row } = active;
  const rect = row.getBoundingClientRect(); // includes the current transform
  const layoutX = rect.left - active.tx;
  const layoutY = rect.top - active.ty;
  active.tx = x - active.grabX - layoutX;
  active.ty = y - active.grabY - layoutY;
  row.style.transform = `translate3d(${active.tx}px, ${active.ty}px, 0)`;
}

// FLIP: measure every other row, let `mutate` move things, then animate each
// row from where it was to where it now is. Web Animations rather than a CSS
// transition, so nothing competes with the dragged row's own transform and no
// class has to be cleaned up afterwards.
function animateShift(mutate) {
  const nodes = [];
  for (const container of document.querySelectorAll("[data-dnd-group]")) {
    for (const el of rowsOf(container)) if (el !== active.row) nodes.push(el);
  }
  const before = nodes.map((n) => n.getBoundingClientRect());

  for (const node of nodes) node.getAnimations?.().filter(a => a.id === "row-shift").forEach(a => a.cancel());
  mutate();

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (typeof node.animate !== "function") continue;
    const after = node.getBoundingClientRect();
    const dx = before[i].left - after.left;
    const dy = before[i].top - after.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    node.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }],
      { id: "row-shift", duration: SHIFT_MS, easing: "cubic-bezier(0.2, 0, 0, 1)" },
    );
  }
}

// The nearest ancestor that can actually scroll. On a phone .card-body is
// overflow-y: visible and the window scrolls instead, so both are handled.
function scrollableAncestor(el) {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if ((overflow === "auto" || overflow === "scroll")
      && node.scrollHeight > node.clientHeight + 1) return node;
  }
  return null;
}

// Returns true if anything moved, so the caller knows to re-evaluate the drop
// position against the new layout.
function autoScroll(y) {
  const box = active.scroller;
  if (box) {
    const rect = box.getBoundingClientRect();
    const up = y < rect.top + EDGE_PX && box.scrollTop > 0;
    const down = y > rect.bottom - EDGE_PX
      && box.scrollTop < box.scrollHeight - box.clientHeight - 1;
    if (up || down) {
      box.scrollTop += up ? -SCROLL_PX : SCROLL_PX;
      return true;
    }
  }
  const max = document.documentElement.scrollHeight - window.innerHeight;
  if (y < EDGE_PX && window.scrollY > 0) {
    window.scrollBy(0, -SCROLL_PX);
    return true;
  }
  if (y > window.innerHeight - EDGE_PX && window.scrollY < max - 1) {
    window.scrollBy(0, SCROLL_PX);
    return true;
  }
  return false;
}

function frame() {
  if (!active || !active.started) return;
  if (autoScroll(active.lastY)) updateDrag(active.lastX, active.lastY);
  active.raf = requestAnimationFrame(frame);
}

// ---------------------------------------------------------------------------
// Gesture
// ---------------------------------------------------------------------------

function teardown() {
  document.removeEventListener("pointermove", onPointerMove);
  document.removeEventListener("pointerup", onPointerUp);
  document.removeEventListener("pointercancel", onPointerCancel);
  document.removeEventListener("touchmove", blockScroll);
}

function stopDrag(commit) {
  if (!active) return;
  if (active.refused) commit = false;
  const {
    row, originContainer, originNextSibling, pointerId, started, nestTarget,
  } = active;

  clearTimeout(active.timer);
  if (active.raf) cancelAnimationFrame(active.raf);
  teardown();
  try { row.releasePointerCapture(pointerId); } catch { /* never captured */ }
  clearNestTarget();
  row.classList.remove("dragging");
  document.body.classList.remove("dnd-active");

  active = null;
  if (!started) return;
  // A dragged note card is also a keyboard-accessible clickable surface. The
  // click synthesized after pointerup must not immediately open the note.
  row.dataset.dndSuppressClick = "true";
  setTimeout(() => { delete row.dataset.dndSuppressClick; }, 50);

  // Start at the actual painted position, even when cancelling across slots.
  const from = row.getBoundingClientRect();
  row.style.transform = "";
  if (!commit) originContainer.insertBefore(row, originNextSibling);
  const to = row.getBoundingClientRect();
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  if ((dx || dy) && typeof row.animate === "function") {
    row.animate(
      [{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: "none" }],
      { duration: SETTLE_MS, easing: "cubic-bezier(0.2, 0.75, 0.25, 1)" },
    );
  }
  if (!commit) return;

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

  const rect = active.row.getBoundingClientRect();
  // Measured from where the finger actually is, not from pointerdown: a mouse
  // drag only starts after 4px of movement, and grabbing at the press point
  // would jerk the row by that much on the first frame.
  active.grabX = active.lastX - rect.left;
  active.grabY = active.lastY - rect.top;
  active.scroller = scrollableAncestor(active.row);

  // Capture BEFORE .dragging lands, because .dragging sets
  // pointer-events: none and a browser that consults hit-testing when
  // granting capture would refuse it.
  try { active.row.setPointerCapture(active.pointerId); } catch { /* not capturable */ }
  active.row.classList.add("dragging");
  document.body.classList.add("dnd-active");

  follow(active.lastX, active.lastY);
  active.raf = requestAnimationFrame(frame);
}

// Everything that depends on where the pointer is: the row's own position,
// whether it is hovering a nest target, and which slot it currently occupies.
// Called from pointermove AND from the auto-scroll frame loop, because
// holding still at the edge of the screen has to keep working.
function updateDrag(x, y) {
  const { row, group } = active;
  follow(x, y);

  // Hovering the middle of another row nests into it, if that row's list
  // accepts nesting.
  // A row marked data-dnd-local only moves within the list it started in
  // (the To-do card's recurring tasks, which are not task records).
  const local = row.dataset.dndLocal !== undefined;
  const over = rowAt(x, y, group);
  if (over && over !== row && !row.contains(over) && !(local && over.parentElement !== active.originContainer)) {
    const box = over.getBoundingClientRect();
    const ratio = (y - box.top) / box.height;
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

  const target = containerAt(x, y, group);
  if (!target || target === row) return;
  if (row.contains(target)) return; // never drop a row inside itself
  // Off its own list it goes back to where it started, and letting go there
  // cancels the drag rather than leaving it wherever the pointer exited.
  active.refused = local && target !== active.originContainer;
  if (active.refused) {
    if (row.parentElement !== active.originContainer || row.nextSibling !== active.originNextSibling) {
      active.originContainer.insertBefore(row, active.originNextSibling);
    }
    return;
  }

  const handlers = registry.get(target);
  if (!handlers) return;
  if (target !== row.parentElement && !handlers.onDropInto) return;
  // Notes uses drag solely to file a note, not to create a misleading manual
  // sort order. Leave its cards in place unless the pointer reaches a real
  // destination folder.
  if (target === row.parentElement && !handlers.onReorder) return;

  let reference = null;
  const candidates = rowsOf(target);
  const isGrid = isTileGrid(candidates);
  for (const candidate of candidates) {
    if (candidate === row) continue;
    const box = candidate.getBoundingClientRect();
    if (dropsBefore(box, x, y, isGrid)) { reference = candidate; break; }
  }
  // No reference means the end of the list -- but before the placeholder, so
  // a row dropped into an empty project lands above its "drop a task here"
  // box instead of stranded underneath it. insertBefore(row, null) appends.
  if (!reference) reference = placeholderOf(target);
  if (reference === row) return;
  // Already exactly there. Without this the FLIP would re-run every frame.
  if (row.parentElement === target && row.nextSibling === reference) return;

  animateShift(() => target.insertBefore(row, reference));
  follow(x, y); // the row's own slot moved too; stay under the finger
}

function onPointerMove(event) {
  if (!active) return;
  active.lastX = event.clientX;
  active.lastY = event.clientY;

  if (!active.started) {
    const moved = Math.hypot(event.clientX - active.startX, event.clientY - active.startY);
    if (active.pointerType === "touch") {
      // Movement before the long press elapsed is a scroll, not a drag.
      if (moved > MOVE_THRESHOLD_PX) stopDrag(false);
      return;
    }
    if (moved > MOVE_THRESHOLD_PX) beginDrag();
    return;
  }

  updateDrag(event.clientX, event.clientY);
}

function onPointerUp() { stopDrag(true); }
function onPointerCancel() { stopDrag(false); }

export function makeSortable(container, handlers) {
  container.dataset.dndGroup = handlers.group;
  registry.set(container, handlers);

  for (const row of rowsOf(container)) {
    if (handlers.dragButtons) {
      // The click that follows a drop must not press the button just dragged.
      row.addEventListener("click", (event) => {
        if (row.dataset.dndSuppressClick) event.stopPropagation();
      }, true);
    }
    row.addEventListener("pointerdown", (event) => {
      // Never hijack a real control -- without this, pressing a checkbox or
      // opening the row menu would start a drag.
      // A list whose whole row is one button opts in with dragButtons.
      if (event.target.closest(handlers.dragButtons
        ? "input, textarea, select, a, form" : "button, input, textarea, select, a, form")) return;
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
        lastX: event.clientX,
        lastY: event.clientY,
        grabX: 0,
        grabY: 0,
        tx: 0,
        ty: 0,
        scroller: null,
        raf: 0,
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
