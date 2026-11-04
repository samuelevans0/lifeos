//
// The note body: a contenteditable region where the line holding the caret
// shows raw markdown text, and every other line shows it rendered --
// Obsidian's live-preview trick, hand-rolled. See this project's plan
// (docs/superpowers/plans/2026-08-29-samuelos-notes-app.md, Task 3) for the
// full mechanics. Pointer selection is handled deliberately below so the
// controlled line structure still feels like a normal desktop editor.

import { nextListItemPrefix, parseLine, toggleTaskLine } from "../core/markdown.js";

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
  delete container.dataset.headingLevel;
  delete container.dataset.markupLength;
  delete container.dataset.marker;
  const { block, content, inline, number, checked } = parseLine(rawText);

  if (block === "hr") {
    container.append(el("hr", "note-hr"));
    return;
  }
  if (block === "h1" || block === "h2" || block === "h3") {
    container.classList.add(`note-${block}`);
    container.dataset.headingLevel = block.slice(1);
    const fold = el("button", "note-heading-fold");
    fold.type = "button";
    fold.textContent = "⌄";
    fold.setAttribute("aria-label", "Collapse heading");
    fold.setAttribute("aria-expanded", "true");
    container.append(fold);
  } else if (block === "ul") {
    container.classList.add("note-li", "note-li-bullet");
  } else if (block === "task") {
    container.classList.add("note-li", "note-li-task");
    if (checked) container.classList.add("note-task-done");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "note-task-checkbox";
    checkbox.checked = checked;
    checkbox.tabIndex = -1;
    checkbox.setAttribute("aria-label", "Toggle task");
    container.append(checkbox);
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
function markupPrefix(rawText, block) {
  if (block === "h1" || block === "h2" || block === "h3") return rawText.match(/^#{1,3} /)?.[0] || "";
  if (block === "task") return parseLine(rawText).taskPrefix || "";
  if (block === "ul") return rawText.match(/^[-*] /)?.[0] || "";
  if (block === "ol") return rawText.match(/^\d+\. /)?.[0] || "";
  if (block === "quote") return rawText.match(/^> /)?.[0] || "";
  return "";
}

function renderRaw(container, rawText) {
  container.textContent = "";
  container.className = "note-line note-line-active";
  container.dataset.raw = rawText;
  // Keep the line's visual role while its Markdown source is editable. The
  // syntax stays present for deliberate edits to `#`, `-`, or `[ ]`, but a
  // heading does not suddenly become ordinary paragraph text mid-sentence.
  const { block, checked } = parseLine(rawText);
  if (block === "h1" || block === "h2" || block === "h3") {
    container.classList.add(`note-${block}`);
  } else if (block === "ul") {
    container.classList.add("note-li", "note-li-bullet");
  } else if (block === "ol") {
    container.classList.add("note-li", "note-li-number");
  } else if (block === "task") {
    container.classList.add("note-li", "note-li-task");
    if (checked) container.classList.add("note-task-done");
  } else if (block === "quote") {
    container.classList.add("note-quote");
  }
  const prefix = markupPrefix(rawText, block);
  if (!prefix) {
    container.append(document.createTextNode(rawText));
    return;
  }

  container.dataset.markupLength = String(prefix.length);
  if (block === "ol") container.dataset.marker = prefix.trim();
  const source = el("span", "note-markup");
  source.textContent = prefix;
  container.append(source);
  if (block === "task") {
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "note-task-checkbox";
    checkbox.checked = checked;
    checkbox.tabIndex = -1;
    checkbox.setAttribute("aria-label", "Toggle task");
    container.append(checkbox);
  }
  const content = el("span", "note-active-content");
  content.textContent = rawText.slice(prefix.length);
  container.append(content);
}

function lineText(div) {
  return div.classList.contains("note-line-active") ? div.textContent : (div.dataset.raw ?? div.textContent);
}

function caretOffsetIn(div) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  if (!div.contains(range.startContainer)) return 0;
  const before = document.createRange();
  before.selectNodeContents(div);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString().length;
}

function setCaret(div, offset) {
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) textNodes.push(node);
  const textLength = textNodes.reduce((sum, node) => sum + node.textContent.length, 0);
  const clamped = Math.max(0, Math.min(offset, textLength));
  let remaining = clamped;
  let textNode = textNodes.at(-1);
  for (const node of textNodes) {
    if (remaining <= node.textContent.length) { textNode = node; break; }
    remaining -= node.textContent.length;
  }
  if (!textNode) textNode = div.appendChild(document.createTextNode(""));
  const range = document.createRange();
  range.setStart(textNode, Math.min(remaining, textNode.textContent.length));
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function rangeAtPoint(x, y) {
  if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
  const position = document.caretPositionFromPoint?.(x, y);
  if (!position) return null;
  const range = document.createRange();
  range.setStart(position.offsetNode, position.offset);
  range.collapse(true);
  return range;
}

export function mountNoteEditor(container, { title = "", text = "", foldedHeadings = [], onChange }) {
  container.textContent = "";
  // Keep notes.js's structural mount class: the editor layout's height and
  // mobile overflow rules target .notes-editor-mount. Replacing className
  // here removes that scroll container entirely.
  container.classList.add("note-editor");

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
  let selectionAnchor = null;
  const foldedHeadingKeys = new Set(foldedHeadings.filter((key) => typeof key === "string"));

  function currentText() {
    return Array.from(body.children).map(lineText).join("\n");
  }

  function fireChange() {
    refreshHeadingKeys();
    return onChange({ title: titleInput.value, text: currentText(), foldedHeadings: [...foldedHeadingKeys] });
  }

  function scheduleChange() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { void fireChange(); }, 500);
  }

  function activate(div) {
    if (activeDiv === div) return;
    if (activeDiv && activeDiv.isConnected) renderLineInto(activeDiv, lineText(activeDiv));
    // Editing a folded heading should reveal the section first; otherwise the
    // caret changes the heading while its own content remains hidden.
    const wasFolded = foldedHeadingKeys.delete(div.dataset.foldKey);
    activeDiv = div;
    renderRaw(div, lineText(div));
    // The mousedown handler deliberately suppresses the browser's default
    // contenteditable behavior so it cannot create uncontrolled nodes. That
    // also suppresses its normal focus transfer, so make the handoff
    // explicit before setCaret() puts the selection in this raw line.
    body.focus({ preventScroll: true });
    if (wasFolded) applyFolds();
  }

  function editMarkup() {
    const length = Number(activeDiv?.dataset.markupLength || 0);
    if (!activeDiv || length === 0 || activeDiv.classList.contains("note-line-editing-markup")) return false;
    activeDiv.classList.add("note-line-editing-markup");
    setCaret(activeDiv, 0);
    return true;
  }

  function lineDivAt(node) {
    let n = node;
    while (n && n !== body) {
      if (n.nodeType === 1 && n.parentElement === body) return n;
      n = n.parentNode;
    }
    return null;
  }

  function selectToPoint(anchor, x, y) {
    const end = rangeAtPoint(x, y);
    if (!end || !body.contains(end.startContainer)) return false;
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(anchor.cloneRange());
    if (typeof selection.extend === "function") {
      selection.extend(end.startContainer, end.startOffset);
    } else {
      const range = document.createRange();
      range.setStart(anchor.startContainer, anchor.startOffset);
      range.setEnd(end.startContainer, end.startOffset);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return true;
  }

  function selectedOffsetsIn(div) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!div.contains(range.startContainer) || !div.contains(range.endContainer)) return null;
    const offsetBefore = (node, offset) => {
      const before = document.createRange();
      before.selectNodeContents(div);
      before.setEnd(node, offset);
      return before.toString().length;
    };
    return {
      start: offsetBefore(range.startContainer, range.startOffset),
      end: offsetBefore(range.endContainer, range.endOffset),
    };
  }

  function insertPlainText(text) {
    if (!activeDiv) activate(body.lastElementChild);
    if (!activeDiv) return;

    const raw = lineText(activeDiv);
    const selected = selectedOffsetsIn(activeDiv);
    const start = selected ? Math.min(selected.start, selected.end) : caretOffsetIn(activeDiv);
    const end = selected ? Math.max(selected.start, selected.end) : start;
    const before = raw.slice(0, start);
    const after = raw.slice(end);
    const lines = text.replace(/\r\n?/g, "\n").split("\n");

    if (lines.length === 1) {
      renderRaw(activeDiv, before + lines[0] + after);
      setCaret(activeDiv, before.length + lines[0].length);
      scheduleChange();
      return;
    }

    const first = activeDiv;
    renderLineInto(first, before + lines[0]);
    let previous = first;
    for (const line of lines.slice(1, -1)) {
      const div = document.createElement("div");
      renderLineInto(div, line);
      previous.after(div);
      previous = div;
    }

    const last = document.createElement("div");
    previous.after(last);
    activeDiv = last;
    renderRaw(last, lines.at(-1) + after);
    setCaret(last, lines.at(-1).length);
    scheduleChange();
  }

  function headingLevel(div) {
    return Number(div.dataset.headingLevel || 0);
  }

  // A heading's source plus its occurrence number is stable across reopening
  // the note, while still allowing two headings with the same title to fold
  // independently. It intentionally lives in the note body rather than only
  // in this editor instance.
  function refreshHeadingKeys() {
    const counts = new Map();
    const currentKeys = new Set();
    for (const line of body.children) {
      const raw = lineText(line);
      const { block } = parseLine(raw);
      if (!/^h[1-3]$/.test(block)) {
        delete line.dataset.headingLevel;
        delete line.dataset.foldKey;
        continue;
      }
      const occurrence = counts.get(raw) || 0;
      counts.set(raw, occurrence + 1);
      const key = `${raw}\u0000${occurrence}`;
      line.dataset.headingLevel = block.slice(1);
      line.dataset.foldKey = key;
      currentKeys.add(key);
    }
    for (const key of foldedHeadingKeys) {
      if (!currentKeys.has(key)) foldedHeadingKeys.delete(key);
    }
  }

  function applyFolds() {
    refreshHeadingKeys();
    let foldedLevel = 0;
    for (const line of body.children) {
      const level = headingLevel(line);
      if (level && foldedLevel && level <= foldedLevel) foldedLevel = 0;
      line.hidden = Boolean(foldedLevel);
      if (level && foldedHeadingKeys.has(line.dataset.foldKey)) foldedLevel = level;
      const button = line.querySelector(".note-heading-fold");
      if (button) {
        const isFolded = foldedHeadingKeys.has(line.dataset.foldKey);
        button.textContent = isFolded ? "›" : "⌄";
        button.setAttribute("aria-label", isFolded ? "Expand heading" : "Collapse heading");
        button.setAttribute("aria-expanded", String(!isFolded));
      }
    }
  }

  const initialLines = (text || "").split("\n");
  for (const line of initialLines.length ? initialLines : [""]) {
    const div = document.createElement("div");
    renderLineInto(div, line);
    body.append(div);
  }
  applyFolds();

  body.addEventListener("mousedown", (e) => {
    const headingFold = e.target.closest(".note-heading-fold");
    if (headingFold) {
      const div = lineDivAt(headingFold);
      if (div) {
        refreshHeadingKeys();
        const key = div.dataset.foldKey;
        if (foldedHeadingKeys.has(key)) foldedHeadingKeys.delete(key);
        else foldedHeadingKeys.add(key);
        applyFolds();
        fireChange();
      }
      e.preventDefault();
      return;
    }
    const taskCheckbox = e.target.closest(".note-task-checkbox");
    if (taskCheckbox) {
      const div = lineDivAt(taskCheckbox);
      if (div) {
        const toggled = toggleTaskLine(lineText(div));
        renderLineInto(div, toggled);
        scheduleChange();
      }
      e.preventDefault();
      return;
    }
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
    // On a phone there is no Home key. A tap in the line's leading gutter is
    // the equivalent direct gesture for editing its hidden Markdown marker.
    const wantsMarkup = e.clientX - div.getBoundingClientRect().left < 40;
    activate(div);
    if (wantsMarkup && editMarkup()) return;
    // Activating a line replaces its rendered DOM, so the browser cannot
    // reliably place the caret itself. Put a range at the exact pointer
    // location, then extend it while dragging to retain normal desktop text
    // selection without allowing uncontrolled editor nodes.
    const point = rangeAtPoint(e.clientX, e.clientY);
    if (point && div.contains(point.startContainer)) {
      selectionAnchor = point.cloneRange();
      selectToPoint(selectionAnchor, e.clientX, e.clientY);
    } else {
      setCaret(div, lineText(div).length);
      selectionAnchor = window.getSelection()?.getRangeAt(0).cloneRange() || null;
    }
  });

  function onPointerMove(e) {
    if (!selectionAnchor || !(e.buttons & 1)) return;
    selectToPoint(selectionAnchor, e.clientX, e.clientY);
  }
  function onPointerUp() { selectionAnchor = null; }
  document.addEventListener("mousemove", onPointerMove);
  document.addEventListener("mouseup", onPointerUp);

  body.addEventListener("input", scheduleChange);

  // Obsidian puts both HTML and Markdown on the clipboard. Letting the
  // browser paste the HTML into contenteditable creates arbitrary nested
  // nodes, so the editor loses its line boundaries. Insert Markdown as
  // managed lines instead.
  body.addEventListener("paste", (e) => {
    e.preventDefault();
    insertPlainText(e.clipboardData?.getData("text/plain") || "");
  });

  body.addEventListener("cut", (e) => {
    const selected = activeDiv && selectedOffsetsIn(activeDiv);
    if (!selected) {
      // A cross-line selection may include rendered preview nodes. Do not let
      // contenteditable delete those into an uncontrolled DOM shape; copy it
      // safely instead. Same-line cuts below retain ordinary edit behavior.
      e.preventDefault();
      e.clipboardData?.setData("text/plain", window.getSelection()?.toString() || "");
      return;
    }
    if (selected.start === selected.end) return;
    e.preventDefault();
    const start = Math.min(selected.start, selected.end);
    const end = Math.max(selected.start, selected.end);
    e.clipboardData?.setData("text/plain", lineText(activeDiv).slice(start, end));
    insertPlainText("");
  });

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

  function onSelectionChange() {
    if (!activeDiv?.classList.contains("note-line-editing-markup")) return;
    const markupLength = Number(activeDiv.dataset.markupLength || 0);
    if (caretOffsetIn(activeDiv) <= markupLength) return;
    const offset = caretOffsetIn(activeDiv);
    activeDiv.classList.remove("note-line-editing-markup");
    setCaret(activeDiv, offset);
  }
  document.addEventListener("selectionchange", onSelectionChange);

  body.addEventListener("keydown", (e) => {
    if (!activeDiv) return;
    if (e.key === "Home" && editMarkup()) {
      e.preventDefault();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const raw = lineText(activeDiv);
      const offset = caretOffsetIn(activeDiv);
      const before = raw.slice(0, offset);
      const after = raw.slice(offset);
      const continuation = nextListItemPrefix(raw);
      const leavingDiv = activeDiv;
      const newDiv = document.createElement("div");
      leavingDiv.after(newDiv);
      activeDiv = newDiv;
      renderRaw(newDiv, continuation + after);
      // The line being left is no longer the caret's line -- render it, the
      // same as activate() does for any other line the caret moves off of.
      // A prior version left it in raw form here, so a line never actually
      // rendered until some LATER click happened to land on it directly.
      renderLineInto(leavingDiv, before);
      setCaret(newDiv, continuation.length);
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
      return fireChange();
    },
    destroy() {
      clearTimeout(debounceTimer);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("mousemove", onPointerMove);
      document.removeEventListener("mouseup", onPointerUp);
    },
  };
}
