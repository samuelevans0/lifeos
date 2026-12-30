import { mailPreloader } from "./mail-preload.js";
import { farmVisible, mountFarmInbox, mountFarmMessage, mountFarmCompose } from "./farm-mail.js";
import { pullToRefresh } from "./pull-to-refresh.js";
import { appLink } from "./app-link.js";
// The Mail overlay shell: a folder sidebar, a thread list for whichever
// folder (or search) is selected, and one open thread or compose form at a
// time, and a temporary address opened from the sidebar takes the list pane's
// place the same way a folder or an account does.
//
// Mail used to hand temporary addresses off to a second app with its own
// dock icon and its own overlay shell. They are one more kind of inbox now,
// so they open here and their messages open in this same thread pane.
import { mountFolderSidebar } from "./mail-folders.js";
import { mountThreadList } from "./mail-threads.js";
import { mountThreadView } from "./mail-thread.js";
import { mountCompose } from "./mail-compose.js";
import { mountSearch } from "./mail-search.js";
import { mountMessageView } from "./tempmail-message.js";
import { mountAllInboxes, mountConnectedInbox, mountConnectedThread, mountNativeInbox } from "./mail-connected.js";
import { mountTempInbox } from "./tempmail-pane.js";
import { mountAddressDialog } from "./tempmail-dialog.js";
import { createTempmailRefresher } from "./tempmail.js";
import { addressEmail } from "./tempmail-addresses.js";
import { lineIcon } from "./line-icon.js";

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
  head.append(mobileNav, title, composeButton, appLink("settings/mail", "settings", "Mail settings"));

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
  let activeAddress = null;
  let tempHandle = null;
  let dialog = null;
  let mobileScreen = "list";
  let listTitle = "Mail";
  let threadIsTemp = false;
  // What the list pane is showing, as a way to show it again. A temporary
  // address is opened from on top of one of these, so Back has somewhere
  // real to go rather than a hardcoded "All inboxes".
  let currentSelection = () => selectAccount("all");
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
    mobileNav.replaceChildren(lineIcon(screen === "list" ? "menu" : "back"));
    mobileNav.setAttribute("aria-label", screen === "list" ? "Open folders" : "Back to Mail");
  }

  function applyViewportChrome() {
    if (mobileQuery.matches) {
      mobileNav.hidden = false;
      composeButton.classList.add("ml-compose-fab");
      composeButton.textContent = "+";
      composeButton.setAttribute("aria-label", "Compose message");
      setMobileScreen(mobileScreen);
      return;
    }
    closeMobileSidebar();
    mobileNav.hidden = true;
    composeButton.classList.remove("ml-compose-fab");
    composeButton.textContent = "Compose";
    composeButton.removeAttribute("aria-label");
    title.textContent = "Mail";
  }

  function clearThread() {
    const wasTemp = threadIsTemp;
    threadIsTemp = false;
    threadEl.hidden = true;
    threadEl.textContent = "";
    if (threadUnmount) { threadUnmount(); threadUnmount = null; }
    panel.classList.remove("ml-panel-thread-open");
    if (composeEl.hidden) listEl.hidden = false;
    if (composeEl.hidden) setMobileScreen("list");
    // A message from a temporary address is marked read on the server the
    // moment it opens, so the list behind it is stale by the time this runs.
    if (wasTemp && tempHandle) tempHandle.refresh().catch((err) => console.error("temp inbox refresh failed:", err));
  }

  let dirty = false;
  composeEl.addEventListener("input", () => { dirty = true; });
  composeEl.addEventListener("change", () => { dirty = true; });
  function canLeave() {
    return !dirty || window.confirm("Discard this unsent message?");
  }
  function warnBeforeUnload(event) {
    if (dirty) {
      event.preventDefault();
      event.returnValue = true;
    }
  }
  window.addEventListener("beforeunload", warnBeforeUnload);
  function clearCompose() {
    dirty = false;
    composeEl.hidden = true;
    composeEl.textContent = "";
    if (composeUnmount) { composeUnmount(); composeUnmount = null; }
    panel.classList.remove("ml-panel-compose-open");
    if (threadEl.hidden) listEl.hidden = false;
    if (threadEl.hidden) setMobileScreen("list");
  }

  const splitView = window.matchMedia("(min-width: 1150px)");
  function updateListVisibility() {
    listEl.hidden = !composeEl.hidden || (!threadEl.hidden && !splitView.matches);
  }
  splitView.addEventListener("change", updateListVisibility);
  // Lives only until Mail unmounts. Never put message bodies in local storage.
  const recent = new Map();
  const preload = typeof IntersectionObserver !== "undefined" && !navigator.connection?.saveData
    ? mailPreloader(fetchImpl, recent) : null;
  function openThread(threadId, preview) {
    clearCompose();
    threadIsTemp = false;
    panel.classList.add("ml-panel-thread-open");
    setMobileScreen("thread");
    threadUnmount?.();
    threadEl.hidden = false;
    updateListVisibility();
    threadEl.textContent = "";
    const current = mountThreadView(threadEl, {
      fetchImpl, threadId, recent, preview,
      onBack: () => { if (threadUnmount === current) closeThread(); },
      onDeleted: () => { if (threadUnmount === current) closeThread(); else listHandle?.refresh().catch(() => {}); },
      onReply: (thread, to) => openCompose({ inReplyToThreadId: thread.id, subject: thread.subject, to }),
    });
    threadUnmount = current;
  }

  function openConnectedThread(thread) {
    clearCompose();
    threadIsTemp = false;
    panel.classList.add("ml-panel-thread-open");
    setMobileScreen("thread");
    threadUnmount?.();
    threadEl.hidden = false;
    updateListVisibility();
    threadEl.textContent = "";
    if (activeAccount?.provider === "farm") {
      threadUnmount = mountFarmMessage(threadEl, {
        fetchImpl, message: thread, onBack: closeThread, onReply: reply => openCompose({ reply }),
      });
      return;
    }
    const current = mountConnectedThread(threadEl, {
      fetchImpl, accountId: thread.accountId, threadId: thread.id, recent, preview: thread,
      onBack: () => { if (threadUnmount === current) closeThread(); },
      onReply: openCompose,
    });
    threadUnmount = current;
  }

  function closeThread() {
    clearThread();
    if (!splitView.matches) listEl.animate?.(
      [{ translate: "-36px 0", opacity: .5 }, { translate: "0 0", opacity: 1 }],
      { duration: 240, easing: "cubic-bezier(.18,.84,.24,1)" },
    );
    sidebarHandle?.refresh().catch(() => {});
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function openCompose(prefill = {}) {
    if (!composeEl.hidden) return;
    clearThread();
    panel.classList.add("ml-panel-compose-open");
    setMobileScreen("compose");
    listEl.hidden = true;
    composeEl.hidden = false;
    composeEl.textContent = "";
    if (activeAccount?.provider === "farm") {
      composeUnmount = mountFarmCompose(composeEl, {
        fetchImpl, account: activeAccount, reply: prefill.reply,
        onSent: () => { dirty = false; closeCompose(); }, onCancel: closeCompose,
      });
      return;
    }
    composeUnmount = mountCompose(composeEl, {
      fetchImpl,
      prefill: { ...(activeAccount && activeAccount !== "all" && activeAccount.provider !== "samuelos"
        ? { connectedAccountId: activeAccount.id } : {}), ...prefill },
      onSent: () => { dirty = false; closeCompose(); }, onCancel: closeCompose,
    });
  }

  function closeCompose() {
    if (!canLeave()) return false;
    clearCompose();
    if (listHandle) listHandle.refresh().catch(() => {});
  }

  function selectFolder(folderId) {
    if (!canLeave()) return false;
    activeAccount = null;
    listTitle = "Mail";
    currentSelection = () => selectFolder(folderId);
    closeMobileSidebar();
    clearThread();
    clearCompose();
    destroyList();
    listEl.textContent = "";
    listHandle = mountThreadList(listEl, { fetchImpl, folderId, onOpenThread: openThread });
    if (sidebarHandle) sidebarHandle.setActive(folderId);
    setMobileScreen("list");
  }

  function selectAccount(account) {
    if (!canLeave()) return false;
    if (account.provider === "farm" && !farmVisible()) return selectAccount("all");
    sidebarHandle?.setActiveAccount(account === "all" ? "all" : account.id);
    activeAccount = account;
    listTitle = account === "all" ? "All inboxes" : account.email;
    currentSelection = () => selectAccount(account);
    closeMobileSidebar();
    clearThread();
    clearCompose();
    destroyList();
    listEl.textContent = "";
    if (account.provider === "farm") {
      listHandle = mountFarmInbox(listEl, { fetchImpl, account, onOpen: openConnectedThread });
      setMobileScreen("list");
      return;
    }
    listHandle = account === "all"
      ? mountAllInboxes(listEl, {
        fetchImpl, preload, onOpenNative: (thread) => openThread(thread.id, thread), onOpenConnected: openConnectedThread,
      })
      : account.provider === "samuelos"
        ? mountNativeInbox(listEl, { fetchImpl, preload, account, onOpenThread: (thread) => openThread(thread.id, thread) })
        : mountConnectedInbox(listEl, { fetchImpl, preload, account, onOpenThread: openConnectedThread });
    setMobileScreen("list");
  }

  function openSearchResults(q) {
    if (!canLeave()) return false;
    activeAccount = null;
    sidebarHandle?.setActive(null);
    listTitle = "Search";
    currentSelection = () => openSearchResults(q);
    closeMobileSidebar();
    clearThread();
    clearCompose();
    destroyList();
    listEl.textContent = "";
    listHandle = mountSearch(listEl, { fetchImpl, query: q, onOpenThread: openThread });
    setMobileScreen("list");
  }

  // A temporary address is one more inbox: picking one from the sidebar
  // replaces the list pane exactly the way a folder or an account does, and
  // its messages open in the same thread pane. Nothing here knows about
  // addresses as a separate app, because they no longer are one.
  function selectAddress(address) {
    if (!canLeave()) return false;
    // Composing from here sends from the SamuelOS address, not whichever
    // account happened to be selected before this one was opened.
    activeAccount = null;
    activeAddress = address;
    listTitle = addressEmail(address);
    closeMobileSidebar();
    clearThread();
    clearCompose();
    destroyList();
    listEl.textContent = "";
    const inbox = mountTempInbox(listEl, {
      fetchImpl, address,
      onOpenMessage: openTempMessage,
      onBack: leaveAddress,
      onSettings: openAddressDialog,
      onDeleted: () => {
        if (tempHandle === inbox) leaveAddress();
        sidebarHandle?.refreshAddresses().catch(() => {});
      },
    });
    tempHandle = inbox;
    if (sidebarHandle) sidebarHandle.setActiveAddress(address.id);
    setMobileScreen("list");
  }

  // Back out of a temporary address to whatever was open before it, which is
  // what the person asked for and not necessarily the top of the sidebar.
  function leaveAddress() {
    activeAddress = null;
    destroyList();
    currentSelection();
  }

  function destroyList() {
    preload?.reset();
    if (listHandle) { listHandle.destroy(); listHandle = null; }
    if (tempHandle) { tempHandle.destroy(); tempHandle = null; }
  }

  function openTempMessage(messageId, preview) {
    clearCompose();
    threadIsTemp = true;
    panel.classList.add("ml-panel-thread-open");
    setMobileScreen("thread");
    threadUnmount?.();
    threadEl.hidden = false;
    updateListVisibility();
    threadEl.textContent = "";
    const current = mountMessageView(threadEl, {
      fetchImpl, messageId, preview, onBack: closeThread,
      onDeleted: () => {
        if (threadUnmount === current) closeThread();
        else tempHandle?.refresh().catch(() => {});
      },
    });
    threadUnmount = current;
  }

  function openAddressDialog(address = null) {
    if (dialog) return;
    dialog = mountAddressDialog(panel, {
      fetchImpl, address,
      onClose: () => { dialog = null; },
      onSaved: (saved) => {
        if (sidebarHandle) sidebarHandle.refreshAddresses().catch(() => {});
        selectAddress(saved);
      },
    });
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
    onFarmHidden() {
      if (activeAccount?.provider === "farm") {
        clearCompose();
        selectAccount("all");
      }
    },
    onSelectAddress: selectAddress, onCreateAddress: () => openAddressDialog(),
  });

  // Connected inboxes stay current while Mail is open, including when the
  // browser returns from another tab. Background refresh keeps old rows in
  // place until fresh results arrive, so the inbox does not flash empty.
  pullToRefresh(listEl, async () => {
    await Promise.allSettled([
      tempHandle ? tempHandle.refresh() : listHandle?.refresh({ background: true }),
      tempHandle ? sidebarHandle?.refreshAddresses() : sidebarHandle?.refresh(),
    ]);
  });
  function refreshVisibleInbox() {
    if (activeAccount?.provider === "farm") return;
    if (document.hidden || listEl.hidden || !listHandle || (!activeAccount && activeAccount !== "all")) return;
    listHandle.refresh({ background: true }).catch(() => {});
  }
  const refreshTimer = window.setInterval(refreshVisibleInbox, 45_000);
  window.addEventListener("focus", refreshVisibleInbox);
  document.addEventListener("visibilitychange", refreshVisibleInbox);

  // Mail to a temporary address is delivered straight to the server: it
  // never passes through the local-first sync loop, so nothing else will
  // ever notice it arrived. Mail therefore polls for it the way Temp Mail
  // always did -- and the sidebar's address rows refresh in the same pass,
  // so their unread badges stay honest without a second timer.
  const tempRefresher = createTempmailRefresher({
    refreshAddresses: () => (sidebarHandle ? sidebarHandle.refreshAddresses().catch(() => {}) : Promise.resolve()),
    refreshInbox: () => (tempHandle ? tempHandle.refresh().catch(() => {}) : Promise.resolve()),
  });

  function unmount() {
    window.removeEventListener("beforeunload", warnBeforeUnload);
    window.clearInterval(refreshTimer);
    window.removeEventListener("focus", refreshVisibleInbox);
    document.removeEventListener("visibilitychange", refreshVisibleInbox);
    document.removeEventListener("keydown", onKeydown);
    splitView.removeEventListener("change", updateListVisibility);
    mobileQuery.removeEventListener("change", applyViewportChrome);
    preload?.destroy();
    tempRefresher.destroy();
    dialog?.close();
    clearThread();
    clearCompose();
    if (listHandle) listHandle.destroy();
    if (sidebarHandle) sidebarHandle.destroy();
  }
  unmount.canLeave = canLeave;
  return unmount;
}
