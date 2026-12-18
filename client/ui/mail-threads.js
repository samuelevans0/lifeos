// The thread list for whichever folder is selected. Each row: a selection
// checkbox, the sender (plain, always readable) with the subject dimmer
// beside it, a relative time, and -- on hover -- quick actions (mark
// unread, move to folder, delete), matching what Samuel asked for after
// using the Gmail-style list convention as the reference point. Selecting
// one or more rows swaps the folder header for a bulk action bar, same
// shape as Gmail's own multi-select toolbar.

import { lineIcon } from "./line-icon.js";

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

// Thin-stroke line icons, not emoji: emoji renders as a different (often
// colour) glyph per OS/browser and reads as a placeholder rather than a
// designed icon. `currentColor` picks up .ml-icon-btn's own text colour, so
// hover/danger states (public/app.css) still work with no icon-specific CSS.
const ICON_SVG = {
  mail: '<path d="M3 5h18v14H3z"/><path d="m3 6 9 7 9-7"/>',
  folder: '<path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  undo: '<path d="M8 7 4 11l4 4"/><path d="M4 11h10a5 5 0 0 1 0 10h-3"/>',
  archive: '<path d="M3 4h18v4H3z"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 13h4"/>',
};

// A text node, not an HTML string. Only ever used for labels that are
// constant in the source; anything the owner or a provider can type goes
// through its own textContent call (see item()).
function labelSpan(text) {
  const span = document.createElement("span");
  span.textContent = text;
  return span;
}

function iconSvg(name) {
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_SVG[name]}</svg>`;
}

const MOBILE_MEDIA = "(max-width: 640px)";
const AVATAR_TONE_COUNT = 5;

function isMobileViewport() {
  return typeof window !== "undefined" && window.matchMedia(MOBILE_MEDIA).matches;
}

function paintAvatar(avatar, selected) {
  if (selected) avatar.replaceChildren();
  else if (avatar.dataset.label) avatar.textContent = avatar.dataset.label;
  else avatar.replaceChildren(lineIcon("sent", 14));
}

function avatarTone(value) {
  let hash = 0;
  for (const char of String(value || "Unknown")) hash = ((hash * 31) + char.charCodeAt(0)) >>> 0;
  return hash % AVATAR_TONE_COUNT;
}

// Sent mail shows an arrow icon (empty label) instead of an initial.
function avatarLabel(sender, outbound) {
  if (outbound) return "";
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

// The touch equivalent of the desktop hover row: a long press pops this up
// instead, since there is no hover on a phone and swipe now only reaches
// Delete/Restore (Archive would otherwise have nowhere left to live on
// mobile). One sheet instance at a time, same singleton shape as the move
// menu above.
let openRowSheet = null;
function closeRowActionsSheet() {
  if (openRowSheet) { openRowSheet.remove(); openRowSheet = null; }
}

async function showRowActionsSheet({ fetchImpl, container, id, inTrash, canArchive, onDone }) {
  closeRowActionsSheet();

  async function patch(body) {
    await fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
      method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  }

  const wrap = document.createElement("div");
  wrap.className = "ml-row-sheet-wrap";
  const scrim = document.createElement("button");
  scrim.type = "button";
  scrim.className = "ml-sheet-scrim";
  scrim.setAttribute("aria-label", "Close");
  const sheet = document.createElement("div");
  sheet.className = "ml-row-sheet";
  wrap.append(scrim, sheet);

  function close() { closeRowActionsSheet(); }
  scrim.addEventListener("click", close);

  function item(label, icon, danger, run) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = danger ? "ml-row-sheet-item ml-row-sheet-item-danger" : "ml-row-sheet-item";
    // iconSvg() takes a name from a fixed internal table, so its markup is
    // constant. `label` is a folder name the owner typed, so it goes in as a
    // text node -- never interpolated into innerHTML. tests/client/
    // csp-policy.test.js enforces that split across every client file.
    btn.innerHTML = iconSvg(icon);
    const text = document.createElement("span");
    text.textContent = label;
    btn.append(text);
    btn.addEventListener("click", async () => {
      close();
      try { await run(); } catch (err) { console.error(`${label} failed:`, err); }
      onDone();
    });
    return btn;
  }

  function renderMainMenu() {
    sheet.textContent = "";
    sheet.append(item("Mark unread", "mail", false, () => patch({ unread: true })));
    if (canArchive) sheet.append(item("Archive", "archive", false, () => patch({ folderId: "archive" })));
    const moveBtn = document.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "ml-row-sheet-item";
    moveBtn.innerHTML = iconSvg("folder");
    moveBtn.append(labelSpan("Move to folder…"));
    moveBtn.addEventListener("click", () => { renderFolderMenu(); });
    sheet.append(moveBtn);
    // In Trash, DELETE now means "for good" (the server hard-deletes once
    // a thread is already there -- see handleDeleteThread), so Restore and
    // Delete Forever are two separate, equally-visible choices rather than
    // one item that silently changes meaning.
    if (inTrash) {
      sheet.append(item("Restore to Inbox", "undo", false, () => patch({ folderId: "inbox" })));
      sheet.append(item("Delete Forever", "trash", true,
        () => fetchJson(fetchImpl, `/api/mail/threads/${id}`, { method: "DELETE" })));
    } else {
      sheet.append(item("Move to Trash", "trash", true,
        () => fetchJson(fetchImpl, `/api/mail/threads/${id}`, { method: "DELETE" })));
    }
  }

  async function renderFolderMenu() {
    sheet.textContent = "";
    const { folders } = await fetchJson(fetchImpl, "/api/mail/folders");
    for (const folder of folders) {
      sheet.append(item(folder.name, "folder", false, () => patch({ folderId: folder.id })));
    }
  }

  renderMainMenu();
  container.append(wrap);
  openRowSheet = wrap;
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
  selectAll.className = "ml-thread-check check";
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
  bulkUnread.innerHTML = iconSvg("mail");
  const bulkMove = document.createElement("button");
  bulkMove.type = "button";
  bulkMove.className = "ml-icon-btn";
  bulkMove.title = "Move to folder";
  bulkMove.innerHTML = iconSvg("folder");
  const bulkDelete = document.createElement("button");
  bulkDelete.type = "button";
  bulkDelete.className = "ml-icon-btn ml-icon-btn-danger";
  bulkDelete.title = "Delete";
  bulkDelete.innerHTML = iconSvg("trash");
  bulkActions.append(bulkCount, bulkUnread, bulkMove, bulkDelete);
  const selectMode = document.createElement("button");
  selectMode.type = "button";
  selectMode.className = "ml-btn ml-select-mode";
  selectMode.textContent = "Select";
  toolbar.append(selectAll, bulkActions, selectMode);

  const list = document.createElement("div");
  list.className = "ml-thread-list";
  el.append(toolbar, list);

  const selected = new Set();
  let selecting = false;
  selectMode.addEventListener("click", () => {
    selecting = !selecting;
    toolbar.classList.toggle("ml-selecting", selecting);
    selectMode.textContent = selecting ? "Done" : "Select";
    if (!selecting) selected.clear();
    paintToolbar();
  });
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
          // Selected shows a CSS check mark (app.css) in place of the initial.
          paintAvatar(avatar, isSelected);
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
    if (openBtn?.dataset.id) {
      if (selecting) row?.querySelector(".ml-thread-avatar")?.click();
      else onOpenThread(openBtn.dataset.id);
      return;
    }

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

  // Trash is the one folder where swipe is two-way: left permanently
  // deletes, right restores to Inbox. Everywhere else there is only one
  // thing to swipe to (Trash), so a rightward drag is inert -- see the
  // clamp in onTouchMove.
  const trashSwipeBothWays = folderId === "trash";

  function resetSwipe(row) {
    if (!row) return;
    row.style.removeProperty("--ml-swipe-x");
    row.classList.remove(
      "ml-thread-row-swiping-left", "ml-thread-row-swiping-right",
      "ml-thread-row-committing", "ml-thread-row-dragging",
    );
    if (row === openSwipeRow) openSwipeRow = null;
  }

  function setSwipePosition(row, dx) {
    row.style.setProperty("--ml-swipe-x", `${dx}px`);
    row.classList.toggle("ml-thread-row-swiping-left", dx < 0);
    row.classList.toggle("ml-thread-row-swiping-right", dx > 0);
  }

  // "delete" (permanent, once already in Trash -- the server decides that
  // half) or "restore". Archive moved to the long-press sheet below, so
  // these are the only two swipe actions, and either can commit from a tap
  // on the revealed button or from a far-enough swipe (see LONG_PRESS_MS /
  // the commit threshold in finishSwipe).
  async function runSwipeAction(row, id, action) {
    try {
      row.classList.add("ml-thread-row-committing");
      if (action === "restore") {
        await fetchJson(fetchImpl, `/api/mail/threads/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ folderId: "inbox" }),
        });
      } else {
        await fetchJson(fetchImpl, `/api/mail/threads/${id}`, { method: "DELETE" });
      }
      selected.delete(id);
      await refresh();
    } catch (err) {
      console.error(`${action} swipe failed:`, err);
      resetSwipe(row);
    }
  }

  const LONG_PRESS_MS = 480;
  let longPressTimer = null;

  function clearLongPressTimer() {
    if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
  }

  function onTouchStart(event) {
    if (!mobile || selecting || event.touches.length !== 1) return;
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
    clearLongPressTimer();
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      if (!swipe || swipe.dragging || swipe.cancelled || swipe.row !== row) return;
      swipe = null;
      suppressClickUntil = Date.now() + 600;
      if (navigator.vibrate) navigator.vibrate(12);
      openRowActions(row, row.dataset.id);
    }, LONG_PRESS_MS);
  }

  function onTouchMove(event) {
    if (!swipe || swipe.cancelled) return;
    const touch = [...event.touches].find((item) => item.identifier === swipe.touchId);
    if (!touch) return;
    const rawX = touch.clientX - swipe.startX;
    const rawY = touch.clientY - swipe.startY;
    if (!swipe.dragging) {
      if (Math.max(Math.abs(rawX), Math.abs(rawY)) < 10) return;
      clearLongPressTimer();
      if (Math.abs(rawY) >= Math.abs(rawX)) {
        swipe.cancelled = true;
        return;
      }
      swipe.dragging = true;
      swipe.row.classList.add("ml-thread-row-dragging");
    }

    event.preventDefault();
    const limit = Math.min(96, swipe.row.clientWidth * 0.34);
    // Outside Trash there is only Delete, revealed by a left swipe -- a
    // rightward drag is clamped to 0 rather than revealing nothing. In
    // Trash both directions are live (left: delete forever, right: restore).
    const totalX = trashSwipeBothWays ? swipe.startDx + rawX : Math.min(0, swipe.startDx + rawX);
    const overshoot = Math.max(0, Math.abs(totalX) - limit);
    swipe.dx = Math.sign(totalX) * Math.min(Math.abs(totalX), limit + overshoot * 0.16, limit + 18);
    setSwipePosition(swipe.row, swipe.dx);
  }

  function finishSwipe(event) {
    clearLongPressTimer();
    if (!swipe) return;
    const current = swipe;
    swipe = null;
    if (!current.dragging || current.cancelled) {
      resetSwipe(current.row);
      return;
    }
    if (event.cancelable) event.preventDefault();
    suppressClickUntil = Date.now() + 450;
    const limit = Math.min(96, current.row.clientWidth * 0.34);
    const threshold = Math.min(48, current.row.clientWidth * 0.14);
    if (Math.abs(current.dx) < threshold) {
      resetSwipe(current.row);
      return;
    }
    current.row.classList.remove("ml-thread-row-dragging");
    // Which button this direction reveals -- only meaningful in Trash,
    // where both a delete (left) and a restore (right) button exist on the
    // same row; elsewhere current.dx is never positive (see onTouchMove).
    const wantedAction = current.dx < 0 ? "delete" : "restore";
    const actionBtn = current.row.querySelector(`[data-swipe-action="${wantedAction}"]`);
    // Dragged past the button's own reveal width: commit immediately
    // instead of making him tap a second time, the way Mail/Gmail's own
    // full swipe does.
    if (actionBtn && Math.abs(current.dx) >= limit + 10) {
      runSwipeAction(current.row, current.id, wantedAction);
      return;
    }
    if (openSwipeRow && openSwipeRow !== current.row) resetSwipe(openSwipeRow);
    setSwipePosition(current.row, Math.sign(current.dx) * limit);
    openSwipeRow = current.row;
  }

  function cancelSwipe() {
    clearLongPressTimer();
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

  async function openRowActions(row, id) {
    if (openSwipeRow) resetSwipe(openSwipeRow);
    const inTrash = folderId === "trash";
    await showRowActionsSheet({
      fetchImpl,
      container: el,
      id,
      inTrash,
      canArchive: folderId !== "archive" && folderId !== "trash",
      onDone: () => { selected.delete(id); refresh(); },
    });
  }

  function renderRow(thread) {
    const row = document.createElement("div");
    row.className = thread.unreadCount > 0 ? "ml-thread-row ml-thread-row-unread" : "ml-thread-row";
    row.dataset.id = thread.id;

    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "ml-thread-check check";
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
    unreadBtn.innerHTML = iconSvg("mail");
    unreadBtn.dataset.action = "unread";
    unreadBtn.dataset.id = thread.id;
    const moveBtn = document.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "ml-icon-btn";
    moveBtn.title = "Move to folder";
    moveBtn.setAttribute("aria-label", "Move to folder");
    moveBtn.innerHTML = iconSvg("folder");
    moveBtn.dataset.action = "move";
    moveBtn.dataset.id = thread.id;
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    const inTrash = folderId === "trash";
    deleteBtn.className = inTrash ? "ml-icon-btn" : "ml-icon-btn ml-icon-btn-danger";
    deleteBtn.title = inTrash ? "Restore to Inbox" : "Move to Trash";
    deleteBtn.setAttribute("aria-label", deleteBtn.title);
    deleteBtn.innerHTML = inTrash ? iconSvg("undo") : iconSvg("trash");
    deleteBtn.dataset.action = inTrash ? "restore" : "delete";
    deleteBtn.dataset.id = thread.id;
    // In Trash, DELETE is now permanent (see handleDeleteThread), so the
    // hover row gets a second, distinct icon for it rather than only
    // offering Restore -- a mouse user should not have to fall back to
    // select-then-bulk-delete just to empty one row for good.
    if (inTrash) {
      const forgetBtn = document.createElement("button");
      forgetBtn.type = "button";
      forgetBtn.className = "ml-icon-btn ml-icon-btn-danger";
      forgetBtn.title = "Delete Forever";
      forgetBtn.setAttribute("aria-label", "Delete Forever");
      forgetBtn.innerHTML = iconSvg("trash");
      forgetBtn.dataset.action = "delete";
      forgetBtn.dataset.id = thread.id;
      hover.append(unreadBtn, moveBtn, deleteBtn, forgetBtn);
    } else {
      hover.append(unreadBtn, moveBtn, deleteBtn);
    }

    if (mobile) {
      const reveal = document.createElement("div");
      reveal.className = "ml-thread-swipe-reveal";
      if (inTrash) {
        // Two-way: left permanently deletes, right restores. Both buttons
        // exist at once; CSS shows only the one the current drag direction
        // reveals (see .ml-thread-row-swiping-left/-right).
        const restoreReveal = document.createElement("button");
        restoreReveal.type = "button";
        restoreReveal.className = "ml-thread-swipe-action ml-thread-swipe-restore";
        restoreReveal.innerHTML = iconSvg("undo");
        restoreReveal.append(labelSpan("Restore"));
        restoreReveal.dataset.swipeAction = "restore";
        const deleteForeverReveal = document.createElement("button");
        deleteForeverReveal.type = "button";
        deleteForeverReveal.className = "ml-thread-swipe-action ml-thread-swipe-delete";
        deleteForeverReveal.innerHTML = iconSvg("trash");
        deleteForeverReveal.append(labelSpan("Delete Forever"));
        deleteForeverReveal.dataset.swipeAction = "delete";
        reveal.append(restoreReveal, deleteForeverReveal);
      } else {
        const deleteReveal = document.createElement("button");
        deleteReveal.type = "button";
        deleteReveal.className = "ml-thread-swipe-action ml-thread-swipe-delete";
        deleteReveal.innerHTML = iconSvg("trash");
        deleteReveal.append(labelSpan("Delete"));
        deleteReveal.dataset.swipeAction = "delete";
        reveal.append(deleteReveal);
      }

      const content = document.createElement("div");
      content.className = "ml-thread-row-content";
      const avatar = document.createElement("button");
      avatar.type = "button";
      avatar.className = `ml-thread-avatar ml-thread-avatar-tone-${avatarTone(thread.sender)}`;
      avatar.dataset.id = thread.id;
      avatar.dataset.label = avatarLabel(thread.sender, folderId === "sent");
      paintAvatar(avatar, false);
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
      if (typeof window !== "undefined") window.dispatchEvent(new Event("samuelos:mail-change"));
      return;
    }
    for (const thread of threads) list.append(renderRow(thread));
    if (typeof window !== "undefined") window.dispatchEvent(new Event("samuelos:mail-change"));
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
