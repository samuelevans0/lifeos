import { key as accountKey } from "../core/account.js";
import { bulletsFromText, cleanBullets, lessonKey, MAX_LEVEL } from "../core/learn-model.js";

const SAVE_DELAY = 350;
const markers = ["•", "◦", "▪", "▫"];
const drafts = new Map();
const closing = new Map();
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function readDraft(key) {
  if (drafts.has(key)) return drafts.get(key);
  try {
    const draft = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(draft?.base) && Array.isArray(draft?.items)) return draft;
  } catch {
    // The in-memory draft also works when storage is disabled.
  }
  return null;
}

function writeDraft(key, draft) {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft));
    else localStorage.removeItem(key);
  } catch {
    // Keep the draft available for the rest of this session.
  }
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(text, action) {
  const node = element("button", "", text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

export async function mountNotes(container, model, course, lesson) {
  const key = accountKey(`learn.draft.${lessonKey(course.id, lesson.id)}`);
  const load = () => model.note(course.id, lesson.id);
  await closing.get(key);

  let base;
  let loadFailed = false;
  try {
    base = await load();
  } catch {
    base = [];
    loadFailed = true;
  }

  const draft = readDraft(key);
  let items = draft?.items || base;
  let attempted = draft?.attempted ?? null;
  let conflict = draft && !loadFailed && !same(base, draft.base) && !same(base, items) &&
    !same(base, attempted) ? base : null;
  base = draft?.base || base;
  let dirty = Boolean(draft);
  let destroyed = false;
  let saving;
  let timer;
  let revision = 0;
  let active = 0;
  let composing = false;
  let readVersion = 0;
  items = items.length ? items.map((item) => ({ ...item })) : [{ text: "", level: 0 }];

  const section = element("section", "learn-notes");
  const title = element("h2", "", "Notes");
  const toolbar = element("div", "learn-notes-toolbar");
  const list = element("ul", "learn-notes-list");
  list.setAttribute("role", "list");
  const footer = element("div", "learn-notes-footer");
  const status = element("span", "learn-notes-status");
  status.setAttribute("role", "status");
  const indent = button("Indent", () => changeIndent(1));
  const outdent = button("Outdent", () => changeIndent(-1));
  const retry = button("Retry", () => dirty ? flush() : refresh());
  const keep = button("Keep my changes", () => resolveConflict(true));
  const useRemote = button("Use synced note", () => resolveConflict(false));

  for (const control of [outdent, indent]) {
    control.addEventListener("pointerdown", (event) => event.preventDefault());
  }
  toolbar.append(outdent, indent);
  footer.append(status, retry, keep, useRemote);
  section.append(title, toolbar, list, footer);
  container.replaceChildren(section);

  function show(message, canRetry = false) {
    status.textContent = message;
    retry.hidden = !canRetry;
    keep.hidden = useRemote.hidden = !conflict;
  }

  function subtreeEnd() {
    let after = active + 1;
    while (after < items.length && items[after].level > items[active].level) after++;
    return after;
  }

  function updateControls() {
    const level = items[active].level;
    outdent.disabled = level === 0;
    indent.disabled = active === 0 || level > items[active - 1].level ||
      items.slice(active, subtreeEnd()).some((item) => item.level === MAX_LEVEL);
  }

  function render(caret) {
    const focus = document.activeElement;
    const wasEditing = list.contains(focus);
    const position = caret ?? (wasEditing ? focus.selectionStart : null);
    active = Math.min(active, items.length - 1);
    const rows = items.map(({ text, level }, index) => {
      const row = element("li", `learn-note-row learn-note-level-${level}`);
      const marker = element("span", "learn-note-marker", markers[level]);
      marker.setAttribute("aria-hidden", "true");
      const input = element("textarea", "learn-note-input");
      input.rows = 1;
      input.value = text;
      input.dataset.index = index;
      input.setAttribute("aria-label", `Bullet ${index + 1}, level ${level + 1}`);
      if (index === 0) input.placeholder = "Add a note";
      row.append(marker, input);
      return row;
    });
    list.replaceChildren(...rows);
    updateControls();
    if (position !== null) focusBullet(position);
  }

  function focusBullet(caret, end = caret) {
    const input = list.children[active].lastElementChild;
    input.focus();
    if (caret != null) input.setSelectionRange(caret, end);
  }

  function saveSoon() {
    clearTimeout(timer);
    if (!conflict) timer = setTimeout(flush, SAVE_DELAY);
  }

  function preserveDraft() {
    writeDraft(key, { base, items: cleanBullets(items), attempted });
  }

  function edited() {
    revision++;
    dirty = true;
    preserveDraft();
    show(conflict ? "This note changed on another device." : "Saving…");
    saveSoon();
  }

  function acceptRemote(remote) {
    const focused = list.contains(document.activeElement);
    const selection = focused && [document.activeElement.selectionStart, document.activeElement.selectionEnd];
    base = remote;
    items = remote.length ? remote.map((item) => ({ ...item })) : [{ text: "", level: 0 }];
    dirty = false;
    conflict = null;
    attempted = null;
    clearTimeout(timer);
    writeDraft(key, null);
    render();
    if (selection) focusBullet(...selection);
    show(items.some(({ text }) => text.trim()) ? "Saved on this device" : "");
  }

  function resolveConflict(keepLocal) {
    if (!conflict) return;
    const remote = conflict;
    if (!keepLocal) {
      acceptRemote(remote);
      return;
    }
    base = remote;
    conflict = null;
    attempted = null;
    edited();
    flush();
  }

  async function savePending() {
    while (dirty && !conflict) {
      const atRevision = revision;
      const snapshot = cleanBullets(items);
      try {
        const stored = await load();
        if (!same(stored, base) && !same(stored, snapshot) && !same(stored, attempted)) {
          conflict = stored;
          show("This note changed on another device.");
          return;
        }
        if (atRevision !== revision) continue;
        if (attempted || !same(stored, snapshot)) {
          // A write can update the local record before its outbox entry fails.
          // Preserve the attempted snapshot so retry can queue it again.
          base = stored;
          const isRetry = attempted !== null;
          attempted = snapshot;
          preserveDraft();
          await model.saveNote(course.id, lesson.id, snapshot, isRetry);
        }
      } catch {
        show("Couldn’t save this note.", true);
        return;
      }

      base = snapshot;
      attempted = null;
      if (atRevision === revision) {
        dirty = false;
        writeDraft(key, null);
        show(snapshot.length ? "Saved on this device" : "");
      } else {
        preserveDraft();
      }
    }
  }

  function flush() {
    clearTimeout(timer);
    if (!saving && dirty && !conflict) {
      saving = savePending().finally(() => { saving = null; });
    }
    return saving;
  }

  async function refresh() {
    const version = ++readVersion;
    if (saving) await saving;
    if (destroyed || composing || version !== readVersion) return;
    const atRevision = revision;
    const priorBase = base;
    try {
      const remote = await load();
      if (destroyed || composing || saving || version !== readVersion || priorBase !== base) return;
      if (dirty) {
        if (same(remote, base) || same(remote, attempted)) {
          if (conflict) {
            conflict = null;
            show("Saving…");
            saveSoon();
          }
        } else if (!attempted && atRevision === revision && same(remote, cleanBullets(items))) {
          base = remote;
          dirty = false;
          conflict = null;
          clearTimeout(timer);
          writeDraft(key, null);
          show(remote.length ? "Saved on this device" : "");
        } else {
          conflict = remote;
          show("This note changed on another device.");
        }
      } else if (atRevision === revision && !same(remote, base)) {
        acceptRemote(remote);
      } else {
        show(remote.length ? "Saved on this device" : "");
      }
    } catch {
      if (!destroyed && version === readVersion && !dirty) show("Couldn’t load this note.", true);
    }
  }

  function changeIndent(direction) {
    if (direction > 0 ? indent.disabled : outdent.disabled) return false;
    const input = list.children[active].lastElementChild;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const after = subtreeEnd();
    for (let index = active; index < after; index++) items[index].level += direction;
    render(start);
    focusBullet(start, end);
    edited();
    return true;
  }

  function split(input) {
    const { selectionStart, selectionEnd, value } = input;
    items[active].text = value.slice(0, selectionStart);
    active++;
    items.splice(active, 0, { text: value.slice(selectionEnd), level: items[active - 1].level });
    render(0);
    edited();
  }

  function join(input) {
    if (active === 0 || input.selectionStart !== 0 || input.selectionEnd !== 0) return false;
    const previous = items[active - 1];
    const caret = previous.text.length;
    previous.text += items[active].text;
    items.splice(active--, 1);
    for (let index = active + 1; index < items.length; index++) {
      if (items[index].level <= items[index - 1].level + 1) break;
      items[index].level = items[index - 1].level + 1;
    }
    render(caret);
    edited();
    return true;
  }

  function paste(event) {
    const text = event.clipboardData?.getData("text/plain");
    if (!text || !/\r|\n/.test(text)) return;
    const input = event.target;
    const level = items[active].level;
    const incoming = bulletsFromText(text.replace(/\r\n?/g, "\n"), level);
    if (!incoming.length) return;
    event.preventDefault();
    incoming[0].text = input.value.slice(0, input.selectionStart) + incoming[0].text;
    incoming[0].level = level;
    const caret = incoming.at(-1).text.length;
    incoming.at(-1).text += input.value.slice(input.selectionEnd);
    for (let index = 1; index < incoming.length; index++) {
      incoming[index].level = Math.min(incoming[index].level, incoming[index - 1].level + 1);
    }
    items.splice(active, 1, ...incoming);
    active += incoming.length - 1;
    render(caret);
    edited();
  }

  list.addEventListener("focusin", (event) => {
    active = Number(event.target.dataset.index);
    updateControls();
  });
  list.addEventListener("input", (event) => {
    items[active].text = event.target.value;
    edited();
  });
  list.addEventListener("compositionstart", () => { composing = true; });
  list.addEventListener("compositionend", () => { composing = false; });
  list.addEventListener("keydown", (event) => {
    if (event.isComposing || composing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      split(event.target);
    } else if (event.key === "Backspace") {
      if (join(event.target)) event.preventDefault();
    } else if (event.key === "Tab") {
      if (changeIndent(event.shiftKey ? -1 : 1)) event.preventDefault();
    }
  });
  list.addEventListener("beforeinput", (event) => {
    if (event.defaultPrevented || event.isComposing || composing || !event.cancelable) return;
    if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") {
      event.preventDefault();
      split(event.target);
    } else if (event.inputType === "deleteContentBackward" && join(event.target)) {
      event.preventDefault();
    }
  });
  list.addEventListener("paste", paste);
  window.addEventListener("pagehide", flush);
  render();
  if (conflict) show("This note changed on another device.");
  else if (dirty) {
    show("Saving…");
    saveSoon();
  } else if (loadFailed) show("Couldn’t load this note.", true);
  else show(base.length ? "Saved on this device" : "");

  return {
    destroy() {
      if (destroyed) return closing.get(key);
      destroyed = true;
      window.removeEventListener("pagehide", flush);
      const pending = flush();
      if (pending) {
        closing.set(key, pending);
        pending.finally(() => {
          if (closing.get(key) === pending) closing.delete(key);
        });
      }
      section.remove();
      return pending;
    },
    refresh,
  };
}
