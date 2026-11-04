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
import { mountAllInboxes, mountConnectedInbox, mountConnectedThread, mountNativeInbox } from "./mail-connected.js";

export function mountMail(el, { fetchImpl = fetch } = {}) {
  el.textContent = "";
  el.className = "ml-root";

  const overlay = document.createElement("div");
  overlay.className = "ml-overlay";
  const panel = document.createElement("div");
  panel.className = "ml-panel";

  const head = document.createElement("div");
  head.className = "ml-head";
  const mobileNav = document.createElement("button");
  mobileNav.type = "button";
  mobileNav.className = "ml-btn ml-mobile-nav";
  mobileNav.hidden = true;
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
  head.append(mobileNav, title, composeButton, closeButton);

  const body = document.createElement("div");
  body.className = "ml-body";

  const sidebarScrim = document.createElement("button");
  sidebarScrim.type = "button";
  sidebarScrim.className = "ml-sidebar-scrim";
  sidebarScrim.setAttribute("aria-label", "Close folders");
  sidebarScrim.hidden = true;
  const sidebarEl = document.createElement("div");
  const listEl = document.createElement("div");
  listEl.className = "ml-list-pane";
  const threadEl = document.createElement("div");
  threadEl.hidden = true;
  const composeEl = document.createElement("div");
  composeEl.hidden = true;

  body.append(sidebarScrim, sidebarEl, listEl, threadEl, composeEl);
  panel.append(head, body);
  overlay.append(panel);
  el.append(overlay);

  let listHandle = null;
  let threadUnmount = null;
  let composeUnmount = null;
  let sidebarHandle = null;
  let activeAccount = null;
  let mobileScreen = "list";
  let listTitle = "Mail";
  const mobileQuery = window.matchMedia("(max-width: 640px)");

  function closeMobileSidebar() {
    panel.classList.remove("ml-panel-sidebar-open");
    sidebarScrim.hidden = true;
    mobileNav.setAttribute("aria-expanded", "false");
  }

  function setMobileScreen(screen) {
    mobileScreen = screen;
    if (!mobileQuery.matches) return;
    closeMobileSidebar();
    title.textContent = screen === "compose" ? "New message" : listTitle;
    mobileNav.textContent = screen === "list" ? "☰" : "←";
    mobileNav.setAttribute("aria-label", screen === "list" ? "Open folders" : "Back to Mail");
  }

  function applyViewportChrome() {
    if (mobileQuery.matches) {
      mobileNav.hidden = false;
      composeButton.classList.add("ml-compose-fab");
      composeButton.textContent = "+";
      composeButton.setAttribute("aria-label", "Compose message");
      closeButton.classList.add("ml-mobile-close");
      closeButton.textContent = "×";
      setMobileScreen(mobileScreen);
      return;
    }
    closeMobileSidebar();
    mobileNav.hidden = true;
    composeButton.classList.remove("ml-compose-fab");
    composeButton.textContent = "Compose";
    composeButton.removeAttribute("aria-label");
    closeButton.classList.remove("ml-mobile-close");
    closeButton.textContent = "Close";
    title.textContent = "Mail";
  }

  function clearThread() {
    threadEl.hidden = true;
    threadEl.textContent = "";
    if (threadUnmount) { threadUnmount(); threadUnmount = null; }
    panel.classList.remove("ml-panel-thread-open");
    if (composeEl.hidden) listEl.hidden = false;
    if (composeEl.hidden) setMobileScreen("list");
  }

  function clearCompose() {
    composeEl.hidden = true;
    composeEl.textContent = "";
    if (composeUnmount) { composeUnmount(); composeUnmount = null; }
    panel.classList.remove("ml-panel-compose-open");
    if (threadEl.hidden) listEl.hidden = false;
    if (threadEl.hidden) setMobileScreen("list");
  }

  function openThread(threadId) {
    clearCompose();
    panel.classList.add("ml-panel-thread-open");
    setMobileScreen("thread");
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

  function openConnectedThread(thread) {
    clearCompose();
    panel.classList.add("ml-panel-thread-open");
    setMobileScreen("thread");
    listEl.hidden = true;
    threadEl.hidden = false;
    threadEl.textContent = "";
    threadUnmount = mountConnectedThread(threadEl, {
      fetchImpl, accountId: thread.accountId, threadId: thread.id,
      onBack: closeThread,
      onReply: openCompose,
    });
  }

  function closeThread() {
    clearThread();
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function openCompose(prefill = {}) {
    clearThread();
    panel.classList.add("ml-panel-compose-open");
    setMobileScreen("compose");
    listEl.hidden = true;
    composeEl.hidden = false;
    composeEl.textContent = "";
    composeUnmount = mountCompose(composeEl, {
      fetchImpl,
      prefill: { ...(activeAccount && activeAccount !== "all" && activeAccount.provider !== "samuelos"
        ? { connectedAccountId: activeAccount.id } : {}), ...prefill },
      onSent: closeCompose, onCancel: closeCompose,
    });
  }

  function closeCompose() {
    clearCompose();
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function selectFolder(folderId) {
    activeAccount = null;
    listTitle = "Mail";
    closeMobileSidebar();
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    listEl.textContent = "";
    listHandle = mountThreadList(listEl, { fetchImpl, folderId, onOpenThread: openThread });
    if (sidebarHandle) sidebarHandle.setActive(folderId);
    setMobileScreen("list");
  }

  function selectAccount(account) {
    activeAccount = account;
    listTitle = account === "all" ? "All inboxes" : account.email;
    closeMobileSidebar();
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    listEl.textContent = "";
    listHandle = account === "all"
      ? mountAllInboxes(listEl, {
        fetchImpl, onOpenNative: (thread) => openThread(thread.id), onOpenConnected: openConnectedThread,
      })
      : account.provider === "samuelos"
        ? mountNativeInbox(listEl, { fetchImpl, account, onOpenThread: (thread) => openThread(thread.id) })
        : mountConnectedInbox(listEl, { fetchImpl, account, onOpenThread: openConnectedThread });
    setMobileScreen("list");
  }

  function openSearchResults(q) {
    activeAccount = null;
    listTitle = "Search";
    closeMobileSidebar();
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    listEl.textContent = "";
    listHandle = mountSearch(listEl, { fetchImpl, query: q, onOpenThread: openThread });
    setMobileScreen("list");
  }

  composeButton.addEventListener("click", () => openCompose());
  mobileNav.addEventListener("click", () => {
    if (!mobileQuery.matches) return;
    if (mobileScreen === "compose") { closeCompose(); return; }
    if (mobileScreen === "thread") { closeThread(); return; }
    const opening = !panel.classList.contains("ml-panel-sidebar-open");
    panel.classList.toggle("ml-panel-sidebar-open", opening);
    sidebarScrim.hidden = !opening;
    mobileNav.setAttribute("aria-expanded", String(opening));
  });
  sidebarScrim.addEventListener("click", closeMobileSidebar);
  mobileQuery.addEventListener("change", applyViewportChrome);
  applyViewportChrome();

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

  sidebarHandle = mountFolderSidebar(sidebarEl, {
    fetchImpl, onSelect: selectFolder, onSearch: openSearchResults, onSelectAccount: selectAccount,
  });

  // Connected inboxes stay current while Mail is open, including when the
  // browser returns from another tab. Background refresh keeps old rows in
  // place until fresh results arrive, so the inbox does not flash empty.
  function refreshVisibleInbox() {
    if (document.hidden || listEl.hidden || !listHandle || (!activeAccount && activeAccount !== "all")) return;
    listHandle.refresh({ background: true }).catch(() => {});
  }
  const refreshTimer = window.setInterval(refreshVisibleInbox, 45_000);
  window.addEventListener("focus", refreshVisibleInbox);
  document.addEventListener("visibilitychange", refreshVisibleInbox);

  return () => {
    window.clearInterval(refreshTimer);
    window.removeEventListener("focus", refreshVisibleInbox);
    document.removeEventListener("visibilitychange", refreshVisibleInbox);
    document.removeEventListener("keydown", onKeydown);
    mobileQuery.removeEventListener("change", applyViewportChrome);
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    if (sidebarHandle) sidebarHandle.destroy();
  };
}
