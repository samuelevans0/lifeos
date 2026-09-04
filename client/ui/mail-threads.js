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

  function paintToolbar() {
    bulkActions.hidden = selected.size === 0;
    bulkCount.textContent = `${selected.size} selected`;
    selectAll.checked = selected.size > 0 && selected.size === list.querySelectorAll(".ml-thread-row").length;
    selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
  }

  function onClick(event) {
    const openBtn = event.target.closest(".ml-thread-open");
    if (openBtn && openBtn.dataset.id) { onOpenThread(openBtn.dataset.id); return; }

    const actionBtn = event.target.closest("[data-action]");
    if (actionBtn) {
      event.stopPropagation();
      const id = actionBtn.dataset.id;
      const action = actionBtn.dataset.action;
      if (action === "delete") {
        fetchJson(fetchImpl, `/api/mail/threads/${id}`, { method: "DELETE" }).then(refresh).catch((err) => console.error("delete failed:", err));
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
    unreadBtn.textContent = "✉";
    unreadBtn.dataset.action = "unread";
    unreadBtn.dataset.id = thread.id;
    const moveBtn = document.createElement("button");
    moveBtn.type = "button";
    moveBtn.className = "ml-icon-btn";
    moveBtn.title = "Move to folder";
    moveBtn.textContent = "📁";
    moveBtn.dataset.action = "move";
    moveBtn.dataset.id = thread.id;
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "ml-icon-btn ml-icon-btn-danger";
    deleteBtn.title = "Delete";
    deleteBtn.textContent = "🗑";
    deleteBtn.dataset.action = "delete";
    deleteBtn.dataset.id = thread.id;
    hover.append(unreadBtn, moveBtn, deleteBtn);

    row.append(check, open, time, hover);
    return row;
  }

  async function refresh() {
    const { threads } = await fetchJson(fetchImpl, `/api/mail/threads?folder_id=${encodeURIComponent(folderId)}`);
    list.textContent = "";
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
