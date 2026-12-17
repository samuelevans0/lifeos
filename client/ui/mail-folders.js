import { appLink } from "./app-link.js";
// The folder sidebar: Inbox and Archive first (system, undeletable), then
// custom folders, each with an unread badge. A search field pinned above
// the list. Same fetchJson/row-click convention as client/ui/tempmail-inbox.js.

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function prefetchMail(fetchImpl) {
  return fetchImpl("/api/mail/folders").catch(() => {});
}

export function mountFolderSidebar(el, { fetchImpl = fetch, onSelect, onSearch, onSelectAccount }) {
  el.textContent = "";
  el.className = "ml-sidebar";

  const searchForm = document.createElement("form");
  searchForm.className = "ml-search-form";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "ml-input";
  searchInput.placeholder = "Search mail";
  searchInput.setAttribute("aria-label", "Search SamuelOS mail");
  searchForm.append(searchInput);
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (searchInput.value.trim()) onSearch(searchInput.value.trim());
  });

  const list = document.createElement("div");
  list.className = "ml-folder-list";
  const accountsList = document.createElement("div");
  accountsList.className = "ml-account-list";

  const addForm = document.createElement("form");
  addForm.className = "ml-folder-add";
  const addInput = document.createElement("input");
  addInput.type = "text";
  addInput.className = "ml-input";
  addInput.placeholder = "New folder";
  addInput.setAttribute("aria-label", "New folder name");
  addInput.maxLength = 60;
  const addButton = document.createElement("button");
  addButton.type = "submit";
  addButton.className = "ml-btn";
  addButton.textContent = "+";
  addButton.setAttribute("aria-label", "Create folder");
  addForm.append(addInput, addButton);

  el.append(searchForm, accountsList, appLink("tempmail", "tempmail", "Temporary addresses", true), list, addForm);

  let folders = [];
  let activeId = null;
  let activeAccountId = "all";
  let accounts = [];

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
      if (onSelectAccount("all") === false) return;
      activeAccountId = "all";
      activeId = null;
      paint();
      paintAccounts();
    });
    accountsList.append(all);
    for (const account of accounts) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = activeAccountId === account.id ? "ml-folder-row ml-folder-row-active" : "ml-folder-row";
      row.classList.add("ml-account-row");
      const provider = document.createElement("span");
      provider.className = "ml-account-provider";
      provider.textContent = account.provider === "samuelos" ? "SamuelOS" : account.provider === "gmail" ? "Gmail" : "Outlook";
      const email = document.createElement("span");
      email.className = "ml-account-email";
      email.textContent = account.email;
      row.append(provider, email);
      if (account.status === "reauthorize") row.title = "Sign in again from Settings";
      row.addEventListener("click", () => {
        if (onSelectAccount(account) === false) return;
        activeAccountId = account.id;
        activeId = null;
        paint();
        paintAccounts();
      });
      accountsList.append(row);
    }
  }

  function renderRow(folder) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = folder.id === activeId ? "ml-folder-row ml-folder-row-active" : "ml-folder-row";
    row.dataset.id = folder.id;
    const name = document.createElement("span");
    name.textContent = folder.name;
    row.append(name);
    if (folder.unreadCount > 0) {
      const badge = document.createElement("span");
      badge.className = "ml-folder-badge";
      badge.textContent = String(folder.unreadCount);
      row.append(badge);
    }
    row.addEventListener("click", () => {
      if (onSelect(folder.id) === false) return;
      activeId = folder.id;
      activeAccountId = null;
      paint();
      paintAccounts();
    });
    return row;
  }

  function paint() {
    list.textContent = "";
    const heading = document.createElement("p");
    heading.className = "ml-sidebar-label";
    heading.textContent = "Folders";
    list.append(heading);
    for (const folder of folders.filter((item) => item.id !== "inbox" && item.id !== "sent")) list.append(renderRow(folder));
  }

  // Show saved mail before account discovery makes a network round trip.
  paintAccounts();
  onSelectAccount("all");

  async function refresh() {
    const { folders: rows } = await fetchJson(fetchImpl, "/api/mail/folders");
    folders = rows;
    paint();
  }

  Promise.allSettled([
    fetchJson(fetchImpl, "/api/mail/addresses"),
    fetchJson(fetchImpl, "/api/mail/accounts"),
  ]).then(([native, connected]) => {
    const addresses = native.status === "fulfilled" ? native.value.addresses || [] : [];
    const nativeEmail = addresses.length === 1 ? addresses[0].email : `${addresses.length} addresses`;
    accounts = [{ id: "samuelos", provider: "samuelos", email: nativeEmail },
      ...(connected.status === "fulfilled" ? connected.value.accounts || [] : [])];
    paintAccounts();
  }).catch((err) => console.error("mail accounts failed to load:", err));

  addForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = addInput.value.trim();
    if (!name) return;
    addButton.disabled = true;
    try {
      await fetchJson(fetchImpl, "/api/mail/folders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      addInput.value = "";
      const { folders: rows } = await fetchJson(fetchImpl, "/api/mail/folders");
      folders = rows;
      paint();
    } catch (err) {
      console.error("create folder failed:", err);
    } finally {
      addButton.disabled = false;
    }
  });

  refresh().catch((err) => console.error("folder sidebar failed to load:", err));

  return {
    setActive(id) { activeId = id; paint(); },
    refresh,
    destroy() {},
  };
}
