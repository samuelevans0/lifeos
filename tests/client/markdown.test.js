import { describe, it, expect } from "vitest";
import { nextListItemPrefix, parseInline, parseLine, stripMarkdown, toggleTaskLine } from "../../client/core/markdown.js";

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
  it("classifies Obsidian task-list markers and phone shorthand", () => {
    expect(parseLine("- [ ] call the dentist")).toMatchObject({
      block: "task", checked: false, content: "call the dentist",
    });
    expect(parseLine("* [x] done")).toMatchObject({
      block: "task", checked: true, content: "done",
    });
    for (const marker of ["[]", "[ ]", "-[]", "- []", "-[ ]"]) {
      expect(parseLine(marker)).toMatchObject({ block: "task", checked: false, content: "" });
    }
  });

  it("toggles every supported task spelling", () => {
    for (const marker of ["[]", "[ ]", "-[]", "- []", "-[ ]"]) {
      const checked = toggleTaskLine(marker);
      expect(parseLine(checked)).toMatchObject({ block: "task", checked: true });
      expect(parseLine(toggleTaskLine(checked))).toMatchObject({ block: "task", checked: false });
    }
  });

  it("continues task, bulleted, and numbered lines on Enter", () => {
    expect(nextListItemPrefix("- [ ] first")).toBe("- [ ] ");
    expect(nextListItemPrefix("-[ ] first")).toBe("-[ ] ");
    expect(nextListItemPrefix("[]")).toBe("[ ] ");
    expect(nextListItemPrefix("- first")).toBe("- ");
    expect(nextListItemPrefix("* first")).toBe("* ");
    expect(nextListItemPrefix("2. second")).toBe("3. ");
    expect(nextListItemPrefix("plain text")).toBe("");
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
