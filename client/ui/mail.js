// The Mail overlay shell: a folder sidebar, a thread list for whichever
// folder (or search) is selected, and one open thread or compose form at a
// time -- mirroring the pane-switching structure client/ui/tempmail-menu.js
// already established for Temp Mail, adapted for folders instead of an
// address-first flow.
import { mountFolderSidebar } from "./mail-folders.js";
import { mountThreadList } from "./mail-threads.js";
import { mountThreadView } from "./mail-thread.js";
import { mountCompose } from "./mail-compose.js";
import { mountSearch } from "./mail-search.js";

export function mountMail(el, { fetchImpl = fetch } = {}) {
  el.textContent = "";
  el.className = "ml-root";

  const overlay = document.createElement("div");
  overlay.className = "ml-overlay";
  const panel = document.createElement("div");
  panel.className = "ml-panel";

  const head = document.createElement("div");
  head.className = "ml-head";
  const title = document.createElement("h1");
  title.className = "ml-title";
  title.textContent = "Mail";
  const composeButton = document.createElement("button");
  composeButton.type = "button";
  composeButton.className = "ml-btn ml-btn-primary";
  composeButton.textContent = "Compose";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "ml-btn ml-btn-quiet";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close Mail");
  closeButton.addEventListener("click", () => { window.location.hash = ""; });
  head.append(title, composeButton, closeButton);

  const body = document.createElement("div");
  body.className = "ml-body";

  const sidebarEl = document.createElement("div");
  const listEl = document.createElement("div");
  listEl.className = "ml-list-pane";
  const threadEl = document.createElement("div");
  threadEl.hidden = true;
  const composeEl = document.createElement("div");
  composeEl.hidden = true;

  body.append(sidebarEl, listEl, threadEl, composeEl);
  panel.append(head, body);
  overlay.append(panel);
  el.append(overlay);

  let listHandle = null;
  let threadUnmount = null;
  let composeUnmount = null;
  let sidebarHandle = null;

  function clearThread() {
    threadEl.hidden = true;
    threadEl.textContent = "";
    if (threadUnmount) { threadUnmount(); threadUnmount = null; }
    panel.classList.remove("ml-panel-thread-open");
    if (composeEl.hidden) listEl.hidden = false;
  }

  function clearCompose() {
    composeEl.hidden = true;
    composeEl.textContent = "";
    if (composeUnmount) { composeUnmount(); composeUnmount = null; }
    panel.classList.remove("ml-panel-compose-open");
    if (threadEl.hidden) listEl.hidden = false;
  }

  function openThread(threadId) {
    clearCompose();
    panel.classList.add("ml-panel-thread-open");
    listEl.hidden = true;
    threadEl.hidden = false;
    threadEl.textContent = "";
    threadUnmount = mountThreadView(threadEl, {
      fetchImpl, threadId,
      onBack: closeThread,
      onDeleted: closeThread,
      onReply: (thread, to) => openCompose({ inReplyToThreadId: thread.id, subject: thread.subject, to }),
    });
  }

  function closeThread() {
    clearThread();
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function openCompose(prefill = {}) {
    clearThread();
    panel.classList.add("ml-panel-compose-open");
    listEl.hidden = true;
    composeEl.hidden = false;
    composeEl.textContent = "";
    composeUnmount = mountCompose(composeEl, { fetchImpl, prefill, onSent: closeCompose, onCancel: closeCompose });
  }

  function closeCompose() {
    clearCompose();
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function selectFolder(folderId) {
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    listEl.textContent = "";
    listHandle = mountThreadList(listEl, { fetchImpl, folderId, onOpenThread: openThread });
    if (sidebarHandle) sidebarHandle.setActive(folderId);
  }

  function openSearchResults(q) {
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    listEl.textContent = "";
    listHandle = mountSearch(listEl, { fetchImpl, query: q, onOpenThread: openThread });
  }

  composeButton.addEventListener("click", () => openCompose());

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) window.location.hash = "";
  });

  function onKeydown(event) {
    if (event.key !== "Escape") return;
    if (!composeEl.hidden) closeCompose();
    else if (!threadEl.hidden) closeThread();
    else window.location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  sidebarHandle = mountFolderSidebar(sidebarEl, { fetchImpl, onSelect: selectFolder, onSearch: openSearchResults });

  return () => {
    document.removeEventListener("keydown", onKeydown);
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    if (sidebarHandle) sidebarHandle.destroy();
  };
}
