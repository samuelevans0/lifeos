//
// The note body: a contenteditable region where the line holding the caret
// shows raw markdown text, and every other line shows it rendered --
// Obsidian's live-preview trick, hand-rolled. See this project's plan
// (docs/superpowers/plans/2026-08-29-samuelos-notes-app.md, Task 3) for the
// full mechanics and the documented click-lands-at-end-of-line
// simplification.

import { parseLine } from "../core/markdown.js";

function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

// Builds one line's RENDERED form. createElement/textContent only, never
// innerHTML -- a note's body is user-authored text that could contain
// anything, including something that looks like HTML.
export function renderLineInto(container, rawText) {
  container.textContent = "";
  container.className = "note-line";
  container.dataset.raw = rawText;
  const { block, content, inline, number } = parseLine(rawText);

  if (block === "hr") {
    container.append(el("hr", "note-hr"));
    return;
  }
  if (block === "h1" || block === "h2" || block === "h3") {
    container.classList.add(`note-${block}`);
  } else if (block === "ul") {
    container.classList.add("note-li", "note-li-bullet");
  } else if (block === "ol") {
    container.classList.add("note-li", "note-li-number");
    const marker = el("span", "note-li-marker");
    marker.textContent = `${number}.`;
    container.append(marker);
  } else if (block === "quote") {
    container.classList.add("note-quote");
  }

  if (content === "" && inline.every((t) => t.text === "")) {
    // An empty line still needs height to click into -- the standard
    // contenteditable trick for a block with no text content.
    container.append(document.createElement("br"));
    return;
  }

  for (const token of inline) {
    if (token.type === "text") {
      container.append(document.createTextNode(token.text));
    } else if (token.type === "bold") {
      const b = el("strong"); b.textContent = token.text; container.append(b);
    } else if (token.type === "italic") {
      const i = el("em"); i.textContent = token.text; container.append(i);
    } else if (token.type === "code") {
      const c = el("code"); c.textContent = token.text; container.append(c);
    } else if (token.type === "link") {
      const a = el("a", "note-link");
      a.textContent = token.text;
      a.href = token.href;
      // The container's own mousedown handler decides whether this is a
      // navigate (modifier-click) or an edit (plain click) -- the anchor's
      // default behavior is suppressed unconditionally so a plain click near
      // it never navigates away mid-edit.
      a.addEventListener("click", (e) => e.preventDefault());
      container.append(a);
    }
  }
}

// The RAW form: exactly the line's source text, one text node, no markup --
// what makes character-offset caret math trivial (offset into the DOM text
// node IS the offset into the raw string).
function renderRaw(container, rawText) {
  container.textContent = "";
  container.className = "note-line note-line-active";
  container.dataset.raw = rawText;
  container.append(document.createTextNode(rawText));
}

function lineText(div) {
  return div.classList.contains("note-line-active") ? div.textContent : (div.dataset.raw ?? div.textContent);
}

function caretOffsetIn(div) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  if (!div.contains(range.startContainer)) return 0;
  return range.startOffset;
}

function setCaret(div, offset) {
  const textNode = div.firstChild ?? div.appendChild(document.createTextNode(""));
  const clamped = Math.max(0, Math.min(offset, textNode.textContent?.length ?? 0));
  const range = document.createRange();
  range.setStart(textNode, clamped);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

export function mountNoteEditor(container, { title = "", text = "", onChange }) {
  container.textContent = "";
  container.className = "note-editor";

  const titleInput = document.createElement("input");
  titleInput.type = "text";
  titleInput.className = "note-title-input";
  titleInput.placeholder = "Untitled";
  titleInput.value = title;

  const body = el("div", "note-body");
  body.contentEditable = "true";
  body.spellcheck = true;

  container.append(titleInput, body);

  let activeDiv = null;
  let debounceTimer = null;

  function currentText() {
    return Array.from(body.children).map(lineText).join("\n");
  }

  function fireChange() {
    onChange({ title: titleInput.value, text: currentText() });
  }

  function scheduleChange() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(fireChange, 500);
  }

  function activate(div) {
    if (activeDiv === div) return;
    if (activeDiv && activeDiv.isConnected) renderLineInto(activeDiv, lineText(activeDiv));
    activeDiv = div;
    renderRaw(div, lineText(div));
    // The mousedown handler deliberately suppresses the browser's default
    // contenteditable behavior so it cannot create uncontrolled nodes. That
    // also suppresses its normal focus transfer, so make the handoff
    // explicit before setCaret() puts the selection in this raw line.
    body.focus({ preventScroll: true });
  }

  function lineDivAt(node) {
    let n = node;
    while (n && n !== body) {
      if (n.nodeType === 1 && n.parentElement === body) return n;
      n = n.parentNode;
    }
    return null;
  }

  const initialLines = (text || "").split("\n");
  for (const line of initialLines.length ? initialLines : [""]) {
    const div = document.createElement("div");
    renderLineInto(div, line);
    body.append(div);
  }

  body.addEventListener("mousedown", (e) => {
    const link = e.target.closest("a");
    if (link && (e.metaKey || e.ctrlKey)) {
      window.open(link.href, "_blank", "noopener");
      e.preventDefault();
      return;
    }
    // Falls back to the LAST line when the click lands on blank space inside
    // body rather than on any specific .note-line -- a short note's content
    // is usually much shorter than the editor's clickable height, so most
    // real clicks land below the last line, not on it. Without this
    // fallback that click was a silent no-op: nothing activated, and the
    // browser's own native contenteditable editing took over uncontrolled
    // (since body itself is contentEditable), corrupting the line structure
    // this whole file depends on -- the exact shape of "nothing saves and no
    // formatting."
    const div = lineDivAt(e.target) || body.lastElementChild;
    if (!div) return;
    e.preventDefault();
    activate(div);
    setCaret(div, lineText(div).length);
  });

  body.addEventListener("input", scheduleChange);

  // The other half of activate()'s render-on-leave: activate() only fires
  // from a mousedown ON A DIFFERENT LINE INSIDE body, so it never covers the
  // far more common case of leaving the editor entirely -- clicking the
  // title field, Close, Delete, or a different note in the sidebar. Without
  // this, whatever line last had the caret stayed in raw form forever: the
  // text was still saved correctly (scheduleChange reads raw text
  // regardless of render state), but it visually never rendered, which is
  // indistinguishable from "nothing works" to whoever's looking at it.
  body.addEventListener("blur", () => {
    if (activeDiv && activeDiv.isConnected) {
      renderLineInto(activeDiv, lineText(activeDiv));
      activeDiv = null;
    }
  });

  body.addEventListener("keydown", (e) => {
    if (!activeDiv) return;
    if (e.key === "Enter") {
      e.preventDefault();
      const raw = lineText(activeDiv);
      const offset = caretOffsetIn(activeDiv);
      const before = raw.slice(0, offset);
      const after = raw.slice(offset);
      const leavingDiv = activeDiv;
      const newDiv = document.createElement("div");
      leavingDiv.after(newDiv);
      activeDiv = newDiv;
      renderRaw(newDiv, after);
      // The line being left is no longer the caret's line -- render it, the
      // same as activate() does for any other line the caret moves off of.
      // A prior version left it in raw form here, so a line never actually
      // rendered until some LATER click happened to land on it directly.
      renderLineInto(leavingDiv, before);
      setCaret(newDiv, 0);
      scheduleChange();
      return;
    }
    if (e.key === "Backspace" && caretOffsetIn(activeDiv) === 0) {
      const prev = activeDiv.previousElementSibling;
      if (!prev) return; // first line: nothing to merge into
      e.preventDefault();
      const prevRaw = lineText(prev);
      const joinAt = prevRaw.length;
      const merged = prevRaw + lineText(activeDiv);
      activeDiv.remove();
      activeDiv = prev;
      renderRaw(prev, merged);
      setCaret(prev, joinAt);
      scheduleChange();
    }
  });

  titleInput.addEventListener("input", scheduleChange);

  return {
    flush() {
      clearTimeout(debounceTimer);
      fireChange();
    },
    destroy() {
      clearTimeout(debounceTimer);
    },
  };
}
