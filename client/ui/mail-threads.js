// The thread list for whichever folder is selected. Each row: a selection
// checkbox, the sender (plain, always readable) with the subject dimmer
// beside it, a relative time, and -- on hover -- quick actions (mark
// unread, move to folder, delete), matching what Samuel asked for after
// using the Gmail-style list convention as the reference point. Selecting
// one or more rows swaps the folder header for a bulk action bar, same
// shape as Gmail's own multi-select toolbar.

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

const MOBILE_MEDIA = "(max-width: 640px)";
const AVATAR_TONE_COUNT = 5;

function isMobileViewport() {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_MEDIA).matches;
}

function avatarTone(value) {
  let hash = 0;
  for (const char of String(value || "Unknown")) hash = ((hash * 31) + char.charCodeAt(0)) >>> 0;
  return hash % AVATAR_TONE_COUNT;
}

function avatarLabel(sender, outbound) {
  if (outbound) return "↗";
  const first = String(sender || "Unknown").trim().match(/[\p{L}\p{N}]/u)?.[0];
  return first ? first.toLocaleUpperCase() : "?";
}

// Shared by every row's Move button and the bulk toolbar's Move button --
// only one can be open at a time, so it lives outside mountThreadList's
// per-row closures rather than being rebuilt per row.
let openMoveMenu = null;
function closeMoveMenu() {
  if (openMoveMenu) { openMoveMenu.remove(); openMoveMenu = null; }
}
// Registered lazily, not at module load: some test/build contexts import
// this module without a DOM present (see mail-folders.test.js, which
// imports mail.js -> this file purely to exercise mountMail's export
// shape).
if (typeof document !== "undefined") {
  document.addEventListener("click", (event) => {
    if (openMoveMenu && !openMoveMenu.contains(event.target)) closeMoveMenu();
  });
}

async function showMoveMenu({ fetchImpl, anchorEl, container, onPick }) {
  closeMoveMenu();
  const { folders } = await fetchJson(fetchImpl, "/api/mail/folders");
  const menu = document.createElement("div");
  menu.className = "ml-move-menu";
  for (const folder of folders) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "ml-move-menu-item";
    item.textContent = folder.name;
    item.addEventListener("click", (event) => {
      event.stopPropagation();
      closeMoveMenu();
      onPick(folder.id);
    });
    menu.append(item);
  }
  container.append(menu);
  const anchorRect = anchorEl.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  menu.style.top = `${anchorRect.bottom - containerRect.top + 4}px`;
  menu.style.right = `${containerRect.right - anchorRect.right}px`;
  openMoveMenu = menu;
}

export function mountThreadList(el, { fetchImpl = fetch, folderId, onOpenThread }) {
  el.textContent = "";
  // el already carries "ml-list-pane" from client/ui/mail.js, which a
  // CSS rule keys off to hide it while a thread or compose is open --
  // adding to classList, never replacing it, keeps that intact.
  el.classList.add("ml-list-pane-inner");

  const toolbar = document.createElement("div");
  toolbar.className = "ml-list-toolbar";
  const selectAll = document.createElement("input");
  selectAll.type = "checkbox";
  selectAll.className = "ml-thread-check";
  selectAll.title = "Select all";
  const bulkActions = document.createElement("div");
  bulkActions.className = "ml-list-bulk-actions";
  bulkActions.hidden = true;
  const bulkCount = document.createElement("span");
  bulkCount.className = "ml-list-bulk-count";
  const bulkUnread = document.createElement("button");
  bulkUnread.type = "button";
  bulkUnread.className = "ml-icon-btn";
  bulkUnread.title = "Mark unread";
  bulkUnread.textContent = "✉";
  const bulkMove = document.createElement("button");
  bulkMove.type = "button";
  bulkMove.className = "ml-icon-btn";
  bulkMove.title = "Move to folder";
  bulkMove.textContent = "📁";
  const bulkDelete = document.createElement("button");
  bulkDelete.type = "button";
  bulkDelete.className = "ml-icon-btn ml-icon-btn-danger";
  bulkDelete.title = "Delete";
  bulkDelete.textContent = "🗑";
  bulkActions.append(bulkCount, bulkUnread, bulkMove, bulkDelete);
  toolbar.append(selectAll, bulkActions);

  const list = document.createElement("div");
  list.className = "ml-thread-list";
  el.append(toolbar, list);

  const selected = new Set();
  const mobile = isMobileViewport();
  let suppressClickUntil = 0;
  let swipe = null;
  let openSwipeRow = null;

  function paintToolbar() {
    bulkActions.hidden = selected.size === 0;
    if (mobile) toolbar.classList.toggle("ml-list-toolbar-active", selected.size > 0);
    bulkCount.textContent = `${selected.size} selected`;
    selectAll.checked = selected.size > 0 && selected.size === list.querySelectorAll(".ml-thread-row").length;
    selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
    if (mobile) {
      for (const row of list.querySelectorAll(".ml-thread-row")) {
        const isSelected = selected.has(row.dataset.id);
        row.classList.toggle("ml-thread-row-selected", isSelected);
        const avatar = row.querySelector(".ml-thread-avatar");
        if (avatar) {
          avatar.classList.toggle("ml-thread-avatar-selected", isSelected);
          avatar.setAttribute("aria-pressed", String(isSelected));
          avatar.textContent = isSelected ? "✓" : avatar.dataset.label;
        }
      }
    }
  }

  function onClick(event) {
    if (mobile && Date.now() < suppressClickUntil) {
      event.preventDefault();
      return;
    }

    const swipeAction = event.target.closest("[data-swipe-action]");
    if (swipeAction) {
      event.stopPropagation();
      const row = swipeAction.closest(".ml-thread-row");
      if (row?.dataset.id) runSwipeAction(row, row.dataset.id, swipeAction.dataset.swipeAction);
      return;
    }

    const row = event.target.closest(".ml-thread-row");
    if (mobile && row && row === openSwipeRow) {
      resetSwipe(row);
      return;
    }

    const avatar = event.target.closest(".ml-thread-avatar");
    if (mobile && avatar?.dataset.id) {
      event.stopPropagation();
      const id = avatar.dataset.id;
      if (selected.has(id)) selected.delete(id); else selected.add(id);
      const box = list.querySelector(`.ml-thread-check[data-id="${CSS.escape(id)}"]`);
      if (box) box.checked = selected.has(id);
      paintToolbar();
      return;
    }

    const openBtn = event.target.closest(".ml-thread-open");
    if (openBtn && openBtn.dataset.id) { onOpenThread(openBtn.dataset.id); return; }

    const actionBtn = event.target.closest("[data-action]");
    if (actionBtn) {
      event.stopPropagation();
      const id = actionBtn.dataset.id;
      const action = actionBtn.dataset.action;
      if (action === "delete") {
        fetchJson(fetchImpl, `/api/mail/threads/${id}`, { method: "DELETE" }).then(refresh).catch((err) => console.error("delete failed:", err));
      } else if (action === "restore") {
        fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
          method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId: "inbox" }),
        }).then(refresh).catch((err) => console.error("restore failed:", err));
      } else if (action === "unread") {
        fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
          method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ unread: true }),
        }).then(refresh).catch((err) => console.error("mark unread failed:", err));
      } else if (action === "move") {
        showMoveMenu({
          fetchImpl, anchorEl: actionBtn, container: el,
          onPick: (folderId) => {
            fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
              method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId }),
            }).then(refresh).catch((err) => console.error("move failed:", err));
          },
        });
      }
    }
  }
  list.addEventListener("click", onClick);

  function onCheckChange(event) {
    const box = event.target.closest(".ml-thread-check");
    if (!box || !box.dataset.id) return;
    if (box.checked) selected.add(box.dataset.id); else selected.delete(box.dataset.id);
    paintToolbar();
  }
  list.addEventListener("change", onCheckChange);

  selectAll.addEventListener("change", () => {
    const rows = list.querySelectorAll(".ml-thread-row");
    selected.clear();
    if (selectAll.checked) {
      for (const row of rows) selected.add(row.dataset.id);
    }
    for (const box of list.querySelectorAll(".ml-thread-check")) box.checked = selected.has(box.dataset.id);
    paintToolbar();
  });

  async function bulkRun(fn) {
    const ids = [...selected];
    if (!ids.length) return;
    try {
      await Promise.all(ids.map(fn));
      selected.clear();
      await refresh();
    } catch (err) {
      console.error("bulk action failed:", err);
    }
  }
  bulkDelete.addEventListener("click", () =>
    bulkRun((id) => fetchJson(fetchImpl, `/api/mail/threads/${id}`, { method: "DELETE" })));
  bulkUnread.addEventListener("click", () =>
    bulkRun((id) => fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ unread: true }),
    })));
  bulkMove.addEventListener("click", () => {
    showMoveMenu({
      fetchImpl, anchorEl: bulkMove, container: el,
      onPick: (folderId) => bulkRun((id) => fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ folderId }),
      })),
    });
  });

  function resetSwipe(row) {
    if (!row) return;
    row.style.removeProperty("--ml-swipe-x");
    row.classList.remove("ml-thread-row-swiping-left", "ml-thread-row-swiping-right", "ml-thread-row-committing");
    if (row === openSwipeRow) openSwipeRow = null;
  }

  function setSwipePosition(row, dx) {
    row.style.setProperty("--ml-swipe-x", `${dx}px`);
    row.classList.toggle("ml-thread-row-swiping-right", dx > 0);
    row.classList.toggle("ml-thread-row-swiping-left", dx < 0);
  }

  async function runSwipeAction(row, id, action) {
    try {
      if (action === "delete") {
        await fetchJson(fetchImpl, `/api/mail/threads/${id}`, { method: "DELETE" });
      } else if (action === "restore") {
        await fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ folderId: "inbox" }),
        });
      } else {
        await fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ folderId: "archive" }),
        });
      }
      selected.delete(id);
      await refresh();
    } catch (err) {
      console.error(`${action} swipe failed:`, err);
      resetSwipe(row);
    }
  }

  function onTouchStart(event) {
    if (!mobile || event.touches.length !== 1) return;
    if (event.target.closest(".ml-thread-avatar, .ml-thread-check, .ml-thread-hover-actions, [data-swipe-action]")) return;
    const row = event.target.closest(".ml-thread-row");
    if (!row) return;
    if (openSwipeRow && openSwipeRow !== row) resetSwipe(openSwipeRow);
    const touch = event.touches[0];
    swipe = {
      row,
      id: row.dataset.id,
      touchId: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      startDx: Number.parseFloat(row.style.getPropertyValue("--ml-swipe-x")) || 0,
      dx: Number.parseFloat(row.style.getPropertyValue("--ml-swipe-x")) || 0,
      dragging: false,
      cancelled: false,
    };
  }

  function onTouchMove(event) {
    if (!swipe || swipe.cancelled) return;
    const touch = [...event.touches].find((item) => item.identifier === swipe.touchId);
    if (!touch) return;
    const rawX = touch.clientX - swipe.startX;
    const rawY = touch.clientY - swipe.startY;
    if (!swipe.dragging) {
      if (Math.max(Math.abs(rawX), Math.abs(rawY)) < 10) return;
      if (Math.abs(rawY) >= Math.abs(rawX)) {
        swipe.cancelled = true;
        return;
      }
      swipe.dragging = true;
    }

    event.preventDefault();
    const limit = Math.min(132, swipe.row.clientWidth * 0.42);
    const totalX = swipe.startDx + rawX;
    const overshoot = Math.max(0, Math.abs(totalX) - limit);
    swipe.dx = Math.sign(totalX) * Math.min(Math.abs(totalX), limit + overshoot * 0.16, limit + 18);
    setSwipePosition(swipe.row, swipe.dx);
  }

  function finishSwipe(event) {
    if (!swipe) return;
    const current = swipe;
    swipe = null;
    if (!current.dragging || current.cancelled) {
      resetSwipe(current.row);
      return;
    }
    if (event.cancelable) event.preventDefault();
    suppressClickUntil = Date.now() + 450;
    const threshold = Math.min(56, current.row.clientWidth * 0.16);
    if (Math.abs(current.dx) < threshold) {
      resetSwipe(current.row);
      return;
    }
    if (openSwipeRow && openSwipeRow !== current.row) resetSwipe(openSwipeRow);
    const reveal = Math.min(132, current.row.clientWidth * 0.42);
    setSwipePosition(current.row, Math.sign(current.dx) * reveal);
    openSwipeRow = current.row;
  }

  function cancelSwipe() {
    if (!swipe) return;
    resetSwipe(swipe.row);
    swipe = null;
  }

  if (mobile) {
    list.addEventListener("touchstart", onTouchStart, { passive: true });
    list.addEventListener("touchmove", onTouchMove, { passive: false });
    list.addEventListener("touchend", finishSwipe, { passive: false });
    list.addEventListener("touchcancel", cancelSwipe, { passive: true });
  }

  function renderRow(thread) {
    const row = document.createElement("div");
    row.className = thread.unreadCount > 0 ? "ml-thread-row ml-thread-row-unread" : "ml-thread-row";
    row.dataset.id = thread.id;

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "ml-thread-check";
    check.dataset.id = thread.id;
    check.checked = selected.has(thread.id);
    check.addEventListener("click", (event) => event.stopPropagation());

    const open = document.createElement("button");
    open.type = "button";
    open.className = "ml-thread-open";
    open.dataset.id = thread.id;
    const sender = document.createElement("span");
    sender.className = "ml-thread-sender";
    sender.textContent = thread.sender || "Unknown";
    const subject = document.createElement("span");
    subject.className = "ml-thread-subject";
    subject.textContent = thread.subject || "(no subject)";
    open.append(sender, subject);

    const time = document.createElement("span");
    time.className = "ml-thread-time";
    time.textContent = relativeTime(thread.lastMessageAt * 1000);

    const hover = document.createElement("div");
    hover.className = "ml-thread-hover-actions";
    const unreadBtn = document.createElement("button");
    unreadBtn.type = "button";
    unreadBtn.className = "ml-icon-btn";
    unreadBtn.title = "Mark unread";
    unreadBtn.setAttribute("aria-label", "Mark unread");
    unreadBtn.textContent = "✉";
    unreadBtn.dataset.action = "unread";
    unreadBtn.dataset.id = thread.id;
    const moveBtn = document.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "ml-icon-btn";
    moveBtn.title = "Move to folder";
    moveBtn.setAttribute("aria-label", "Move to folder");
    moveBtn.textContent = "📁";
    moveBtn.dataset.action = "move";
    moveBtn.dataset.id = thread.id;
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    const inTrash = folderId === "trash";
    deleteBtn.className = inTrash ? "ml-icon-btn" : "ml-icon-btn ml-icon-btn-danger";
    deleteBtn.title = inTrash ? "Restore to Inbox" : "Move to Trash";
    deleteBtn.setAttribute("aria-label", deleteBtn.title);
    deleteBtn.textContent = inTrash ? "↩" : "🗑";
    deleteBtn.dataset.action = inTrash ? "restore" : "delete";
    deleteBtn.dataset.id = thread.id;
    hover.append(unreadBtn, moveBtn, deleteBtn);

    if (mobile) {
      const reveal = document.createElement("div");
      reveal.className = "ml-thread-swipe-reveal";
      const archiveReveal = document.createElement("button");
      archiveReveal.type = "button";
      archiveReveal.className = "ml-btn ml-btn-primary ml-thread-swipe-archive";
      archiveReveal.textContent = "Archive";
      archiveReveal.dataset.swipeAction = "archive";
      const deleteReveal = document.createElement("button");
      deleteReveal.type = "button";
      deleteReveal.className = inTrash ? "ml-btn ml-thread-swipe-delete" : "ml-btn ml-btn-danger ml-thread-swipe-delete";
      deleteReveal.textContent = inTrash ? "Restore" : "Trash";
      deleteReveal.dataset.swipeAction = inTrash ? "restore" : "delete";
      reveal.append(archiveReveal, deleteReveal);

      const content = document.createElement("div");
      content.className = "ml-thread-row-content";
      const avatar = document.createElement("button");
      avatar.type = "button";
      avatar.className = `ml-thread-avatar ml-thread-avatar-tone-${avatarTone(thread.sender)}`;
      avatar.dataset.id = thread.id;
      avatar.dataset.label = avatarLabel(thread.sender, folderId === "sent");
      avatar.textContent = avatar.dataset.label;
      avatar.setAttribute("aria-label", `Select ${thread.sender || "unknown sender"}`);
      avatar.setAttribute("aria-pressed", "false");
      content.append(check, avatar, open, time, hover);
      row.append(reveal, content);
    } else {
      row.append(check, open, time, hover);
    }
    return row;
  }

  async function refresh() {
    const { threads } = await fetchJson(fetchImpl, `/api/mail/threads?folder_id=${encodeURIComponent(folderId)}`);
    list.textContent = "";
    openSwipeRow = null;
    selected.clear();
    paintToolbar();
    if (threads.length === 0) {
      const empty = document.createElement("p");
      empty.className = "ml-note";
      empty.textContent = "Nothing here.";
      list.append(empty);
      return;
    }
    for (const thread of threads) list.append(renderRow(thread));
  }

  refresh().catch((err) => {
    console.error("thread list failed to load:", err);
    const error = document.createElement("p");
    error.className = "ml-note ml-note-bad";
    error.textContent = "Couldn't load this folder.";
    list.replaceChildren(error);
  });

  return {
    refresh,
    destroy() {
      list.removeEventListener("click", onClick);
      list.removeEventListener("change", onCheckChange);
      if (mobile) {
        list.removeEventListener("touchstart", onTouchStart);
        list.removeEventListener("touchmove", onTouchMove);
        list.removeEventListener("touchend", finishSwipe);
        list.removeEventListener("touchcancel", cancelSwipe);
      }
      closeMoveMenu();
    },
  };
}
export function relativeTime(atMs, nowMs = Date.now()) {
  const diffSec = Math.floor((nowMs - atMs) / 1000);
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}
