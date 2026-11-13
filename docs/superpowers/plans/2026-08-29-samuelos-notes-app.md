# Notes App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Notes dock app to SamuelOS — flat markdown notes with a hand-rolled live-preview editor (Obsidian-style: the focused line shows raw markdown, every other line renders), a landing grid of note cards with search, and a desktop left-side list once a note is open.

**Architecture:** One new record type (`"note"`) in the existing generic `records` table — no new sync code, local-first for free. A pure, DOM-free markdown parser (`client/core/markdown.js`) feeds two consumers: a `contenteditable` line-based live-render editor (`client/ui/note-editor.js`) and plain-text card snippets. The app mounts as an overlay exactly like Calendar/Settings, wired into `client/main.js`'s existing overlay/hash-routing pattern.

**Tech Stack:** Vanilla JS, no new runtime dependencies (this codebase has zero — `repeat.js`, `calendar-grid.js`, drag-and-drop are all hand-rolled; this plan keeps that convention). Vitest (server pool / client pool), Puppeteer for the verify harness.

**Spec:** No separate spec document — Samuel does not read them. The design was settled through direct back-and-forth in chat on 2026-08-29 (see the SamuelOS project hub in ClaudeBrain for the summary and the session log for this date). This plan is self-contained; an executor does not need the chat transcript.

## Global Constraints

- **Zero new runtime npm dependencies.** No markdown library, no editor library (CodeMirror etc. was explicitly considered and rejected by Samuel in favor of a hand-rolled renderer).
- **No `innerHTML`, ever.** Every string that reaches the DOM goes through `textContent`/`createElement`, matching the discipline `calendar.js` and every other view file already documents — note bodies are user-authored text and must never become markup.
- **No inline `style="..."` attributes, no `on*=""` handlers.** CSP is `style-src 'self'` with no `unsafe-inline`. Every handler via `addEventListener`; styling via class names in `public/app.css`.
- **No external font/script/stylesheet requests, ever.** Nothing here needs one, but don't add one.
- **Local-first, no server changes.** Notes sync through the existing generic `POST/GET /api/sync` — no new API routes, no `src/debrief.js` changes (notes are not part of the 9 AM brief).
- **Console design tokens** (`--panel`, `--line`, `--accent`, `--bg`, `--mono`, `--sans` from `public/app.css`'s `:root`) — no new palette.
- **Dock only, no dashboard card** — per Samuel's explicit call.
- **Phone-first**: this app is reviewed on Samuel's iPhone every phase (see the vault: "A phone-first app has to be reviewed on a phone"). Every DOM-heavy step in this plan needs a real touch pass, not just a desktop screenshot.
- **UI must not look AI-generated** — no gradient hero cliches, no emoji, no pill buttons; match the plain bordered-panel, mono-uppercase-label language every other overlay already uses.

---

## File Structure

| File | Responsibility |
|---|---|
| `client/core/markdown.js` (new) | Pure parser: `parseInline`, `parseLine`, `stripMarkdown`. No DOM. |
| `client/core/notes-model.js` (new) | Store-backed CRUD for the `"note"` record type. No DOM. |
| `client/ui/note-editor.js` (new) | The `contenteditable` live-render body + title input. DOM-only. |
| `client/ui/notes-grid.js` (new) | Landing view: grid of note cards + search + "+ New note" tile. DOM-only. |
| `client/ui/notes-sidebar.js` (new) | Desktop-only compact list shown once a note is open. DOM-only. |
| `client/ui/notes.js` (new) | The overlay controller: ties model + grid + sidebar + editor together, owns view-state and delete. |
| `client/main.js` (modify) | Dock entry (`enabled: true`), `openNotes`/`closeNotes`, `#/notes` hash route. |
| `public/app.css` (modify) | `.notes-overlay`/`.notes-panel` and all `.notes-*` rules. |
| `scripts/verify-notes.mjs` (new) | Puppeteer harness: create, edit, render, switch, delete, search, mobile back button. |
| `docs/PROGRESS.md` (modify) | Build log entry, per this project's convention. |

---

## Task 1: The markdown parser

**Files:**
- Create: `client/core/markdown.js`
- Test: `tests/client/markdown.test.js`

**Interfaces:**
- Produces: `parseInline(text: string) -> Array<{type: "text"|"bold"|"italic"|"code"|"link", text: string, href?: string}>`; `parseLine(rawText: string) -> {block: "h1"|"h2"|"h3"|"ul"|"ol"|"quote"|"hr"|"p", content: string, inline: InlineToken[], number?: string}`; `stripMarkdown(text: string, maxLength = 140) -> string`.

Deliberately scoped subset, matching what Samuel asked for: headers (`#`/`##`/`###`), bold (`**x**`), italic (`*x*`), inline code (`` `x` ``), links (`[text](url)`), bulleted lists (`- x` / `* x`), numbered lists (`1. x`), blockquotes (`> x`), horizontal rule (`---`). No nesting, no escaping, no multi-line block merging — each line is parsed independently, which is what lets the editor swap exactly one line between raw and rendered.

- [ ] **Step 1: Write the failing tests**

```js
// tests/client/markdown.test.js
import { describe, it, expect } from "vitest";
import { parseInline, parseLine, stripMarkdown } from "../../client/core/markdown.js";

describe("parseInline", () => {
  it("returns plain text as a single text token", () => {
    expect(parseInline("hello")).toEqual([{ type: "text", text: "hello" }]);
  });
  it("parses bold", () => {
    expect(parseInline("**bold**")).toEqual([{ type: "bold", text: "bold" }]);
  });
  it("parses italic", () => {
    expect(parseInline("*italic*")).toEqual([{ type: "italic", text: "italic" }]);
  });
  it("parses inline code", () => {
    expect(parseInline("`code`")).toEqual([{ type: "code", text: "code" }]);
  });
  it("parses a link", () => {
    expect(parseInline("[title](https://x.com)")).toEqual([
      { type: "link", text: "title", href: "https://x.com" },
    ]);
  });
  it("parses bold and italic on the same line as separate tokens", () => {
    expect(parseInline("**b** and *i*")).toEqual([
      { type: "bold", text: "b" },
      { type: "text", text: " and " },
      { type: "italic", text: "i" },
    ]);
  });
  it("parses text before and after a token", () => {
    expect(parseInline("see `x` here")).toEqual([
      { type: "text", text: "see " },
      { type: "code", text: "x" },
      { type: "text", text: " here" },
    ]);
  });
  it("returns a single empty text token for an empty line", () => {
    expect(parseInline("")).toEqual([{ type: "text", text: "" }]);
  });
});

describe("parseLine", () => {
  it("classifies a plain line as a paragraph", () => {
    const r = parseLine("hello world");
    expect(r.block).toBe("p");
    expect(r.content).toBe("hello world");
  });
  it("classifies # as h1, ## as h2, ### as h3", () => {
    expect(parseLine("# A").block).toBe("h1");
    expect(parseLine("## A").block).toBe("h2");
    expect(parseLine("### A").block).toBe("h3");
    expect(parseLine("# A").content).toBe("A");
  });
  it("does not treat #word (no space) as a header", () => {
    expect(parseLine("#tag").block).toBe("p");
  });
  it("classifies a bulleted list line", () => {
    const r = parseLine("- buy milk");
    expect(r.block).toBe("ul");
    expect(r.content).toBe("buy milk");
  });
  it("classifies * as a bullet too", () => {
    expect(parseLine("* buy milk").block).toBe("ul");
  });
  it("classifies a numbered list line and keeps its literal number", () => {
    const r = parseLine("2. second");
    expect(r.block).toBe("ol");
    expect(r.number).toBe("2");
    expect(r.content).toBe("second");
  });
  it("classifies a blockquote", () => {
    const r = parseLine("> quoted");
    expect(r.block).toBe("quote");
    expect(r.content).toBe("quoted");
  });
  it("classifies a horizontal rule", () => {
    expect(parseLine("---").block).toBe("hr");
    expect(parseLine("----").block).toBe("hr");
  });
  it("does not classify two dashes as a rule", () => {
    expect(parseLine("--").block).toBe("p");
  });
  it("parses inline tokens within a header", () => {
    const r = parseLine("# **bold** title");
    expect(r.inline).toEqual([
      { type: "bold", text: "bold" },
      { type: "text", text: " title" },
    ]);
  });
  it("handles an empty line as a paragraph with one empty text token", () => {
    const r = parseLine("");
    expect(r.block).toBe("p");
    expect(r.inline).toEqual([{ type: "text", text: "" }]);
  });
});

describe("stripMarkdown", () => {
  it("strips inline and block markers for a plain-text snippet", () => {
    expect(stripMarkdown("# Title\n**bold** and *italic*")).toBe("Title bold and italic");
  });
  it("joins the first five non-empty lines with a space", () => {
    const text = ["a", "", "b", "c", "d", "e", "f"].join("\n");
    expect(stripMarkdown(text)).toBe("a b c d e");
  });
  it("truncates to maxLength with an ellipsis", () => {
    const long = "x".repeat(200);
    const result = stripMarkdown(long, 10);
    expect(result.length).toBe(10);
    expect(result.endsWith("…")).toBe(true);
  });
  it("returns an empty string for empty input", () => {
    expect(stripMarkdown("")).toBe("");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run --project client markdown`
Expected: FAIL — `client/core/markdown.js` does not exist yet.

- [ ] **Step 3: Write the implementation**

```js
// client/core/markdown.js
//
// A hand-rolled, deliberately small markdown dialect for the Notes editor's
// live-render view: headers, bold/italic/inline code, bulleted/numbered
// lists, links, blockquotes, and a horizontal rule. One LINE is the unit of
// parsing -- client/ui/note-editor.js swaps a single line between this
// parsed form and its raw text, never the whole note, so nothing here needs
// to understand multi-line block structure. A numbered list is just N
// independently-parsed lines that happen to look like one; each line's own
// number is whatever the source text says, never recomputed.
//
// No nesting (bold inside italic, a link inside a header's inline run works,
// but a link inside bold does not), no escaping ("\*" stays two literal
// characters) -- deliberate, to keep this a single linear regex pass rather
// than a real markdown engine. This is a personal notes app, not a CommonMark
// implementation.

const INLINE_RE =
  /\*\*(?<bold>[^*]+)\*\*|\*(?<italic>[^*]+)\*|`(?<code>[^`]+)`|\[(?<linkText>[^\]]+)\]\((?<linkHref>[^)]+)\)/g;

export function parseInline(text) {
  const tokens = [];
  let lastIndex = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index > lastIndex) {
      tokens.push({ type: "text", text: text.slice(lastIndex, m.index) });
    }
    const g = m.groups;
    if (g.bold !== undefined) tokens.push({ type: "bold", text: g.bold });
    else if (g.italic !== undefined) tokens.push({ type: "italic", text: g.italic });
    else if (g.code !== undefined) tokens.push({ type: "code", text: g.code });
    else tokens.push({ type: "link", text: g.linkText, href: g.linkHref });
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < text.length || tokens.length === 0) {
    tokens.push({ type: "text", text: text.slice(lastIndex) });
  }
  return tokens;
}

const HEADER_RE = /^(#{1,3}) (.*)$/;
const UL_RE = /^[-*] (.*)$/;
const OL_RE = /^(\d+)\. (.*)$/;
const QUOTE_RE = /^> (.*)$/;
const HR_RE = /^-{3,}$/;

export function parseLine(rawText) {
  const text = rawText ?? "";

  if (HR_RE.test(text.trim())) return { block: "hr", content: "", inline: [] };

  let m;
  if ((m = HEADER_RE.exec(text))) {
    return { block: `h${m[1].length}`, content: m[2], inline: parseInline(m[2]) };
  }
  if ((m = UL_RE.exec(text))) {
    return { block: "ul", content: m[1], inline: parseInline(m[1]) };
  }
  if ((m = OL_RE.exec(text))) {
    return { block: "ol", number: m[1], content: m[2], inline: parseInline(m[2]) };
  }
  if ((m = QUOTE_RE.exec(text))) {
    return { block: "quote", content: m[1], inline: parseInline(m[1]) };
  }
  return { block: "p", content: text, inline: parseInline(text) };
}

// Collapses a note's raw text into a single-line, syntax-free preview for
// grid cards and the sidebar list -- markers are stripped via parseLine's own
// inline tokens (their .text is already the content with ** ` [ ] ( )
// removed), not re-rendered, since a card is not the place to spend a
// <strong> tag.
export function stripMarkdown(text, maxLength = 140) {
  const lines = (text ?? "").split("\n").filter((l) => l.trim() !== "").slice(0, 5);
  const plain = lines
    .map((line) => parseLine(line).inline.map((tok) => tok.text).join(""))
    .join(" ")
    .trim();
  return plain.length > maxLength ? `${plain.slice(0, maxLength - 1)}…` : plain;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run --project client markdown`
Expected: PASS, all cases above green.

- [ ] **Step 5: Commit**

```bash
git add client/core/markdown.js tests/client/markdown.test.js
git commit -m "feat: hand-rolled markdown parser for the Notes editor"
```

---

## Task 2: The notes data model

**Files:**
- Create: `client/core/notes-model.js`
- Test: `tests/client/notes-model.test.js`

**Interfaces:**
- Consumes: `store` — the object `createStore()` (`client/core/store.js`) returns: `list(type)`, `get(id)`, `put(type, id, body)`, `remove(id)`.
- Produces: `createNotesModel(store) -> { list(), get(id), add(fields), update(id, fields), remove(id) }`. A note record: `{ id, title: string, text: string, updatedAt: number }`.

Follow `tests/client/reminders-model.test.js`'s exact setup (`fake-indexeddb` + a real `createStore`, not a mock store) for the test file's `beforeEach`.

Deliberately **no blocking validation** — unlike Tasks/Reminders/Events, a note is freeform; an empty title or empty body is a normal, valid state (a blank "+ New note" tile opens straight into one), and this app should not fight the writer over it.

`updatedAt` is included in `toRecord` deliberately, unlike every sibling `*-model.js` (`events-model.js`, `reminders-model.js`) which drop `row.updated_at` — the grid and sidebar both sort by recency, which is the one thing here that needs it.

- [ ] **Step 1: Write the failing tests**

```js
// tests/client/notes-model.test.js
import { describe, it, expect, beforeEach } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createNotesModel } from "../../client/core/notes-model.js";

describe("createNotesModel", () => {
  let model;

  beforeEach(async () => {
    indexedDB = new IDBFactory();
    const db = await openDb();
    const store = createStore({ db, deviceId: "dev-a" });
    model = createNotesModel(store);
  });

  it("add() then list() returns the note", async () => {
    await model.add({ title: "First", text: "hello" });
    const notes = await model.list();
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("First");
    expect(notes[0].text).toBe("hello");
    expect(typeof notes[0].updatedAt).toBe("number");
  });

  it("add() defaults title/text to empty strings when omitted", async () => {
    const id = await model.add({});
    const note = await model.get(id);
    expect(note.title).toBe("");
    expect(note.text).toBe("");
  });

  it("get() returns undefined for an id that does not exist", async () => {
    expect(await model.get("not-an-id")).toBeUndefined();
  });

  it("update() merges fields and preserves the rest", async () => {
    const id = await model.add({ title: "Old", text: "body" });
    await model.update(id, { title: "New" });
    const note = await model.get(id);
    expect(note.title).toBe("New");
    expect(note.text).toBe("body");
  });

  it("update() on a missing id returns undefined and creates nothing", async () => {
    const result = await model.update("nope", { title: "x" });
    expect(result).toBeUndefined();
    expect(await model.list()).toHaveLength(0);
  });

  it("remove() tombstones the note so it drops out of list()", async () => {
    const id = await model.add({ title: "gone", text: "" });
    await model.remove(id);
    expect(await model.list()).toHaveLength(0);
    expect(await model.get(id)).toBeUndefined();
  });

  it("list() only returns notes, not other record types", async () => {
    await model.add({ title: "a note", text: "" });
    const db = await openDb();
    const store = createStore({ db, deviceId: "dev-a" });
    await store.put("task", crypto.randomUUID(), { title: "a task" });
    const notes = await model.list();
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("a note");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run --project client notes-model`
Expected: FAIL — module does not exist.

- [ ] **Step 3: Write the implementation**

```js
// client/core/notes-model.js
//
// A note: a title and a markdown body, nothing else -- no folders, no tags,
// no linking between notes, flat, per Samuel's call when this was scoped.
// Store-backed but DOM-free, the same split every other *-model.js in this
// app uses.
//
// Deliberately NO blocking validation, unlike habits/tasks/events/reminders:
// a note is freeform, and a blank title or blank body is a normal state, not
// a mistake to reject.

function toRecord(row) {
  // updatedAt included deliberately, unlike sibling *-model.js files --
  // the grid and sidebar both sort by recency, which needs it.
  return { id: row.id, updatedAt: row.updated_at, ...row.body };
}

function normalise(fields) {
  return {
    title: typeof fields.title === "string" ? fields.title : "",
    text: typeof fields.text === "string" ? fields.text : "",
  };
}

export function createNotesModel(store) {
  return {
    async list() {
      return (await store.list("note")).map(toRecord);
    },

    async get(id) {
      const row = await store.get(id);
      return row && row.type === "note" ? toRecord(row) : undefined;
    },

    async add(fields = {}) {
      const body = normalise(fields);
      const id = crypto.randomUUID();
      await store.put("note", id, body);
      return id;
    },

    async update(id, fields) {
      const existing = await store.get(id);
      if (!existing || existing.type !== "note") return undefined;
      const body = normalise({ ...existing.body, ...fields });
      await store.put("note", id, body);
      return id;
    },

    remove: (id) => store.remove(id),
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run --project client notes-model`
Expected: PASS.

- [ ] **Step 5: Run the full client suite for regressions**

Run: `npx vitest run`
Expected: all prior tests plus the new ones green.

- [ ] **Step 6: Commit**

```bash
git add client/core/notes-model.js tests/client/notes-model.test.js
git commit -m "feat: notes data model (note record type, CRUD, no dashboard card)"
```

---

## Task 3: The live-render note editor

**Files:**
- Create: `client/ui/note-editor.js`
- No automated test file — DOM-only, verified by a scratch Puppeteer script (same convention Tasks 12/13 used: `scripts/_verify-tmp-notes.mjs`, deleted after use) and folded permanently into Task 7's `verify-notes.mjs` harness.

**Interfaces:**
- Consumes: `parseLine` from `client/core/markdown.js`.
- Produces: `mountNoteEditor(container: HTMLElement, { title: string, text: string, onChange: ({title, text}) => void }) -> { flush(), destroy() }`. `renderLineInto(container, rawText)` is also exported for the harness to assert against directly.

This is the one genuinely novel piece of DOM engineering in this feature. Mechanics, in full:

- One `<div class="note-line">` per source line, all children of a single `contenteditable="true"` `.note-body`.
- Exactly one line is ever "active" (has the caret). The active line shows its **raw** text as one plain text node. Every other line shows its **rendered** form (built by `renderLineInto`, `createElement`/`textContent` only — never `innerHTML`, since a note body is user-authored text that could contain anything, including something that looks like HTML).
- Switching which line is active re-renders only the line being **left** (parse its current raw text, swap to rendered DOM) and the line being **entered** (swap to raw text). The line the caret is *staying inside* is never touched mid-edit — re-rendering it on every keystroke would tear down the exact node the caret sits in and reset cursor position (this breaks IME composition too). The browser's own contenteditable caret handling does the work while an edit is happening; this file only intervenes on line boundaries.
- **Enter** and **Backspace-at-line-start** are intercepted with `preventDefault()` and handled manually (split/merge lines, move the caret) rather than left to native contenteditable behavior, because splitting/merging block-level children differs between Chrome and Safari/iOS, and this app gets reviewed on a phone every phase. Every other keystroke is untouched.
- **KNOWN, DOCUMENTED SIMPLIFICATION:** clicking a rendered (non-active) line always places the caret at the END of that line's raw text, not at the clicked character. Mapping a pixel click through rendered inline spans (whose character offsets don't match the raw text — `**x**` is 5 raw characters, 1 rendered one) back to a raw offset is real editor-engineering work with its own failure modes. Landing at the end of the line is a small, honest cost for a personal notes app.
- A modifier-click (`Cmd`/`Ctrl`) on a rendered link opens it in a new tab; a plain click on a link (or anywhere else in the line) activates the line for editing instead — editing text near a link must never accidentally navigate.
- `onChange` fires debounced (500ms after the last keystroke) with `{ title, text }`, where `text` is every line's raw text joined by `\n`. `flush()` (called by `client/ui/notes.js` before switching notes or closing the app) fires it immediately, so the last few keystrokes before a close are never silently dropped by the timer.

- [ ] **Step 1: Write the implementation**

```js
// client/ui/note-editor.js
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
  container.append(document.createTextNode(rawText));
}

function lineText(div) {
  return div.textContent;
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
    const div = lineDivAt(e.target);
    if (!div) return;
    const link = e.target.closest("a");
    if (link && (e.metaKey || e.ctrlKey)) {
      window.open(link.href, "_blank", "noopener");
      e.preventDefault();
      return;
    }
    e.preventDefault();
    activate(div);
    setCaret(div, lineText(div).length);
  });

  body.addEventListener("input", scheduleChange);

  body.addEventListener("keydown", (e) => {
    if (!activeDiv) return;
    if (e.key === "Enter") {
      e.preventDefault();
      const raw = lineText(activeDiv);
      const offset = caretOffsetIn(activeDiv);
      const before = raw.slice(0, offset);
      const after = raw.slice(offset);
      renderRaw(activeDiv, before);
      const newDiv = document.createElement("div");
      activeDiv.after(newDiv);
      activeDiv = newDiv;
      renderRaw(newDiv, after);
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
```

- [ ] **Step 2: Manual verification against a real running instance**

Following Task 12/13's convention (a scratch Puppeteer script, deleted after use): `npx wrangler dev --port 8787`, then a temporary script that logs in, opens a page with a bare `<div id="t">` mount, imports and calls `mountNoteEditor`, and drives it via `page.mouse.click`/`page.keyboard.type`/`page.keyboard.press("Enter"|"Backspace")`. Confirm, reading the DOM back:
- Typing `# Heading` then clicking elsewhere renders a `<div class="note-line note-h1">` containing the text `Heading` with no `#` visible; clicking back into it shows the raw `# Heading` text again.
- Typing `**bold**` on a line and clicking away shows a `<strong>` containing `bold`, no asterisks visible.
- Pressing Enter mid-line splits it into two `.note-line` divs with the text correctly divided at the caret.
- Pressing Backspace at the start of a non-first line merges it into the previous line's raw text.
- Typing a note, waiting 500ms, and reading the last `onChange` call's `text` matches all lines joined by `\n`.

Delete the scratch script when done.

- [ ] **Step 3: Commit**

```bash
git add client/ui/note-editor.js
git commit -m "feat: hand-rolled live-markdown note editor"
```

---

## Task 4: The notes landing grid

**Files:**
- Create: `client/ui/notes-grid.js`

**Interfaces:**
- Consumes: `stripMarkdown` from `client/core/markdown.js`.
- Produces: `mountNotesGrid(container, { notes: NoteRecord[], onOpen: (id) => void, onCreate: () => void }) -> { refresh(nextNotes) }`.

The grid sorts by `updatedAt` descending, filters by a search box against title + body text (case-insensitive substring, live as you type — no debounce needed, this is a client-side array filter over data already in memory), and always shows a "+ New note" tile first.

- [ ] **Step 1: Write the implementation**

```js
// client/ui/notes-grid.js
//
// The landing view: a grid of note cards plus a "+ New note" tile and a
// search box. DOM-only, textContent throughout -- a note's title and body
// are user-authored text and go through it like every other untrusted
// string in this app.

import { stripMarkdown } from "../core/markdown.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountNotesGrid(container, { notes, onOpen, onCreate }) {
  container.textContent = "";
  container.className = "notes-grid-view";

  const search = document.createElement("input");
  search.type = "search";
  search.className = "notes-search";
  search.placeholder = "Search notes…";

  const grid = el("div", "notes-grid");
  container.append(search, grid);

  function render(filterText = "") {
    grid.textContent = "";

    const newTile = el("button", "notes-card notes-card-new", "+ New note");
    newTile.type = "button";
    newTile.addEventListener("click", onCreate);
    grid.append(newTile);

    const q = filterText.trim().toLowerCase();
    const sorted = [...notes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const filtered = q
      ? sorted.filter(
          (n) => (n.title || "").toLowerCase().includes(q) || (n.text || "").toLowerCase().includes(q)
        )
      : sorted;

    for (const note of filtered) {
      const card = el("button", "notes-card");
      card.type = "button";
      card.append(el("h3", "notes-card-title", note.title || "Untitled"));
      card.append(el("p", "notes-card-snippet", stripMarkdown(note.text || "") || "No content yet."));
      card.addEventListener("click", () => onOpen(note.id));
      grid.append(card);
    }
  }

  search.addEventListener("input", () => render(search.value));
  render();

  return {
    refresh(nextNotes) {
      notes = nextNotes;
      render(search.value);
    },
  };
}
```

- [ ] **Step 2: Commit**

```bash
git add client/ui/notes-grid.js
git commit -m "feat: notes landing grid with search and new-note tile"
```

(Screenshot verification happens in Task 6, once this is wired into a mountable overlay — mounting it standalone into a bare div has nothing to screenshot against real data yet.)

---

## Task 5: The desktop notes sidebar

**Files:**
- Create: `client/ui/notes-sidebar.js`

**Interfaces:**
- Consumes: `stripMarkdown` from `client/core/markdown.js`.
- Produces: `mountNotesSidebar(container, { notes, activeId, onSelect: (id) => void, onCreate: () => void, onBack: () => void }) -> { refresh(nextNotes, nextActiveId) }`.

Desktop-only (hidden via CSS media query on mobile — see Task 6). Same note data as the grid, shown as a compact vertical list once a note is open, so switching notes doesn't require a trip back to the grid. Includes a "← All notes" row that calls `onBack` (same action the mobile back button triggers) and a "+ New note" row.

- [ ] **Step 1: Write the implementation**

```js
// client/ui/notes-sidebar.js
//
// Desktop-only: the compact list of every note, shown once a note is open
// (client/ui/notes.js switches the layout to this instead of the landing
// grid). Same data as notes-grid.js's cards, different shape.

import { stripMarkdown } from "../core/markdown.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountNotesSidebar(container, { notes, activeId, onSelect, onCreate, onBack }) {
  container.textContent = "";
  container.className = "notes-sidebar";

  const back = el("button", "notes-sidebar-back", "← All notes");
  back.type = "button";
  back.addEventListener("click", onBack);

  const newRow = el("button", "notes-sidebar-new", "+ New note");
  newRow.type = "button";
  newRow.addEventListener("click", onCreate);

  const list = el("div", "notes-sidebar-list");
  container.append(back, newRow, list);

  function render(nextNotes, nextActiveId) {
    list.textContent = "";
    const sorted = [...nextNotes].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const note of sorted) {
      const row = el("button", "notes-sidebar-item");
      row.type = "button";
      if (note.id === nextActiveId) row.classList.add("notes-sidebar-item-active");
      row.append(el("span", "notes-sidebar-item-title", note.title || "Untitled"));
      row.append(el("span", "notes-sidebar-item-snippet", stripMarkdown(note.text || "", 60)));
      row.addEventListener("click", () => onSelect(note.id));
      list.append(row);
    }
  }

  render(notes, activeId);

  return { refresh: render };
}
```

- [ ] **Step 2: Commit**

```bash
git add client/ui/notes-sidebar.js
git commit -m "feat: desktop notes sidebar shown once a note is open"
```

---

## Task 6: The Notes overlay, main.js wiring, and CSS

**Files:**
- Create: `client/ui/notes.js`
- Modify: `client/main.js`
- Modify: `public/app.css`

**Interfaces:**
- Consumes: `createNotesModel` (`client/core/notes-model.js`), `mountNotesGrid`, `mountNotesSidebar`, `mountNoteEditor`.
- Produces: `mountNotes(root: HTMLElement, { store }) -> unmount()`, matching `mountCalendar`'s and `mountSettings`'s exact signature shape so `main.js`'s existing overlay pattern needs no new abstraction.

### `client/ui/notes.js`

```js
// client/ui/notes.js
//
// The Notes dock app. An OVERLAY, same pattern and same reason as Calendar/
// Settings (client/main.js's comment on settingsMount): re-rendering the
// shell would tear down the exact node wireSync()'s closures point at, and
// the sync-status line would silently stop updating.
//
// One piece of state -- which note, if any, is open -- decides the layout:
//   - no note open: the landing grid (notes-grid.js), full width, on both
//     mobile and desktop. "Whenever I open the app, it opens the grid."
//   - a note open: the editor (note-editor.js) plus, on desktop only, the
//     left-side sidebar (notes-sidebar.js); on mobile, a back button returns
//     to the grid instead of the sidebar.
// Desktop vs. mobile is a CSS media query on .notes-panel (public/app.css),
// not two code paths: the sidebar and the mobile back button are both always
// mounted, and the query decides which one is visible.

import { createNotesModel } from "../core/notes-model.js";
import { mountNotesGrid } from "./notes-grid.js";
import { mountNotesSidebar } from "./notes-sidebar.js";
import { mountNoteEditor } from "./note-editor.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountNotes(root, { store }) {
  const model = createNotesModel(store);

  root.textContent = "";
  const overlay = el("div", "notes-overlay");
  const panel = el("div", "notes-panel notes-layout-grid");
  overlay.append(panel);
  root.append(overlay);

  const closeBtn = el("button", "notes-close", "Close");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => { location.hash = ""; });

  const deleteBtn = el("button", "notes-delete", "Delete");
  deleteBtn.type = "button";
  deleteBtn.addEventListener("click", async () => {
    if (activeId === null) return;
    if (!window.confirm("Delete this note? This can't be undone.")) return;
    const id = activeId;
    await model.remove(id);
    await loadNotes();
    backToGrid();
  });

  const mobileBack = el("button", "notes-mobile-back", "‹ Notes");
  mobileBack.type = "button";

  const toolbar = el("div", "notes-toolbar");
  toolbar.append(mobileBack, deleteBtn, closeBtn);

  const gridMount = el("div", "notes-grid-mount");
  const sidebarMount = el("div", "notes-sidebar-mount");
  const editorMount = el("div", "notes-editor-mount");
  panel.append(toolbar, gridMount, sidebarMount, editorMount);

  let notes = [];
  let activeId = null;
  let editorHandle = null;
  let gridHandle = null;
  let sidebarHandle = null;

  async function loadNotes() {
    notes = await model.list();
  }

  function setLayout() {
    panel.classList.toggle("notes-layout-grid", activeId === null);
    panel.classList.toggle("notes-layout-editor", activeId !== null);
  }

  function refreshLists() {
    if (gridHandle) gridHandle.refresh(notes);
    else gridHandle = mountNotesGrid(gridMount, { notes, onOpen: openNote, onCreate: createNote });

    if (sidebarHandle) sidebarHandle.refresh(notes, activeId);
    else {
      sidebarHandle = mountNotesSidebar(sidebarMount, {
        notes, activeId, onSelect: openNote, onCreate: createNote, onBack: backToGrid,
      });
    }
  }

  async function openNote(id) {
    if (editorHandle) { editorHandle.flush(); editorHandle.destroy(); }
    activeId = id;
    setLayout();
    const note = notes.find((n) => n.id === id) || { id, title: "", text: "" };
    editorHandle = mountNoteEditor(editorMount, {
      title: note.title,
      text: note.text,
      onChange: async ({ title, text }) => {
        await model.update(id, { title, text });
        await loadNotes();
        refreshLists();
      },
    });
    refreshLists();
  }

  async function createNote() {
    const id = await model.add({ title: "", text: "" });
    await loadNotes();
    await openNote(id);
  }

  function backToGrid() {
    if (editorHandle) { editorHandle.flush(); editorHandle.destroy(); editorHandle = null; }
    activeId = null;
    setLayout();
    refreshLists();
  }

  mobileBack.addEventListener("click", backToGrid);

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) location.hash = "";
  });

  function onKeydown(event) {
    if (event.key !== "Escape") return;
    if (activeId !== null) { backToGrid(); return; }
    location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  loadNotes().then(() => { setLayout(); refreshLists(); });

  return function unmount() {
    document.removeEventListener("keydown", onKeydown);
    if (editorHandle) { editorHandle.flush(); editorHandle.destroy(); }
  };
}
```

### `client/main.js` changes

1. Add the import alongside the other overlay imports:

```js
import { mountNotes } from "./ui/notes.js";
```

2. In the `DOCK` array, replace the notes entry:

```js
  { id: "notes", label: "Notes", icon: "NT", enabled: true },
```

(drop `phase: 4` — it is live now.)

3. Add a Notes overlay block, mirroring `calendarMount`/`openCalendar`/`closeCalendar` exactly (same variable-naming convention):

```js
let notesMount = null;
let notesUnmount = null;
let notesOpen = false;

function ensureNotesMount() {
  if (!notesMount) {
    notesMount = document.createElement("div");
    document.body.append(notesMount);
  }
  return notesMount;
}

function openNotes() {
  if (notesOpen) return;
  notesOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureNotesMount();
  getStore()
    .then((store) => {
      notesUnmount = mountNotes(mountEl, { store });
    })
    .catch((err) => {
      console.error("notes failed to mount:", err);
      notesUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load notes. Reload to try again.";
      mountEl.append(message);
    });
}

function closeNotes() {
  if (!notesOpen) return;
  notesOpen = false;
  setOverlayOpen(false);
  if (notesUnmount) { notesUnmount(); notesUnmount = null; }
  if (notesMount) notesMount.textContent = "";
}
```

4. Extend `syncOverlaysWithHash()` with a third branch (add before the final fall-through, after the `#/calendar` branch), and add `closeNotes()` to the other two branches and the fall-through so only one overlay is ever open at once (the same three-way mutual exclusion the existing two branches already give each other):

```js
  if (location.hash === "#/settings") {
    closeCalendar(); closeNotes(); openSettings();
    if (shellHandle) shellHandle.setActiveApp("settings");
    return;
  }
  if (location.hash === "#/calendar") {
    closeSettings(); closeNotes(); openCalendar();
    if (shellHandle) shellHandle.setActiveApp("calendar");
    return;
  }
  if (location.hash === "#/notes") {
    closeSettings(); closeCalendar(); openNotes();
    if (shellHandle) shellHandle.setActiveApp("notes");
    return;
  }
  closeSettings();
  closeCalendar();
  closeNotes();
  if (shellHandle) shellHandle.setActiveApp(null);
```

(This replaces the existing function body — the first two `if` blocks already exist in `client/main.js` today and only gain the `closeNotes();` call; the third `if` block and the `closeNotes();` line in the fall-through are new.)

5. Extend `onNavigate`:

```js
  if (id === "notes") location.hash = "#/notes";
```

### `public/app.css` additions

Mirrors `.calendar-overlay`/`.calendar-panel`'s exact geometry (same window-not-a-page language):

```css
.notes-overlay {
  position: fixed; inset: 0; z-index: 30;
  display: grid; place-items: center;
  padding: 1.25rem;
  background: rgba(4, 6, 5, 0.55);
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
}
.notes-panel {
  width: min(56rem, 100%);
  height: 88dvh;
  background: var(--panel); border: 1px solid var(--line);
  border-radius: 0.6rem;
  display: grid;
  min-height: 0;
  box-shadow: 0 1.5rem 4rem rgba(0, 0, 0, 0.5);
  overflow: hidden;
}
.notes-toolbar {
  display: flex; align-items: center; justify-content: flex-end; gap: 0.5rem;
  padding: 0.75rem 1rem; border-bottom: 1px solid var(--line);
  grid-column: 1 / -1;
}
.notes-mobile-back { display: none; }
.notes-delete, .notes-close {
  font-family: var(--mono); font-size: 0.7rem;
  text-transform: uppercase; letter-spacing: 0.12em;
  background: transparent; color: var(--dim);
  border: 1px solid var(--line); border-radius: 0.2rem;
  padding: 0.3rem 0.6rem; cursor: pointer;
}

/* Landing grid: full width, no sidebar, toolbar's Delete/back hidden -- there
   is no active note to delete or leave from. */
.notes-layout-grid .notes-sidebar-mount,
.notes-layout-grid .notes-editor-mount,
.notes-layout-grid .notes-delete { display: none; }
.notes-layout-grid { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }
.notes-layout-grid .notes-grid-mount { grid-column: 1; overflow-y: auto; padding: 1rem; }

.notes-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(12rem, 1fr)); gap: 0.75rem; }
.notes-card {
  text-align: left; background: var(--bg); border: 1px solid var(--line);
  border-radius: 0.4rem; padding: 0.75rem; cursor: pointer; color: inherit;
  display: flex; flex-direction: column; gap: 0.35rem; min-height: 6rem;
}
.notes-card:hover { border-color: var(--accent); }
.notes-card-new { align-items: center; justify-content: center; color: var(--dim); font-family: var(--mono); }
.notes-card-title { font-family: var(--sans); font-weight: 700; font-size: 0.95rem; }
.notes-card-snippet { color: var(--dim); font-size: 0.8rem; line-height: 1.35; }
.notes-search {
  width: 100%; margin-bottom: 0.75rem; background: var(--bg); border: 1px solid var(--line);
  border-radius: 0.3rem; padding: 0.5rem 0.7rem; color: inherit; font-size: 0.85rem;
}

/* Editor layout: grid area, hides the landing grid, shows sidebar (desktop
   only, see the media query below) + editor. */
.notes-layout-editor .notes-grid-mount { display: none; }
.notes-layout-editor { grid-template-columns: 16rem 1fr; grid-template-rows: auto 1fr; }
.notes-layout-editor .notes-sidebar-mount { grid-column: 1; overflow-y: auto; border-right: 1px solid var(--line); }
.notes-layout-editor .notes-editor-mount { grid-column: 2; overflow-y: auto; padding: 1rem 1.5rem; }

.notes-sidebar { display: flex; flex-direction: column; }
.notes-sidebar-back, .notes-sidebar-new {
  text-align: left; background: transparent; border: none; border-bottom: 1px solid var(--line);
  padding: 0.6rem 0.9rem; font-family: var(--mono); font-size: 0.75rem;
  text-transform: uppercase; letter-spacing: 0.08em; color: var(--dim); cursor: pointer;
}
.notes-sidebar-item {
  display: flex; flex-direction: column; align-items: flex-start; gap: 0.15rem;
  text-align: left; background: transparent; border: none; border-bottom: 1px solid var(--line);
  padding: 0.6rem 0.9rem; cursor: pointer; color: inherit; width: 100%;
}
.notes-sidebar-item-active { background: var(--bg); }
.notes-sidebar-item-title { font-weight: 700; font-size: 0.85rem; }
.notes-sidebar-item-snippet { color: var(--dim); font-size: 0.75rem; }

.note-editor { display: flex; flex-direction: column; gap: 0.75rem; height: 100%; }
.note-title-input {
  background: transparent; border: none; border-bottom: 1px solid var(--line);
  font-family: var(--sans); font-weight: 700; font-size: 1.3rem; color: inherit;
  padding: 0.25rem 0; outline: none;
}
.note-title-input:focus { border-color: var(--accent); }
.note-body { flex: 1; outline: none; font-size: 0.95rem; line-height: 1.6; }
.note-line { min-height: 1.6em; }
.note-h1 { font-family: var(--sans); font-weight: 700; font-size: 1.4rem; }
.note-h2 { font-family: var(--sans); font-weight: 700; font-size: 1.2rem; }
.note-h3 { font-family: var(--sans); font-weight: 700; font-size: 1.05rem; }
.note-li { padding-left: 1.4rem; position: relative; }
.note-li-bullet::before { content: "•"; position: absolute; left: 0.3rem; }
.note-li-marker { position: absolute; left: 0; }
.note-quote { padding-left: 0.8rem; border-left: 2px solid var(--line); color: var(--dim); }
.note-hr { border: none; border-top: 1px solid var(--line); margin: 0.5rem 0; }
.note-link { color: var(--accent); }
.note-body code { background: var(--bg); border-radius: 0.2rem; padding: 0 0.25rem; font-family: var(--mono); }

/* Mobile: the sidebar is replaced by a single back button; the editor is
   full width; the landing grid is unaffected (already full width). */
@media (max-width: 720px) {
  .notes-layout-editor { grid-template-columns: 1fr; }
  .notes-layout-editor .notes-sidebar-mount { display: none; }
  .notes-mobile-back { display: inline-block; }
  .notes-panel { padding: 0; }
}
```

- [ ] **Step 1: Implement all three files above**

- [ ] **Step 2: Build**

Run: `npm run build`
Expected: succeeds with no errors; `public/app.js` grows to include the five new modules.

- [ ] **Step 3: Manual verification against a real running instance**

`npx wrangler dev --port 8787`, then reuse `scripts/shot.mjs`'s auth pattern (see its header comment) in a scratch script to navigate to `/#/notes` and confirm, programmatically:
- The dock's Notes tile is enabled and clicking it navigates to `#/notes`.
- The landing grid renders with a "+ New note" tile.
- Clicking "+ New note" opens the editor, switches the layout class to `notes-layout-editor`, and the sidebar (desktop viewport) shows the new "Untitled" entry.
- Typing a title and some markdown body text, waiting past the debounce, then reloading the page and reopening `#/notes` shows the saved note in the grid with the typed title and a stripped-markdown snippet.
- At a mobile viewport (390×844), opening a note hides the sidebar and shows the "‹ Notes" back button; tapping it returns to the grid.
- Delete: open a note, click Delete, confirm the browser `confirm()` dialog, and verify the note is gone from the grid.
- Escape closes the whole app from the grid, and returns to the grid (not closing the app) from an open note.

Delete the scratch script when done.

- [ ] **Step 4: Commit**

```bash
git add client/ui/notes.js client/main.js public/app.css
git commit -m "feat: wire the Notes app into the dock, hash routing, and dashboard"
```

---

## Task 7: Regression harness, docs, and final verification

**Files:**
- Create: `scripts/verify-notes.mjs`
- Modify: `docs/PROGRESS.md`

Follow `scripts/verify-calendar.mjs`'s exact scaffolding (`auth()`, `seed()` via direct `POST /api/sync` rows, `ORIGIN`/`COOKIE_DOMAIN`/`PASSWORD` constants, puppeteer launch) — copy its top ~55 lines (imports, `auth()`, the `civil()` helper if a due date fixture is ever needed) rather than rewriting them, since that boilerplate is already correct and proven across three prior harnesses (`verify-drag`, `verify-calendar`, `verify-mobile`).

Assertions, matching this project's established harness philosophy ("rendering is the precondition, never the feature" — every control must be pressed and its effect confirmed, not just its presence):

1. Navigate to `/#/notes`; assert the grid renders with exactly the "+ New note" tile (no seeded notes yet).
2. Click "+ New note"; assert the layout switches to the editor and the sidebar shows one "Untitled" entry.
3. Type a title ("Test note") and, in the body, type `# Heading`, press Enter, type `**bold** text`; click elsewhere in the body to defocus the heading line; assert (reading the DOM) the heading line has no `#` character and the bold line's `<strong>` contains exactly `bold`.
4. Reload the page, reopen `#/notes`; assert the grid shows one card titled "Test note" whose snippet contains "Heading" and "bold text" with no markdown symbols.
5. Click the card; assert the editor reopens with the same title and the body's raw text (read via a scratch line click) round-trips correctly.
6. Type into the search box a substring that does not match; assert the grid shows only the "+ New note" tile. Clear it; assert the note reappears.
7. Create a second note via the sidebar's "+ New note" row while the first is open; assert the sidebar now lists two entries and clicking the first switches the editor back to its content.
8. Click Delete on the open note, accept the confirm dialog (puppeteer's `page.on("dialog", d => d.accept())`); assert the note is gone from both the sidebar and the grid.
9. Repeat steps 2–3 at a 390×844 mobile viewport; assert the sidebar is not visible, the "‹ Notes" back button is, and tapping it returns to the grid with the note preserved.

- [ ] **Step 1: Write `scripts/verify-notes.mjs`** implementing the assertions above, following `verify-calendar.mjs`'s structure (an `async function main()` with sequential `console.log` per numbered check, `process.exit(1)` on any assertion failure, browser closed in a `finally`).

- [ ] **Step 2: Run it**

Run: `npx wrangler dev --port 8787` (separate terminal), then `node scripts/verify-notes.mjs`
Expected: all checks pass. If `wrangler dev` produces no output at all mid-run, curl the server before suspecting the code (this project's dev server is known to die after roughly one Puppeteer run — see the SamuelOS project hub's "Run & verify" section for the exact restart procedure, which kills the `node`/`wrangler` parent process first, then any orphaned `workerd.exe`).

- [ ] **Step 3: Run the full unit suite**

Run: `npx vitest run`
Expected: every prior test plus Tasks 1–2's new tests green, no regressions.

- [ ] **Step 4: Update `docs/PROGRESS.md`**

Add a new `## Notes app` section following this file's existing per-task format: what was built, the file list, test counts, and the harness result — matching the level of detail every prior phase's entry has (see any existing section in this file for the pattern).

- [ ] **Step 5: Commit**

```bash
git add scripts/verify-notes.mjs docs/PROGRESS.md
git commit -m "test: verify-notes harness and Notes app progress log"
```

- [ ] **Step 6: Kill stray dev-server processes**

```powershell
Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'workerd.exe' -or ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*wrangler*')
} | ForEach-Object { taskkill /F /T /PID $_.ProcessId }
```
