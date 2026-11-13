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

export function mountFolderSidebar(el, { fetchImpl = fetch, onSelect, onSearch }) {
  el.textContent = "";
  el.className = "ml-sidebar";

  const searchForm = document.createElement("form");
  searchForm.className = "ml-search-form";
  const searchInput = document.createElement("input");
  searchInput.type = "search";
  searchInput.className = "ml-input";
  searchInput.placeholder = "Search mail";
  searchForm.append(searchInput);
  searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (searchInput.value.trim()) onSearch(searchInput.value.trim());
  });

  const list = document.createElement("div");
  list.className = "ml-folder-list";

  const addForm = document.createElement("form");
  addForm.className = "ml-folder-add";
  const addInput = document.createElement("input");
  addInput.type = "text";
  addInput.className = "ml-input";
  addInput.placeholder = "New folder";
  addInput.maxLength = 60;
  const addButton = document.createElement("button");
  addButton.type = "submit";
  addButton.className = "ml-btn";
  addButton.textContent = "+";
  addForm.append(addInput, addButton);

  el.append(searchForm, list, addForm);

  let folders = [];
  let activeId = null;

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
      activeId = folder.id;
      onSelect(folder.id);
      paint();
    });
    return row;
  }

  function paint() {
    list.textContent = "";
    for (const folder of folders) list.append(renderRow(folder));
  }

  async function refresh() {
    const { folders: rows } = await fetchJson(fetchImpl, "/api/mail/folders");
    folders = rows;
    if (!activeId && folders.length) activeId = folders[0].id;
    paint();
    if (activeId) onSelect(activeId);
  }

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
