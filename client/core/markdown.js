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
// but a link inside bold does not), no escaping ("\\*" stays two literal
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
// Notes imported from Obsidian and quick phone typing use several equally
// sensible checkbox spellings. Treat a bullet and spaces as optional, and
// accept both an empty `[]` and the conventional `[ ]` as unchecked.
const TASK_RE = /^(?<lead>(?:[-*]\s*)?)\[(?<mark>[ xX]?)\](?<gap>\s?)(?<content>.*)$/;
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
  if ((m = TASK_RE.exec(text))) {
    return {
      block: "task",
      checked: m.groups.mark.toLowerCase() === "x",
      content: m.groups.content,
      inline: parseInline(m.groups.content),
      taskPrefix: `${m.groups.lead}[${m.groups.mark}]${m.groups.gap}`,
    };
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

// Keep the spelling someone wrote wherever possible. An empty `[]` becomes
// `[x]` when checked, then `[ ]` when unchecked -- both are valid shortcuts
// and the latter is more legible once a task has been toggled.
export function toggleTaskLine(rawText) {
  const text = rawText ?? "";
  const match = TASK_RE.exec(text);
  if (!match) return text;
  const mark = match.groups.mark;
  const next = mark.toLowerCase() === "x" ? " " : "x";
  return `${match.groups.lead}[${next}]${match.groups.gap}${match.groups.content}`;
}

// The editor owns inserting a new line, while this pure helper owns the
// continuation rule. That keeps bullets, numbered lists, and every accepted
// checkbox spelling in one place and gives a fresh checkbox its unchecked
// state on every new item.
export function nextListItemPrefix(rawText) {
  const parsed = parseLine(rawText);
  if (parsed.block === "task") {
    const unchecked = parsed.taskPrefix.replace(/\[[ xX]?\]/, "[ ]");
    return /\s$/.test(unchecked) ? unchecked : `${unchecked} `;
  }
  if (parsed.block === "ul") return rawText.match(/^[-*]\s+/)?.[0] || "- ";
  if (parsed.block === "ol") return `${Number(parsed.number) + 1}. `;
  return "";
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
