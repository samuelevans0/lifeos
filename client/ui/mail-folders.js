import { folderTree } from "./mail-folder-tree.js";
import { cachedDirectory, saveDirectory } from "./mail-cache.js";
import { updateMailBadge } from "../core/badge.js";
import { farmVisible, watchFarm } from "./farm-mail.js";
// The Mail sidebar: accounts, temporary addresses, then folders -- each with
// an unread badge. A search field pinned above the list. Same fetchJson/
// row-click convention as client/ui/tempmail-inbox.js.
//
// Temporary addresses sit here rather than in their own app: they are one more
// kind of inbox, so they belong beside the other inboxes instead of behind a
// second dock icon. They keep their own row shape -- an address is not a
// folder -- and the one fact about an address worth seeing without opening it
// is how much life it has left, so each row carries its burn bar.

import { addressDisplayName, addressEmail, expiryProgress, formatExpiry, sortAddressesNewestFirst } from "./tempmail-addresses.js";
import { makeSortable } from "./dnd.js";
import { lineIcon } from "./line-icon.js";

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function prefetchMail(fetchImpl) {
  return Promise.allSettled([
    fetchImpl("/api/mail/folders").catch(() => {}),
    fetchImpl("/api/tempmail/addresses").catch(() => {}),
  ]);
}

// What the rendered address rows depend on. The refresher re-fetches while an
// inbox is open and nearly every pass returns exactly what is already on
// screen; rebuilding anyway made a still sidebar flicker and threw away its
// scroll position. The burn bar is bucketed to a percent so it advances
// visibly without forcing a rebuild on every pass.
function addressSignature(addresses, nowSec = Math.floor(Date.now() / 1000)) {
  return addresses
    .map((a) => {
      const left = expiryProgress(a, nowSec);
      return [
        a.id, a.label || "", a.unreadCount || 0,
        formatExpiry(a.expiresAt, nowSec).text,
        left == null ? "-" : Math.round(left * 100),
      ].join(":");
    })
    .join("|");
}

export function mountFolderSidebar(el, { fetchImpl = fetch, onSelect, onSearch, onSelectAccount, onSelectAddress, onCreateAddress, onFarmHidden }) {
  el.textContent = "";
  el.className = "ml-sidebar";

  const searchForm = document.createElement("form");
  searchForm.className = "ml-search-form";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "ml-input";
  searchInput.placeholder = "Search mail";
  searchInput.setAttribute("aria-label", "Search LifeOS mail");
  searchForm.append(searchInput);
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (searchInput.value.trim()) onSearch(searchInput.value.trim());
  });

  const accountsList = document.createElement("div");
  accountsList.className = "ml-account-list";
  const tempList = document.createElement("div");
  tempList.className = "ml-temp-list";

  el.append(searchForm, accountsList, tempList);

  let folders = cachedDirectory("personal");
  let addresses = [];
  let activeId = null;
  let activeAccountId = "all";
  let activeAddressId = null;
  let accounts = cachedDirectory("accounts");
  let nativeEmail = accounts.find(a => a.provider === "samuelos")?.email || "LifeOS mail";
  let farm = null;
  let farmUnavailable = false;

  let destroyed = false;
  const expanded = new Set();
  const remote = new Map();
  const branches = new Set();

  async function loadFolders(account) {
    const key = "browse:" + account.id;
    const state = { loading: true, rows: remote.get(account.id)?.rows ?? cachedDirectory(key) };
    remote.set(account.id, state);
    try {
      const result = await fetchJson(fetchImpl, "/api/mail/accounts/" + encodeURIComponent(account.id) + "/folders?browse=1");
      if (destroyed) return;
      if (!Array.isArray(result.folders)) throw new Error("Missing folders");
      state.rows = result.folders;
      saveDirectory(key, state.rows);
    } catch {
      state.failed = true;
    }
    state.loading = false;
    paintAccounts();
  }

  function accountFolders(account) {
    const native = account.provider === "samuelos";
    const panel = document.createElement("div");
    panel.className = "ml-account-folders";
    const state = remote.get(account.id);
    const roots = folderTree(native ? folders : state?.rows || [], account.provider);
    const pinned = [{ id: "inbox", name: "Inbox" }, { id: "sent", name: "Sent" }];
    for (const pin of pinned) {
      const index = roots.findIndex(node => native ? node.id === pin.id :
        account.provider === "outlook" && (pin.id === "inbox" ? /^inbox$/i : /^sent( items)?$/i).test(node.label));
      const original = index < 0 ? null : roots.splice(index, 1)[0];
      panel.append(branch({ ...original, ...pin, label: pin.name, children: original?.children || [] }, account, true));
    }
    appendFolders(panel, roots, account, "root");
    if (state?.failed) {
      const note = document.createElement("button");
      note.type = "button";
      note.className = "ml-folder-row";
      note.textContent = "Retry loading folders";
      note.onclick = () => loadFolders(account);
      panel.append(note);
    }
    return panel;
  }

  function paintAccounts() {
    accountsList.textContent = "";
    const heading = document.createElement("p");
    heading.className = "ml-sidebar-label";
    heading.textContent = "Accounts";
    accountsList.append(heading);
    const all = document.createElement("button");
    all.type = "button";
    all.className = activeAccountId === "all" ? "ml-folder-row ml-folder-row-active" : "ml-folder-row";
    all.textContent = "All inboxes";
    all.addEventListener("click", () => {
      onSelectAccount("all");
    });
    accountsList.append(all);
    const visible = farm ? [...accounts, farm] : accounts;
    for (const [index, account] of visible.entries()) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = activeAccountId === account.id ? "ml-folder-row ml-folder-row-active" : "ml-folder-row";
      row.classList.add("ml-account-row");
      const provider = document.createElement("span");
      provider.className = "ml-account-provider";
      provider.textContent = account.provider === "samuelos" ? "Personal" : account.provider === "farm" ? "Farm" : account.provider === "gmail" ? "Gmail" : "Outlook";
      const email = document.createElement("span");
      email.className = "ml-account-email";
      email.textContent = account.email;
      row.append(provider, email);
      if (account.status === "reauthorize") {
        row.classList.add("ml-account-row-reauthorize");
        row.title = "Sign in again from Settings";
        const warning = document.createElement("span");
        warning.className = "ml-account-status";
        warning.textContent = "Sign in again from Settings";
        row.append(warning);
      }
      row.addEventListener("click", () => onSelectAccount(account));
      const line = document.createElement("div");
      line.className = "ml-account-line";
      line.append(row);
      accountsList.append(line);
      // The extra inbox has no folders to show.
      if (account.provider === "farm") continue;
      const open = expanded.has(account.id);
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "ml-account-toggle";
      toggle.setAttribute("aria-expanded", String(open));
      toggle.setAttribute("aria-label", provider.textContent + " folders, " + account.email);
      toggle.addEventListener("click", () => {
        if (open) expanded.delete(account.id);
        else {
          expanded.add(account.id);
          if (["gmail", "outlook"].includes(account.provider) && !remote.get(account.id)?.loading) {
            loadFolders(account);
          }
        }
        paintAccounts();
        accountsList.querySelectorAll?.(".ml-account-toggle:not(.ml-branch-toggle)")[index]?.focus({ preventScroll: true });
      });
      line.append(toggle);
      if (open) accountsList.append(accountFolders(account));
    }
    if (farmUnavailable) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "ml-folder-row";
      retry.textContent = "Retry loading extra inbox";
      retry.addEventListener("click", () => updateFarm(farmVisible()));
      accountsList.append(retry);
    }
  }

  // The temporary addresses. Same shape as a folder row, plus the address
  // itself and how long it has left -- the two things you need to pick the
  // right one without opening it.
  let addressSig = null;
  function addressRow(address, nowSec) {
    const row = document.createElement("button");
    row.type = "button";
    row.dataset.id = address.id;
    row.className = address.id === activeAddressId
      ? "ml-folder-row ml-folder-row-active ml-address-row"
      : "ml-folder-row ml-address-row";
    if (address.unreadCount) row.classList.add("ml-address-row-unread");

    const name = document.createElement("span");
    name.className = "ml-address-name";
    name.textContent = addressDisplayName(address);
    const email = document.createElement("span");
    email.className = "ml-address-email";
    email.textContent = addressEmail(address);

    const meta = document.createElement("span");
    meta.className = "ml-address-meta";
    if (address.unreadCount) {
      const unread = document.createElement("span");
      unread.className = "ml-folder-badge";
      unread.textContent = String(address.unreadCount);
      meta.append(unread);
    }
    const expiry = formatExpiry(address.expiresAt, nowSec);
    const expiryText = document.createElement("span");
    expiryText.className = expiry.urgent ? "ml-address-expiry ml-address-expiry-urgent" : "ml-address-expiry";
    expiryText.textContent = expiry.text;
    meta.append(expiryText);
    row.append(name, email, meta);

    // The burn bar, the same one the address rows have always carried. An
    // address with no end date has no proportion to draw, so it gets no bar:
    // an empty track reads as a border, which says something this row does
    // not mean.
    const left = expiryProgress(address, nowSec);
    if (left != null) {
      const burn = document.createElement("span");
      burn.className = "ml-burn";
      const fill = document.createElement("span");
      fill.className = expiry.urgent ? "ml-burn-fill ml-burn-fill-urgent" : "ml-burn-fill";
      fill.style.width = `${(left * 100).toFixed(1)}%`;
      burn.append(fill);
      row.append(burn);
    }

    row.addEventListener("click", () => {
      if (onSelectAddress(address) === false) return;
    });
    return row;
  }

  function paintAddresses(force = false) {
    // Nothing a person can see changed: the refresher runs every ten seconds
    // and almost every pass returns the same list, so rebuilding anyway
    // would flicker a still sidebar and throw away its scroll position.
    const nowSec = Math.floor(Date.now() / 1000);
    const sorted = sortAddressesNewestFirst(addresses);
    const signature = addressSignature(sorted, nowSec);
    if (!force && signature === addressSig) return;
    addressSig = signature;

    tempList.textContent = "";
    const heading = document.createElement("p");
    heading.className = "ml-sidebar-label";
    heading.textContent = "Temporary addresses";
    const header = document.createElement("div");
    header.className = "ml-account-line ml-temp-heading";
    const create = document.createElement("button");
    create.type = "button";
    create.className = "ml-folder-row ml-address-new";
    create.setAttribute("aria-label", "New address");
    create.replaceChildren(lineIcon("plus", 18));
    create.addEventListener("click", () => onCreateAddress());
    header.append(heading, create);
    tempList.append(header);
    for (const address of sorted) tempList.append(addressRow(address, nowSec));
  }

  function renderRow(folder, account, label = folder.name) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = folder.id === activeId && (account?.id ?? null) === activeAccountId ? "ml-folder-row ml-folder-row-active" : "ml-folder-row";
    row.dataset.id = folder.id;
    const name = document.createElement("span");
    name.textContent = label;
    row.append(name);
    if (folder.unreadCount > 0) {
      const badge = document.createElement("span");
      badge.className = "ml-folder-badge";
      badge.textContent = String(folder.unreadCount);
      row.append(badge);
    }
    row.addEventListener("click", () => {
      if (account) onSelectAccount(account, folder);
      else onSelect(folder.id);
    });
    return row;
  }

  function branch(node, account, pinned = false) {
    const native = account.provider === "samuelos";
    const sortable = native && !pinned;
    const folder = { id: native || pinned ? node.id : "provider:" + node.id, name: node.name };
    if (node.unreadCount) folder.unreadCount = node.unreadCount;
    const row = renderRow(folder, sortable ? null : account, node.label);
    if (!sortable && !node.children.length) return row;
    const wrap = document.createElement("div");
    wrap.className = sortable ? "ml-ordered-folder" : "ml-fixed-folder";
    wrap.dataset.id = node.id;
    if (!node.children.length) {
      wrap.append(row);
      return wrap;
    }
    const line = document.createElement("div");
    line.className = "ml-account-line";
    wrap.append(line);
    if (!node.group) line.append(row);

    const key = JSON.stringify([account.id, node.id]);
    const children = document.createElement("div");
    children.className = "ml-folder-branch";
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "ml-account-toggle ml-branch-toggle";
    toggle.setAttribute("aria-label", node.label + " subfolders");
    function show(open) {
      children.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
      if (open && !children.childElementCount) appendFolders(children, node.children, account, node.id);
    }
    toggle.addEventListener("pointerdown", event => event.stopPropagation());
    toggle.addEventListener("click", () => {
      if (branches.has(key)) branches.delete(key);
      else branches.add(key);
      show(branches.has(key));
    });
    if (node.group) {
      const label = document.createElement("button");
      label.type = "button";
      label.className = "ml-folder-row";
      label.textContent = node.label;
      label.onclick = () => toggle.click();
      line.append(label);
    }
    line.append(toggle);
    wrap.append(children);
    show(branches.has(key));
    return wrap;
  }

  function appendFolders(panel, rows, account, parent) {
    if (!rows.length) return;
    if (account.provider !== "samuelos") {
      for (const node of rows) panel.append(branch(node, account));
      return;
    }
    const list = document.createElement("div");
    list.className = "ml-folder-list";
    panel.append(list);
    const key = parent === "root" ? "mail.folderOrder" : "mail.folderOrder." + parent;
    {
      let order = [];
      try { order = JSON.parse(localStorage.getItem(key) || "[]"); } catch { /* Use server order. */ }
      const rank = id => order.includes(id) ? order.indexOf(id) : order.length;
      rows.sort((a,b) => rank(a.id) - rank(b.id));
    }
    for (const node of rows) list.append(branch(node, account));
    makeSortable(list, {
      group: "mail-folders-" + parent,
      dragButtons: true,
      onReorder: () => localStorage.setItem(key,
        JSON.stringify([...list.children].map(row => row.dataset.id))),
    });
  }

  paintAccounts();
  paintAddresses();
  onSelectAccount("all");

  function updateFarm(visible) {
    farmUnavailable = false;
    if (!visible) {
      farm = null;
      paintAccounts();
      onFarmHidden?.();
      return;
    }
    paintAccounts();
    fetchJson(fetchImpl, "/api/mail/settings").then(({ farmLabel }) => {
      if (farmLabel && farmVisible()) {
        farm = { id: "farm", provider: "farm", email: farmLabel };
        paintAccounts();
      }
    }).catch(() => {
      farmUnavailable = farmVisible();
      paintAccounts();
    });
  }
  if (farmVisible()) updateFarm(true);
  const stopWatching = watchFarm(updateFarm);

  async function refreshAddresses() {
    const { addresses: rows } = await fetchJson(fetchImpl, "/api/tempmail/addresses");
    addresses = rows || [];
    paintAddresses();
    return addresses;
  }


  async function refreshAccounts() {
    const [native, connected] = await Promise.allSettled([
      fetchJson(fetchImpl, "/api/mail/addresses"),
      fetchJson(fetchImpl, "/api/mail/accounts"),
    ]);
    if (destroyed) return;
    if (native.status === "fulfilled" && Array.isArray(native.value?.addresses)) {
      const nativeAddresses = native.value.addresses || [];
      nativeEmail = nativeAddresses.length === 1 ? nativeAddresses[0].email : `${nativeAddresses.length} addresses`;
    }
    const connectedAccounts = connected.status === "fulfilled" && Array.isArray(connected.value?.accounts)
      ? connected.value.accounts || []
      : accounts.filter(account => account.provider !== "samuelos");
    accounts = [{ id: "samuelos", provider: "samuelos", email: nativeEmail }, ...connectedAccounts];
    if (Array.isArray(native.value?.addresses) && Array.isArray(connected.value?.accounts)) saveDirectory("accounts", accounts);
    paintAccounts();
    if (native.status === "rejected" && connected.status === "rejected") {
      console.error("mail accounts failed to load:", native.reason, connected.reason);
    }
  }

  async function refresh() {
    const [foldersResult] = await Promise.allSettled([
      fetchJson(fetchImpl, "/api/mail/folders"),
      refreshAccounts(),
    ]);
    if (destroyed) return;
    if (foldersResult.status === "rejected") throw foldersResult.reason;
    if (!Array.isArray(foldersResult.value.folders)) return;
    folders = foldersResult.value.folders;
    saveDirectory("personal", folders);
    updateMailBadge(foldersResult.value);
    paintAccounts();
  }

  refresh().catch((err) => console.error("folder sidebar failed to load:", err));
  refreshAddresses().catch((err) => console.error("temporary addresses failed to load:", err));

  function highlight(folder, account, address) {
    activeId = folder;
    activeAccountId = account;
    activeAddressId = address;
    paintAccounts();
    paintAddresses(true);
  }

  return {
    setActive(id) { highlight(id, null, null); },
    setActiveAccount(id, folder = "inbox") { highlight(folder, id, null); },
    // Forced: the highlight moved, which the list signature cannot see.
    setActiveAddress(id) { highlight(null, null, id); },
    refresh,
    refreshAddresses,
    destroy() { destroyed = true; stopWatching(); },
  };
}