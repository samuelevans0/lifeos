import { folderPaths } from "./mail-folder-tree.js";
import { cachedDirectory, saveDirectory } from "./mail-cache.js";
// A destination belongs to one mailbox, even in the combined inbox.
export function moveButton(fetchImpl, mailbox, move) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ml-btn";
  button.textContent = "Move";
  button.setAttribute("aria-label", "Move to folder");
  button.addEventListener("click", async () => {
    const accountId = mailbox();
    const dialog = document.createElement("dialog");
    dialog.className = "ml-move";
    dialog.setAttribute("aria-label", "Move to folder");
    const title = document.createElement("h2");
    title.textContent = "Move to folder";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const cancel = document.createElement("button");
    cancel.className = "ml-btn";
    cancel.textContent = "Cancel";
    cancel.onclick = () => dialog.close();
    const options = document.createElement("div");
    dialog.append(title, status, options, cancel);
    button.closest(".ml-panel").append(dialog);
    dialog.addEventListener("close", () => dialog.remove());
    dialog.addEventListener("keydown", e => e.stopPropagation());
    dialog.showModal();
    if (accountId === undefined) {
      status.textContent = "Select conversations from one account.";
      return;
    }
    const key = accountId ? "move:" + accountId : "personal";
    function show(folders) {
      options.replaceChildren();
      status.textContent = folders.length ? "" : "No folders available.";
      for (const folder of folderPaths(folders)) {
        const item = document.createElement("button");
        item.className = "ml-btn";
        item.textContent = folder.path;
        item.onclick = async () => {
          options.inert = true;
          try {
            await move(folder.id);
            dialog.close();
          } catch {
            options.inert = false;
            status.textContent = "Couldn’t move mail. Try again.";
          }
        };
        options.append(item);
      }
    }
    const saved = cachedDirectory(key);
    if (saved.length) show(saved);
    try {
      const res = await fetchImpl(accountId ? "/api/mail/accounts/" + encodeURIComponent(accountId) + "/folders" : "/api/mail/folders");
      if (!res.ok) throw new Error();
      const { folders } = await res.json();
      if (!dialog.open || !Array.isArray(folders)) return;
      saveDirectory(key, folders);
      if (!options.inert) show(folders);
    } catch {
      status.textContent = "Couldn’t load folders. Close and retry.";
    }
  });
  return button;
}
